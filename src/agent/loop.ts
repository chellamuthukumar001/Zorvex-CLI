import type { AgentMode, PermissionMode } from '../config/settings.js';
import { estimateCostUsd } from '../providers/pricing.js';
import type { Message, Provider, ToolCallRequest, Usage } from '../providers/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { TodoItem } from '../tools/todo.js';
import type { ToolExecutionContext, UndoSnapshot } from '../tools/types.js';
import type { PermissionManager } from '../permissions/policy.js';
import { compactConversation, shouldAutoCompact } from './compact.js';
import { buildSystemPrompt } from './systemPrompt.js';

export type AgentSpinnerState =
  'idle' | 'thinking' | 'streaming' | 'running_tool' | 'done' | 'error';

export interface AgentRunCallbacks {
  onStateChange?: (state: AgentSpinnerState, detail?: string) => void;
  onTextDelta?: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onToolStart?: (toolCall: ToolCallRequest) => void;
  onToolOutputChunk?: (toolCallId: string, chunk: string) => void;
  onToolEnd?: (toolCall: ToolCallRequest, result: { ok: boolean; output: string }) => void;
  onUsage?: (turnUsage: Usage, turnCostUsd: number) => void;
  onAutoCompact?: (summary: string) => void;
  onTodosChange?: (todos: TodoItem[]) => void;
  onUndoSnapshot?: (snapshot: UndoSnapshot) => void;
}

export interface AgentRunOptions {
  projectRoot: string;
  provider: Provider;
  model: string;
  agentMode: AgentMode;
  permissionMode: PermissionMode;
  permissions: PermissionManager;
  tools: ToolRegistry;
  messages: Message[];
  todos: TodoItem[];
  maxIterations?: number;
  autoCompactRatio?: number;
  mcpServerNames?: string[];
  allowSensitiveFiles?: boolean;
  signal?: AbortSignal;
  callbacks?: AgentRunCallbacks;
}

export interface AgentRunResult {
  messages: Message[];
  finalText: string;
  iterations: number;
  usage: Usage;
  costUsd: number;
  aborted: boolean;
  error?: string;
}

