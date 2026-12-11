import fs from 'node:fs/promises';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { compactConversation } from '../agent/compact.js';
import { runAgentTurn, type AgentSpinnerState } from '../agent/loop.js';
import { runOrchestratedWorkflow } from '../agent/orchestrator.js';
import {
  saveSettings,
  type AgentMode,
  type PermissionMode,
  type ResolvedSettings,
  type ThemeName,
} from '../config/settings.js';
import {
  listMemoryFiles,
  appendMemoryEntries,
  type MemoryCategory,
  MEMORY_CATEGORIES,
} from '../memory/store.js';
import { distillSessionMemory } from '../memory/distill.js';
import { McpManager } from '../mcp/client.js';
import {
  PermissionManager,
  type ApprovalDecision,
  type ApprovalRequest,
} from '../permissions/policy.js';
import { formatCostUsd } from '../providers/pricing.js';
import { createProvider, fetchProviderModels } from '../providers/registry.js';
import type { Message, Provider, ProviderId, Usage } from '../providers/types.js';
import { scanProjectAndGenerateZorvexMd } from '../sessions/init.js';
import { parseUserMentionsAndImages } from '../sessions/mentions.js';
import {
  deriveSessionTitle,
  generateSessionId,
  saveSession,
  type SavedSession,
} from '../sessions/store.js';
import { ToolRegistry } from '../tools/registry.js';
import type { TodoItem } from '../tools/todo.js';
import type { UndoSnapshot } from '../tools/types.js';
import { ApprovalPrompt } from './ApprovalPrompt.js';
import { ChatView, type UiChatEntry } from './Chat.js';
import { InputBox } from './Input.js';
import { ZORVEX_COMPACT_LOGO } from './logo.js';
import { Onboarding } from './Onboarding.js';
import { SessionPicker } from './SessionPicker.js';
import { StatusBar } from './StatusBar.js';
import { getTheme } from './themes/index.js';

export interface AppProps {
  projectRoot: string;
  initialSettings: ResolvedSettings;
  initialProvider?: Provider;
  initialProviderId?: ProviderId;
  initialModel?: string;
  needsOnboarding: boolean;
  resumeSession?: SavedSession;
  availableSessionsForPicker?: SavedSession[];
  showResumePicker?: boolean;
  mcpManager: McpManager;
  allowSensitiveFiles?: boolean;
}

