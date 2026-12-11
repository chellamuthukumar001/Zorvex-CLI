import { getModelPricing } from '../providers/pricing.js';
import type { Message, Provider } from '../providers/types.js';
import { distillSessionMemory } from '../memory/distill.js';

export function estimateMessageTokens(messages: Message[]): number {
  let chars = 0;
  let imageTokens = 0;

  for (const m of messages) {
    if (typeof m.content === 'string') {
      chars += m.content.length;
    } else {
      for (const p of m.content) {
        if (p.type === 'text') chars += p.text.length;
        else imageTokens += 1000;
      }
    }
    if (m.toolCalls) {
      chars += JSON.stringify(m.toolCalls).length;
    }
  }

  return Math.ceil(chars / 4) + imageTokens;
}

export function shouldAutoCompact(messages: Message[], model: string, ratio = 0.8): boolean {
  if (messages.length < 10) return false;
  const ctxWindow = getModelPricing(model).contextWindow;
  const est = estimateMessageTokens(messages);
  return est >= Math.floor(ctxWindow * ratio);
}

function messageText(m: Message): string {
  if (typeof m.content === 'string') return m.content;
  return m.content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

/**
 * Finds a safe split index preserving recent turns without splitting assistant toolCalls from tool responses.
 */
function findSafeSplitIndex(messages: Message[], keepRecent = 6): number {
  if (messages.length <= keepRecent) return 0;
  let split = messages.length - keepRecent;
  while (split > 0 && messages[split]?.role === 'tool') {
    split -= 1;
  }
  return split;
}

export async function compactConversation(
  messages: Message[],
  opts: {
    projectRoot: string;
    provider?: Provider;
    model?: string;
    signal?: AbortSignal;
    keepRecent?: number;
  },
): Promise<{ messages: Message[]; summary: string; distilledCount: number }> {
  const splitIdx = findSafeSplitIndex(messages, opts.keepRecent ?? 6);
  if (splitIdx <= 1) {
    return { messages, summary: 'Conversation already compact.', distilledCount: 0 };
  }

  const older = messages.slice(0, splitIdx);
  const recent = messages.slice(splitIdx);

  const distilledCount = await distillSessionMemory(opts.projectRoot, older, {
    provider: opts.provider,
    model: opts.model,
    signal: opts.signal,
  });

  let summary = '';
  if (opts.provider && opts.model) {
    try {
      const transcript = older
        .map((m) => `[${m.role}] ${messageText(m).slice(0, 1200)}`)
        .join('\n\n');

      for await (const ev of opts.provider.chat(
        [
          {
            role: 'user',
            content:
              `Summarize the following earlier coding conversation concisely so the agent can continue seamlessly. ` +
              `Include: user goal, files inspected/edited, commands run and their outcomes, errors resolved, and pending work.\n\n` +
              transcript,
          },
        ],
        [],
        {
          model: opts.model,
          maxTokens: 900,
          temperature: 0.1,
          signal: opts.signal,
          systemPrompt: 'Produce a crisp, factual technical summary.',
        },
      )) {
        if (ev.type === 'text_delta') summary += ev.text;
      }
    } catch {
      // Fallback to deterministic summary below
    }
  }

  if (!summary.trim()) {
    const userGoals = older
      .filter((m) => m.role === 'user')
      .map((m) => messageText(m).slice(0, 200))
      .slice(-5);
    const editedFiles = new Set<string>();
    for (const m of older) {
      if (m.role === 'assistant' && m.toolCalls) {
        for (const tc of m.toolCalls) {
          if (
            (tc.name === 'write_file' || tc.name === 'edit_file') &&
            typeof tc.arguments.path === 'string'
          ) {
            editedFiles.add(tc.arguments.path);
          }
        }
      }
    }
    summary = [
      `Compacted ${older.length} earlier messages.`,
      userGoals.length > 0 ? `User requests: ${userGoals.join(' | ')}` : '',
      editedFiles.size > 0 ? `Files modified: ${Array.from(editedFiles).join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const summaryMsg: Message = {
    role: 'user',
    content: `<conversation_summary>\n${summary.trim()}\n</conversation_summary>`,
  };

  return {
    messages: [summaryMsg, ...recent],
    summary: summary.trim(),
    distilledCount,
  };
}