export async function runAgentTurn(opts: AgentRunOptions): Promise<AgentRunResult> {
  const maxIterations = opts.maxIterations ?? 30;
  const callbacks = opts.callbacks ?? {};
  const workingMessages: Message[] = [...opts.messages];
  const totalUsage: Usage = { inputTokens: 0, outputTokens: 0 };
  let totalCostUsd = 0;
  let finalText = '';
  let iterations = 0;

  while (iterations < maxIterations) {
    if (opts.signal?.aborted) {
      callbacks.onStateChange?.('idle', 'Cancelled');
      return {
        messages: workingMessages,
        finalText,
        iterations,
        usage: totalUsage,
        costUsd: totalCostUsd,
        aborted: true,
      };
    }

    iterations += 1;

    if (shouldAutoCompact(workingMessages, opts.model, opts.autoCompactRatio ?? 0.8)) {
      callbacks.onStateChange?.('thinking', 'Compacting conversation history...');
      const compacted = await compactConversation(workingMessages, {
        projectRoot: opts.projectRoot,
        provider: opts.provider,
        model: opts.model,
        signal: opts.signal,
      });
      workingMessages.splice(0, workingMessages.length, ...compacted.messages);
      callbacks.onAutoCompact?.(compacted.summary);
    }

    const systemPrompt = await buildSystemPrompt({
      projectRoot: opts.projectRoot,
      agentMode: opts.agentMode,
      permissionMode: opts.permissionMode,
      mcpServers: opts.mcpServerNames,
    });

    const toolDefs = opts.tools.getDefinitionsForMode(opts.agentMode);
    callbacks.onStateChange?.('thinking', `Thinking (${opts.model})...`);

    let assistantText = '';
    const toolCalls: ToolCallRequest[] = [];
    let turnUsage: Usage = { inputTokens: 0, outputTokens: 0 };
    let streamError: string | undefined;

    for await (const ev of opts.provider.chat(workingMessages, toolDefs, {
      model: opts.model,
      systemPrompt,
      signal: opts.signal,
    })) {
      if (ev.type === 'thinking_delta') {
        callbacks.onThinkingDelta?.(ev.text);
      } else if (ev.type === 'text_delta') {
        callbacks.onStateChange?.('streaming');
        assistantText += ev.text;
        callbacks.onTextDelta?.(ev.text);
      } else if (ev.type === 'tool_call') {
        toolCalls.push(ev.toolCall);
      } else if (ev.type === 'usage') {
        turnUsage = ev.usage;
      } else if (ev.type === 'error') {
        streamError = ev.error.message;
        break;
      }
    }

    const turnCost = estimateCostUsd(opts.model, turnUsage);
    totalUsage.inputTokens += turnUsage.inputTokens;
    totalUsage.outputTokens += turnUsage.outputTokens;
    totalCostUsd += turnCost;
    if (turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0) {
      callbacks.onUsage?.(turnUsage, turnCost);
    }

    if (streamError) {
      if (opts.signal?.aborted) {
        callbacks.onStateChange?.('idle', 'Cancelled');
        return {
          messages: workingMessages,
          finalText: assistantText || finalText,
          iterations,
          usage: totalUsage,
          costUsd: totalCostUsd,
          aborted: true,
        };
      }
      callbacks.onStateChange?.('error', streamError);
      return {
        messages: workingMessages,
        finalText: assistantText || finalText,
        iterations,
        usage: totalUsage,
        costUsd: totalCostUsd,
        aborted: false,
        error: streamError,
      };
    }

    workingMessages.push({
      role: 'assistant',
      content: assistantText,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });

    if (assistantText) {
      finalText = assistantText;
    }

    if (toolCalls.length === 0) {
      callbacks.onStateChange?.('done');
      return {
        messages: workingMessages,
        finalText,
        iterations,
        usage: totalUsage,
        costUsd: totalCostUsd,
        aborted: false,
      };
    }

    // Execute requested tools locally
    for (const tc of toolCalls) {
      if (opts.signal?.aborted) {
        callbacks.onStateChange?.('idle', 'Cancelled');
        return {
          messages: workingMessages,
          finalText,
          iterations,
          usage: totalUsage,
          costUsd: totalCostUsd,
          aborted: true,
        };
      }

      callbacks.onStateChange?.('running_tool', tc.name);
      callbacks.onToolStart?.(tc);

      const tool = opts.tools.get(tc.name);
      let result: { ok: boolean; output: string };

      if (!tool) {
        result = { ok: false, output: `Unknown tool: ${tc.name}` };
      } else if (opts.agentMode === 'plan' && !tool.readOnly) {
        result = {
          ok: false,
          output: `Tool "${tc.name}" is disabled in PLAN (read-only) mode.`,
        };
      } else {
        const ctx: ToolExecutionContext = {
          projectRoot: opts.projectRoot,
          permissions: opts.permissions,
          signal: opts.signal,
          todos: opts.todos,
          allowSensitiveFiles: opts.allowSensitiveFiles,
          onTodosChange: callbacks.onTodosChange,
          onOutputChunk: (chunk) => callbacks.onToolOutputChunk?.(tc.id, chunk),
          recordUndoSnapshot: (snap) => callbacks.onUndoSnapshot?.(snap),
        };
        try {
          const execRes = await tool.execute(tc.arguments ?? {}, ctx);
          result = { ok: execRes.ok, output: execRes.output };
        } catch (err) {
          result = {
            ok: false,
            output: `Tool "${tc.name}" error: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      callbacks.onToolEnd?.(tc, result);
      workingMessages.push({
        role: 'tool',
        toolCallId: tc.id,
        toolName: tc.name,
        content: result.output,
      });
    }
  }

  const capMessage = `Reached iteration cap (${maxIterations}). Reply to continue or increase maxIterations.`;
  callbacks.onStateChange?.('done', capMessage);
  return {
    messages: workingMessages,
    finalText: finalText || capMessage,
    iterations,
    usage: totalUsage,
    costUsd: totalCostUsd,
    aborted: false,
  };
}