function uid(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function messagesToUiEntries(msgs: Message[]): UiChatEntry[] {
  const out: UiChatEntry[] = [];
  for (const m of msgs) {
    const text =
      typeof m.content === 'string'
        ? m.content
        : m.content
            .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
            .map((p) => p.text)
            .join('\n');

    if (m.role === 'user') {
      out.push({ id: uid(), kind: 'user', text });
    } else if (m.role === 'assistant' && text) {
      out.push({ id: uid(), kind: 'assistant', text });
    } else if (m.role === 'tool') {
      out.push({
        id: uid(),
        kind: 'tool',
        toolName: m.toolName ?? 'tool',
        toolOk: !text.toLowerCase().startsWith('error') && !text.toLowerCase().includes('denied'),
        text: text.split(/\r?\n/)[0] ?? '',
      });
    }
  }
  return out;
}

export const App: React.FC<AppProps> = ({
  projectRoot,
  initialSettings,
  initialProvider,
  initialProviderId,
  initialModel,
  needsOnboarding,
  resumeSession,
  availableSessionsForPicker,
  showResumePicker = false,
  mcpManager,
  allowSensitiveFiles = false,
}) => {
  const { exit } = useApp();

  const [themeName, setThemeName] = useState<ThemeName>(initialSettings.theme);
  const theme = getTheme(themeName);

  const [onboarding, setOnboarding] = useState(needsOnboarding);
  const [pickingSession, setPickingSession] = useState(showResumePicker);

  const [provider, setProvider] = useState<Provider | undefined>(initialProvider);
  const [providerId, setProviderId] = useState<ProviderId | undefined>(initialProviderId);
  const [model, setModel] = useState<string | undefined>(initialModel);

  const [agentMode, setAgentMode] = useState<AgentMode>(
    resumeSession?.agentMode ?? (initialSettings.permissionMode === 'plan' ? 'plan' : 'build'),
  );
  const [basePermissionMode] = useState<PermissionMode>(
    initialSettings.permissionMode === 'plan' ? 'default' : initialSettings.permissionMode,
  );
  const effectivePermissionMode: PermissionMode =
    agentMode === 'plan' ? 'plan' : basePermissionMode;

  const [sessionId, setSessionId] = useState<string>(resumeSession?.id ?? generateSessionId());
  const [messages, setMessages] = useState<Message[]>(resumeSession?.messages ?? []);
  const [entries, setEntries] = useState<UiChatEntry[]>(() =>
    resumeSession ? messagesToUiEntries(resumeSession.messages) : [],
  );

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [spinnerState, setSpinnerState] = useState<AgentSpinnerState>('idle');
  const [spinnerDetail, setSpinnerDetail] = useState<string | undefined>();
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [scrollOffset, setScrollOffset] = useState(0);

  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [usage, setUsage] = useState<Usage>(
    resumeSession?.usage ?? { inputTokens: 0, outputTokens: 0 },
  );
  const [costUsd, setCostUsd] = useState<number>(resumeSession?.costUsd ?? 0);

  const [pendingApproval, setPendingApproval] = useState<{
    request: ApprovalRequest;
    resolve: (d: ApprovalDecision) => void;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const undoStackRef = useRef<UndoSnapshot[]>([]);
  const permissionsRef = useRef<PermissionManager>(
    new PermissionManager({
      mode: effectivePermissionMode,
      allowedPatterns: initialSettings.allowedCommandPatterns,
      deniedPatterns: initialSettings.deniedCommandPatterns,
      onPersistPattern: async (pattern) => {
        const current = initialSettings.allowedCommandPatterns;
        if (!current.includes(pattern)) {
          current.push(pattern);
          await saveSettings('local', { allowedCommandPatterns: [...current] }, { projectRoot });
        }
      },
    }),
  );

  const toolsRef = useRef<ToolRegistry>(new ToolRegistry(mcpManager.getTools()));

  useEffect(() => {
    permissionsRef.current.setMode(effectivePermissionMode);
  }, [effectivePermissionMode]);

  useEffect(() => {
    permissionsRef.current.setHandler((req) => {
      return new Promise<ApprovalDecision>((resolve) => {
        setPendingApproval({ request: req, resolve });
      });
    });
  }, []);

  const appendEntry = useCallback((entry: Omit<UiChatEntry, 'id'>) => {
    setEntries((prev) => [...prev, { ...entry, id: uid() }]);
    setScrollOffset(0);
  }, []);

  useEffect(() => {
    const warnings = mcpManager.getWarnings();
    for (const w of warnings) {
      appendEntry({ kind: 'system', text: w });
    }
    if (basePermissionMode === 'auto') {
      appendEntry({
        kind: 'system',
        text: 'WARNING: AUTO permission mode is active. File edits and non-dangerous commands run without prompting.',
      });
    }
    if (resumeSession) {
      appendEntry({
        kind: 'system',
        text: `Resumed session "${resumeSession.title}" (${resumeSession.messages.length} messages).`,
      });
    }
  }, []);

  const gracefulExit = useCallback(async () => {
    try {
      if (messages.length >= 2) {
        await distillSessionMemory(projectRoot, messages, { provider, model });
        await saveSession({
          id: sessionId,
          projectRoot,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          title: deriveSessionTitle(messages),
          provider: providerId,
          model,
          agentMode,
          messages,
          usage,
          costUsd,
        });
      }
      await mcpManager.closeAll();
    } catch {
      // best-effort shutdown
    }
    exit();
  }, [
    agentMode,
    costUsd,
    exit,
    mcpManager,
    messages,
    model,
    projectRoot,
    provider,
    providerId,
    sessionId,
    usage,
  ]);

  useInput((char, key) => {
    if (onboarding || pickingSession || pendingApproval) return;

    if (key.escape && busy) {
      abortRef.current?.abort();
      return;
    }

    if (key.ctrl && char === 'c') {
      if (busy) {
        abortRef.current?.abort();
      } else {
        void gracefulExit();
      }
      return;
    }

    if (key.tab && !busy) {
      setAgentMode((prev) => {
        const next: AgentMode = prev === 'build' ? 'plan' : 'build';
        appendEntry({
          kind: 'system',
          text:
            next === 'plan'
              ? 'Switched to PLAN mode (read-only exploration & planning).'
              : 'Switched to BUILD mode (full tool access).',
        });
        return next;
      });
      return;
    }

    if (key.pageUp || (key.ctrl && char === 'u')) {
      setScrollOffset((o) => Math.min(Math.max(0, entries.length - 4), o + 5));
    } else if (key.pageDown || (key.ctrl && char === 'd')) {
      setScrollOffset((o) => Math.max(0, o - 5));
    }
  });

  const handleSlashCommand = async (raw: string): Promise<boolean> => {
    const parts = raw.trim().split(/\s+/);
    const cmd = parts[0]?.toLowerCase() ?? '';
    const arg = parts.slice(1).join(' ').trim();

    switch (cmd) {
      case '/help': {
        appendEntry({
          kind: 'system',
          text: [
            'Slash commands:',
            '  /help             Show this help',
            '  /model [id]       Show/switch model (or list available models)',
            '  /agent [build|plan] Switch agent mode (or press Tab)',
            '  /plan <goal>      Run orchestrator workflow on a large goal',
            '  /clear            Clear conversation history',
            '  /compact          Summarize older turns & distill memory',
            '  /cost             Show token usage and estimated USD cost',
            '  /init             Scan repo and generate ZORVEX.md',
            '  /memory           View project memory (.zorvex/memory/*.md)',
            '  /undo             Revert last file edit/write snapshot',
            '  /theme [name]     Switch theme (zorvex-dark, zorvex-light, terminal)',
            '  /exit             Save session, distill memory, and quit',
            'Shortcuts: Tab (switch build/plan) · Esc/Ctrl+C (cancel) · PgUp/PgDn (scroll) · @file (attach file)',
          ].join('\n'),
        });
        return true;
      }

      case '/exit':
      case '/quit': {
        await gracefulExit();
        return true;
      }

      case '/clear': {
        setMessages([]);
        setEntries([]);
        setTodos([]);
        setSessionId(generateSessionId());
        appendEntry({ kind: 'system', text: 'Started a fresh conversation.' });
        return true;
      }

      case '/cost': {
        appendEntry({
          kind: 'system',
          text: `Session tokens: ${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out · Est. cost: ${formatCostUsd(costUsd)}`,
        });
        return true;
      }

      case '/agent': {
        const next: AgentMode =
          arg === 'plan' || arg === 'build' ? arg : agentMode === 'build' ? 'plan' : 'build';
        setAgentMode(next);
        appendEntry({ kind: 'system', text: `Agent mode set to ${next.toUpperCase()}.` });
        return true;
      }

      case '/theme': {
        const valid: ThemeName[] = ['zorvex-dark', 'zorvex-light', 'terminal'];
        const next = valid.includes(arg as ThemeName)
          ? (arg as ThemeName)
          : valid[(valid.indexOf(themeName) + 1) % valid.length]!;
        setThemeName(next);
        await saveSettings('user', { theme: next });
        appendEntry({ kind: 'system', text: `Theme switched to "${next}".` });
        return true;
      }

      case '/model': {
        if (!arg) {
          if (provider && providerId) {
            appendEntry({ kind: 'system', text: `Fetching models for ${providerId}...` });
            const list = await fetchProviderModels(provider, providerId);
            const preview = list
              .slice(0, 15)
              .map((m) => `  ${m.id === model ? '*' : ' '} ${m.id}`)
              .join('\n');
            appendEntry({
              kind: 'system',
              text: `Current: ${model}\nTop models (${list.length} total):\n${preview}\nUse "/model <model-id>" to switch.`,
            });
          } else {
            appendEntry({ kind: 'system', text: `Current model: ${model ?? '(none)'}` });
          }
          return true;
        }
        setModel(arg);
        await saveSettings('user', { model: arg });
        appendEntry({ kind: 'system', text: `Switched model to "${arg}".` });
        return true;
      }

      case '/init': {
        appendEntry({ kind: 'system', text: 'Scanning repository to generate ZORVEX.md...' });
        const res = await scanProjectAndGenerateZorvexMd(projectRoot, { provider, model });
        appendEntry({
          kind: 'system',
          text: `Generated ${res.filePath} (${res.usedLlm ? 'LLM-assisted' : 'static scan'}).`,
        });
        return true;
      }

      case '/memory': {
        if (arg.startsWith('add ')) {
          const rest = arg.slice(4).trim();
          const [catRaw, ...noteParts] = rest.split(/\s+/);
          const cat = catRaw as MemoryCategory;
          const note = noteParts.join(' ').trim();
          if (MEMORY_CATEGORIES.includes(cat) && note) {
            const res = await appendMemoryEntries(projectRoot, cat, [note]);
            appendEntry({
              kind: 'system',
              text: `Added ${res.added.length} entry to ${cat}.md.`,
            });
            return true;
          }
        }
        const files = await listMemoryFiles(projectRoot);
        if (files.length === 0) {
          appendEntry({
            kind: 'system',
            text: 'No project memory saved yet in .zorvex/memory/. Use `/memory add project <fact>` or continue coding.',
          });
        } else {
          appendEntry({
            kind: 'system',
            text: files.map((f) => `[${f.name}]\n${f.content.trim()}`).join('\n\n'),
          });
        }
        return true;
      }

      case '/undo': {
        const snap = undoStackRef.current.pop();
        if (!snap) {
          appendEntry({ kind: 'system', text: 'Nothing to undo.' });
          return true;
        }
        for (const f of snap.files) {
          if (f.existedBefore && f.previousContent !== null) {
            await fs.writeFile(f.filePath, f.previousContent, 'utf8');
          } else if (!f.existedBefore) {
            await fs.unlink(f.filePath).catch(() => {});
          }
        }
        appendEntry({ kind: 'system', text: `Reverted: ${snap.description}` });
        return true;
      }

      case '/compact': {
        setBusy(true);
        setSpinnerState('thinking');
        setSpinnerDetail('Compacting conversation...');
        const res = await compactConversation(messages, {
          projectRoot,
          provider,
          model,
        });
        setMessages(res.messages);
        setBusy(false);
        setSpinnerState('done');
        setSpinnerDetail(undefined);
        appendEntry({
          kind: 'system',
          text: `Compacted conversation (${res.distilledCount} memory items distilled).\n${res.summary}`,
        });
        return true;
      }

      case '/orchestrate': {
        if (!arg || !provider || !model) {
          appendEntry({
            kind: 'error',
            text: 'Usage: /orchestrate <large goal>',
          });
          return true;
        }
        setBusy(true);
        setSpinnerState('thinking');
        setSpinnerDetail('Orchestrating multi-unit workflow...');
        const controller = new AbortController();
        abortRef.current = controller;
        try {
          const out = await runOrchestratedWorkflow({
            goal: arg,
            projectRoot,
            provider,
            model,
            permissionMode: effectivePermissionMode,
            permissions: permissionsRef.current,
            tools: toolsRef.current,
            signal: controller.signal,
            onProgress: (msg) => setSpinnerDetail(msg),
          });
          setUsage((u) => ({
            inputTokens: u.inputTokens + out.usage.inputTokens,
            outputTokens: u.outputTokens + out.usage.outputTokens,
          }));
          setCostUsd((c) => c + out.costUsd);
          appendEntry({
            kind: 'assistant',
            text:
              `### Orchestrator Summary\n` +
              out.units
                .map((u) => `- **${u.unit.title}** (${u.ok ? 'done' : 'failed'})`)
                .join('\n') +
              `\n\n### Verification\n${out.verificationSummary}`,
          });
        } finally {
          setBusy(false);
          setSpinnerState('done');
          setSpinnerDetail(undefined);
          abortRef.current = null;
        }
        return true;
      }

      default:
        appendEntry({
          kind: 'error',
          text: `Unknown command: ${cmd}. Type /help for commands.`,
        });
        return true;
    }
  };

  const handleSubmit = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    setInput('');

    if (text.startsWith('/')) {
      await handleSlashCommand(text);
      return;
    }

    if (!provider || !model) {
      setOnboarding(true);
      return;
    }

    const parsed = await parseUserMentionsAndImages(text, projectRoot, true);
    for (const w of parsed.warnings) {
      appendEntry({ kind: 'system', text: w });
    }

    const userMsg: Message = { role: 'user', content: parsed.content };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    appendEntry({
      kind: 'user',
      text:
        text +
        (parsed.attachedFiles.length > 0
          ? `\n[attached: ${parsed.attachedFiles.join(', ')}]`
          : '') +
        (parsed.attachedImages.length > 0 ? `\n[images: ${parsed.attachedImages.length}]` : ''),
    });

    setBusy(true);
    setStreamingText('');
    setStreamingThinking('');
    const controller = new AbortController();
    abortRef.current = controller;

    let streamBuf = '';
    let thinkBuf = '';

    try {
      const result = await runAgentTurn({
        projectRoot,
        provider,
        model,
        agentMode,
        permissionMode: effectivePermissionMode,
        permissions: permissionsRef.current,
        tools: toolsRef.current,
        messages: nextMessages,
        todos,
        maxIterations: initialSettings.maxIterations,
        autoCompactRatio: initialSettings.autoCompactRatio,
        mcpServerNames: mcpManager.getConnectedServerNames(),
        allowSensitiveFiles,
        signal: controller.signal,
        callbacks: {
          onStateChange: (state, detail) => {
            setSpinnerState(state);
            setSpinnerDetail(detail);
          },
          onThinkingDelta: (delta) => {
            thinkBuf += delta;
            setStreamingThinking(thinkBuf);
          },
          onTextDelta: (delta) => {
            streamBuf += delta;
            setStreamingText(streamBuf);
          },
          onToolStart: (tc) => {
            if (streamBuf || thinkBuf) {
              appendEntry({
                kind: 'assistant',
                text: streamBuf,
                thinking: thinkBuf || undefined,
              });
              streamBuf = '';
              thinkBuf = '';
              setStreamingText('');
              setStreamingThinking('');
            }
            setSpinnerDetail(`${tc.name}`);
          },
          onToolEnd: (tc, res) => {
            appendEntry({
              kind: 'tool',
              toolName: tc.name,
              toolOk: res.ok,
              text: res.output.split(/\r?\n/)[0] ?? '',
            });
          },
          onAutoCompact: (summary) => {
            appendEntry({
              kind: 'system',
              text: `Auto-compacted conversation history:\n${summary.slice(0, 300)}`,
            });
          },
          onTodosChange: (nextTodos) => {
            setTodos(nextTodos);
          },
          onUndoSnapshot: (snap) => {
            undoStackRef.current.push(snap);
          },
        },
      });

      if (streamBuf || thinkBuf) {
        appendEntry({
          kind: 'assistant',
          text: streamBuf,
          thinking: thinkBuf || undefined,
        });
      }
      setStreamingText('');
      setStreamingThinking('');
      setMessages(result.messages);

      const nextUsage: Usage = {
        inputTokens: usage.inputTokens + result.usage.inputTokens,
        outputTokens: usage.outputTokens + result.usage.outputTokens,
      };
      const nextCost = costUsd + result.costUsd;
      setUsage(nextUsage);
      setCostUsd(nextCost);

      if (result.error) {
        appendEntry({ kind: 'error', text: result.error });
      } else if (result.aborted) {
        appendEntry({ kind: 'system', text: 'Generation cancelled.' });
      }

      await saveSession({
        id: sessionId,
        projectRoot,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        title: deriveSessionTitle(result.messages),
        provider: providerId,
        model,
        agentMode,
        messages: result.messages,
        usage: nextUsage,
        costUsd: nextCost,
      });
    } finally {
      setBusy(false);
      setStreamingText('');
      setStreamingThinking('');
      abortRef.current = null;
    }
  };

  if (onboarding) {
    return (
      <Onboarding
        theme={theme}
        onCancel={() => exit()}
        onComplete={(res) => {
          const p = createProvider({
            provider: res.provider,
            apiKey: res.apiKey,
            customProvider:
              res.provider === 'custom'
                ? {
                    baseUrl: res.customBaseUrl ?? '',
                    model: res.model,
                    name: res.customName,
                  }
                : undefined,
          });
          setProvider(p);
          setProviderId(res.provider);
          setModel(res.model);
          setOnboarding(false);
          appendEntry({
            kind: 'system',
            text: `Configured ${res.provider} (${res.model}). Ready to code!`,
          });
        }}
      />
    );
  }

  if (pickingSession && availableSessionsForPicker) {
    return (
      <SessionPicker
        sessions={availableSessionsForPicker}
        theme={theme}
        onCancel={() => setPickingSession(false)}
        onSelect={(sess) => {
          setSessionId(sess.id);
          setMessages(sess.messages);
          setEntries(messagesToUiEntries(sess.messages));
          setUsage(sess.usage);
          setCostUsd(sess.costUsd);
          setAgentMode(sess.agentMode);
          setPickingSession(false);
          appendEntry({
            kind: 'system',
            text: `Resumed session "${sess.title}".`,
          });
        }}
      />
    );
  }

  return (
    <Box flexDirection="column" minHeight={16}>
      {entries.length === 0 && (
        <Box gap={2} paddingX={1} marginBottom={1}>
          <Text color={theme.primary} bold>
            {ZORVEX_COMPACT_LOGO}
          </Text>
          <Box flexDirection="column" justifyContent="center">
            <Text color={theme.primary} bold>
              Zorvex · Terminal AI Coding Agent
            </Text>
            <Text color={theme.muted}>Project: {projectRoot}</Text>
            <Text color={theme.muted}>
              /init to generate ZORVEX.md · @file to attach · Tab to switch build/plan · /help
            </Text>
          </Box>
        </Box>
      )}

      <ChatView
        entries={entries}
        streamingText={streamingText}
        streamingThinking={streamingThinking}
        todos={todos}
        theme={theme}
        scrollOffset={scrollOffset}
      />

      {pendingApproval && (
        <ApprovalPrompt
          request={pendingApproval.request}
          theme={theme}
          diffStyle={initialSettings.diffStyle}
          onResolve={(decision) => {
            const current = pendingApproval;
            setPendingApproval(null);
            current.resolve(decision);
          }}
        />
      )}

      <StatusBar
        theme={theme}
        agentMode={agentMode}
        provider={providerId}
        model={model}
        permissionMode={effectivePermissionMode}
        spinnerState={spinnerState}
        spinnerDetail={spinnerDetail}
        inputTokens={usage.inputTokens}
        outputTokens={usage.outputTokens}
        costUsd={costUsd}
        mcpCount={mcpManager.getConnectedServerNames().length}
      />

      <InputBox
        value={input}
        onChange={setInput}
        onSubmit={(val) => void handleSubmit(val)}
        disabled={busy || Boolean(pendingApproval)}
        theme={theme}
      />
    </Box>
  );
};
