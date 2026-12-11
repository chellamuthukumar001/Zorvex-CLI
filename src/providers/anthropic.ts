import { defaultModelsForProvider } from './pricing.js';
import { classifyHttpError, classifyUnknownError, fetchWithRetry } from './retry.js';
import { safeJsonParse } from './openaiCompat.js';
import { parseSseStream } from './sse.js';
import type {
  ChatOptions,
  ContentPart,
  Message,
  ModelInfo,
  Provider,
  StreamEvent,
  ToolDefinition,
} from './types.js';

function toAnthropicContent(content: string | ContentPart[]): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }
  return content.map((p) => {
    if (p.type === 'text') {
      return { type: 'text', text: p.text };
    }
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: p.mediaType,
        data: p.dataBase64,
      },
    };
  });
}

function toAnthropicMessages(
  messages: Message[],
  systemPrompt?: string,
): { system?: string; messages: Array<Record<string, unknown>> } {
  const sysParts: string[] = [];
  if (systemPrompt && systemPrompt.trim().length > 0) {
    sysParts.push(systemPrompt.trim());
  }

  const out: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('\n');
      if (text.trim()) sysParts.push(text.trim());
      continue;
    }

    if (msg.role === 'user') {
      const blocks = toAnthropicContent(msg.content);
      const last = out[out.length - 1];
      if (last && last.role === 'user') {
        last.content.push(...blocks);
      } else {
        out.push({ role: 'user', content: blocks });
      }
      continue;
    }

    if (msg.role === 'tool') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('\n');
      const block = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId ?? '',
        content: text,
      };
      const last = out[out.length - 1];
      if (last && last.role === 'user') {
        last.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('');
      if (text.length > 0) {
        blocks.push({ type: 'text', text });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          });
        }
      }
      if (blocks.length === 0) {
        blocks.push({ type: 'text', text: '' });
      }
      out.push({ role: 'assistant', content: blocks });
    }
  }

  return {
    system: sysParts.length > 0 ? sysParts.join('\n\n') : undefined,
    messages: out,
  };
}

export class AnthropicProvider implements Provider {
  readonly id = 'anthropic' as const;
  readonly label = 'Anthropic';
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(apiKey: string, baseUrl = 'https://api.anthropic.com/v1') {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  async *chat(
    messages: Message[],
    tools: ToolDefinition[],
    opts: ChatOptions,
  ): AsyncIterable<StreamEvent> {
    const converted = toAnthropicMessages(messages, opts.systemPrompt);
    const body: Record<string, unknown> = {
      model: opts.model,
      max_tokens: opts.maxTokens ?? 8192,
      messages: converted.messages,
      stream: true,
    };
    if (converted.system) {
      body.system = converted.system;
    }
    if (opts.temperature !== undefined) {
      body.temperature = opts.temperature;
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    let response: Response;
    try {
      response = await fetchWithRetry(
        'anthropic',
        `${this.baseUrl}/messages`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(body),
        },
        { signal: opts.signal },
      );
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError('anthropic', err) };
      return;
    }

    if (!response.body) {
      yield {
        type: 'error',
        error: classifyUnknownError('anthropic', new Error('Empty response stream')),
      };
      return;
    }

    const activeToolBlocks = new Map<number, { id: string; name: string; json: string }>();
    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason: string | undefined;

    try {
      for await (const ev of parseSseStream(response.body, opts.signal)) {
        if (!ev.data || ev.data === '[DONE]') continue;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          continue;
        }

        const type = payload.type as string | undefined;

        if (type === 'error') {
          const errObj = payload.error as { message?: string; type?: string } | undefined;
          const msg = errObj?.message ?? JSON.stringify(payload);
          yield {
            type: 'error',
            error: classifyHttpError('anthropic', 400, msg),
          };
          return;
        }

        if (type === 'message_start') {
          const msgObj = payload.message as { usage?: { input_tokens?: number } } | undefined;
          inputTokens = msgObj?.usage?.input_tokens ?? 0;
        } else if (type === 'content_block_start') {
          const idx = typeof payload.index === 'number' ? payload.index : 0;
          const block = payload.content_block as Record<string, unknown> | undefined;
          if (block?.type === 'tool_use') {
            activeToolBlocks.set(idx, {
              id: String(block.id ?? `tool_${idx}`),
              name: String(block.name ?? ''),
              json: '',
            });
          }
        } else if (type === 'content_block_delta') {
          const idx = typeof payload.index === 'number' ? payload.index : 0;
          const delta = payload.delta as Record<string, unknown> | undefined;
          if (!delta) continue;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            yield { type: 'text_delta', text: delta.text };
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            yield { type: 'thinking_delta', text: delta.thinking };
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const existing = activeToolBlocks.get(idx);
            if (existing) {
              existing.json += delta.partial_json;
            }
          }
        } else if (type === 'content_block_stop') {
          const idx = typeof payload.index === 'number' ? payload.index : 0;
          const existing = activeToolBlocks.get(idx);
          if (existing && existing.name) {
            yield {
              type: 'tool_call',
              toolCall: {
                id: existing.id,
                name: existing.name,
                arguments: safeJsonParse(existing.json),
              },
            };
            activeToolBlocks.delete(idx);
          }
        } else if (type === 'message_delta') {
          const delta = payload.delta as { stop_reason?: string } | undefined;
          if (delta?.stop_reason) finishReason = delta.stop_reason;
          const usageObj = payload.usage as { output_tokens?: number } | undefined;
          if (usageObj?.output_tokens !== undefined) {
            outputTokens = usageObj.output_tokens;
          }
        }
      }

      if (inputTokens > 0 || outputTokens > 0) {
        yield { type: 'usage', usage: { inputTokens, outputTokens } };
      }
      yield { type: 'done', finishReason };
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError('anthropic', err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const res = await fetchWithRetry(
        'anthropic',
        `${this.baseUrl}/models`,
        { method: 'GET', headers: this.headers() },
        { maxRetries: 1 },
      );
      const json = (await res.json()) as {
        data?: Array<{ id: string; display_name?: string }>;
      };
      if (!json.data || json.data.length === 0) {
        return defaultModelsForProvider('anthropic');
      }
      return json.data.map((m) => ({
        id: m.id,
        name: m.display_name || m.id,
        provider: 'anthropic',
        contextWindow: 200_000,
        supportsVision: true,
      }));
    } catch {
      return defaultModelsForProvider('anthropic');
    }
  }

  async validateKey(testModel?: string): Promise<{ ok: boolean; error?: string }> {
    const model = testModel ?? defaultModelsForProvider('anthropic')[0]!.id;
    try {
      await fetchWithRetry(
        'anthropic',
        `${this.baseUrl}/messages`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({
            model,
            max_tokens: 8,
            messages: [{ role: 'user', content: 'Reply with OK' }],
          }),
        },
        { maxRetries: 0 },
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, error: classifyUnknownError('anthropic', err).message };
    }
  }
}
