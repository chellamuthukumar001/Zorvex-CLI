import type { Message, Provider } from '../providers/types.js';
import { appendMemoryEntries, type MemoryCategory } from './store.js';

function extractText(msg: Message): string {
  if (typeof msg.content === 'string') return msg.content;
  return msg.content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

/**
 * Deterministic heuristic extraction for commands and edited files from tool calls.
 */
export function extractHeuristicMemory(messages: Message[]): Record<MemoryCategory, string[]> {
  const commands: string[] = [];
  const project: string[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        if (tc.name === 'run_command' && typeof tc.arguments.command === 'string') {
          const toolResult = messages.find(
            (m, idx) => idx > i && m.role === 'tool' && m.toolCallId === tc.id,
          );
          const resultText = toolResult ? extractText(toolResult) : '';
          if (resultText.startsWith('Exit code: 0')) {
            const cmd = tc.arguments.command.trim();
            if (
              cmd.length <= 120 &&
              /\b(test|build|lint|typecheck|vitest|pytest|cargo|go)\b/i.test(cmd)
            ) {
              commands.push(`Verified command: \`${cmd}\``);
            }
          }
        } else if (
          (tc.name === 'write_file' || tc.name === 'edit_file') &&
          typeof tc.arguments.path === 'string'
        ) {
          const p = tc.arguments.path.trim();
          if (p === 'ZORVEX.md' || p === 'package.json' || p === 'tsconfig.json') {
            project.push(`Key project config file: ${p}`);
          }
        }
      }
    }
  }

  return {
    project,
    conventions: [],
    commands,
    decisions: [],
  };
}

export async function distillSessionMemory(
  projectRoot: string,
  messages: Message[],
  opts?: { provider?: Provider; model?: string; signal?: AbortSignal },
): Promise<number> {
  if (messages.length < 2) return 0;

  let addedCount = 0;

  // Always capture deterministic verified commands/files
  const heuristic = extractHeuristicMemory(messages);
  for (const cat of ['project', 'commands'] as MemoryCategory[]) {
    if (heuristic[cat].length > 0) {
      const res = await appendMemoryEntries(projectRoot, cat, heuristic[cat]);
      addedCount += res.added.length;
    }
  }

  // Optional LLM distillation for decisions & conventions if provider is supplied
  if (opts?.provider && opts.model && messages.length >= 4) {
    try {
      const transcript = messages
        .slice(-20)
        .map((m) => `${m.role.toUpperCase()}: ${extractText(m).slice(0, 600)}`)
        .join('\n\n');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      let rawJson = '';
      try {
        for await (const ev of opts.provider.chat(
          [
            {
              role: 'user',
              content:
                `Distill at most 5 durable, non-obvious facts from this coding session into strict JSON:\n` +
                `{"project":[],"conventions":[],"commands":[],"decisions":[]}\n` +
                `Each array item should be a short 1-sentence string. Omit trivial or temporary details.\n\n` +
                transcript,
            },
          ],
          [],
          {
            model: opts.model,
            maxTokens: 400,
            temperature: 0.1,
            signal: controller.signal,
            systemPrompt: 'Return only valid JSON matching the requested schema.',
          },
        )) {
          if (ev.type === 'text_delta') rawJson += ev.text;
        }
      } finally {
        clearTimeout(timeout);
      }

      const jsonMatch = rawJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as Partial<Record<MemoryCategory, unknown>>;
        for (const cat of ['project', 'conventions', 'commands', 'decisions'] as MemoryCategory[]) {
          const arr = parsed[cat];
          if (Array.isArray(arr)) {
            const strings = arr.filter(
              (x): x is string => typeof x === 'string' && x.trim().length > 0,
            );
            if (strings.length > 0) {
              const res = await appendMemoryEntries(projectRoot, cat, strings);
              addedCount += res.added.length;
            }
          }
        }
      }
    } catch {
      // Distillation is best-effort; never fail session close or compact
    }
  }

  return addedCount;
}
