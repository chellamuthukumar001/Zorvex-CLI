import { fetchWithRetry, classifyUnknownError } from './retry.js';
import { parseSseStream } from './sse.js';
import type {
  ChatOptions,
  ContentPart,
  Message,
  ModelInfo,
  Provider,
  ProviderId,
  StreamEvent,
  ToolCallRequest,
  ToolDefinition,
} from './types.js';

export interface OpenAICompatConfig {
  id: ProviderId;
  label: string;
  apiKey: string;
  baseUrl: string;
  extraHeaders?: Record<string, string>;
  includeStreamUsage?: boolean;
  defaultModels?: ModelInfo[];
}

function toOpenAIContent(content: string | ContentPart[]): string | Array<Record<string, unknown>> {
  if (typeof content === 'string') return content;
  return content.map((part) => {
    if (part.type === 'text') {
      return { type: 'text', text: part.text };
    }
    return {
      type: 'image_url',
      image_url: {
        url: `data:${part.mediaType};base64,${part.dataBase64}`,
      },
    };
  });
}

function toOpenAIMessages(
  messages: Message[],
  systemPrompt?: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (systemPrompt && systemPrompt.trim().length > 0) {
    out.push({ role: 'system', content: systemPrompt });
  }

  for (const msg of messages) {
    if (msg.role === 'system') {
      out.push({
        role: 'system',
        content: typeof msg.content === 'string' ? msg.content : toOpenAIContent(msg.content),
      });
    } else if (msg.role === 'user') {
      out.push({
        role: 'user',
        content: toOpenAIContent(msg.content),
      });
    } else if (msg.role === 'assistant') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('');

      const item: Record<string, unknown> = {
        role: 'assistant',
        content: text.length > 0 ? text : null,
      };
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        item.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        }));
      }
      out.push(item);
    } else if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content:
          typeof msg.content === 'string'
            ? msg.content
            : msg.content
                .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
                .map((p) => p.text)
                .join('\n'),
      });
    }
  }
  return out;
}

export function safeJsonParse(raw: string): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { _raw: raw };
  }
}

export class OpenAICompatProvider implements Provider {
  readonly id: ProviderId;
  readonly label: string;
  protected readonly apiKey: string;
  protected readonly baseUrl: string;
  protected readonly extraHeaders: Record<string, string>;
  protected readonly includeStreamUsage: boolean;
  protected readonly defaultModels: ModelInfo[];

  constructor(cfg: OpenAICompatConfig) {
    this.id = cfg.id;
    this.label = cfg.label;
    this.apiKey = cfg.apiKey;
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.extraHeaders = cfg.extraHeaders ?? {};
    this.includeStreamUsage = cfg.includeStreamUsage ?? true;
    this.defaultModels = cfg.defaultModels ?? [];
  }

  protected headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.extraHeaders,
    };
    if (this.apiKey) {
      h.Authorization = `Bearer ${this.apiKey}`;
    }
    return h;
  }

  async *chat(
    messages: Message[],
    tools: ToolDefinition[],
    opts: ChatOptions,
  ): AsyncIterable<StreamEvent> {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages: toOpenAIMessages(messages, opts.systemPrompt),
      stream: true,
    };
    if (this.includeStreamUsage) {
      body.stream_options = { include_usage: true };
    }
    if (opts.temperature !== undefined) {
      body.temperature = opts.temperature;
    }
    if (opts.maxTokens !== undefined) {
      body.max_tokens = opts.maxTokens;
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = 'auto';
    }

    let response: Response;
    try {
      response = await fetchWithRetry(
        this.id,
        `${this.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(body),
        },
        { signal: opts.signal },
      );
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError(this.id, err) };
      return;
    }

    if (!response.body) {
      yield {
        type: 'error',
        error: classifyUnknownError(this.id, new Error('Empty response stream')),
      };
      return;
    }

    const pendingTools = new Map<number, { id: string; name: string; args: string }>();
    let finishReason: string | undefined;

    try {
      for await (const ev of parseSseStream(response.body, opts.signal)) {
        if (ev.data === '[DONE]') break;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          continue;
        }

        const usageObj = chunk.usage as
          { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (usageObj) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: usageObj.prompt_tokens ?? 0,
              outputTokens: usageObj.completion_tokens ?? 0,
            },
          };
        }

        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        const choice = choices?.[0];
        if (!choice) continue;

        if (typeof choice.finish_reason === 'string') {
          finishReason = choice.finish_reason;
        }

        const delta = choice.delta as Record<string, unknown> | undefined;
        if (!delta) continue;

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === 'string' && reasoning.length > 0) {
          yield { type: 'thinking_delta', text: reasoning };
        }

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          yield { type: 'text_delta', text: delta.content };
        }

        const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
        if (toolCalls) {
          for (const tc of toolCalls) {
            const idx = typeof tc.index === 'number' ? tc.index : 0;
            const existing = pendingTools.get(idx) ?? {
              id: `call_${idx}_${Date.now()}`,
              name: '',
              args: '',
            };
            if (typeof tc.id === 'string' && tc.id.length > 0) {
              existing.id = tc.id;
            }
            const fn = tc.function as Record<string, unknown> | undefined;
            if (fn) {
              if (typeof fn.name === 'string' && fn.name.length > 0) {
                existing.name += fn.name;
              }
              if (typeof fn.arguments === 'string') {
                existing.args += fn.arguments;
              }
            }
            pendingTools.set(idx, existing);
          }
        }
      }

      const sortedEntries = Array.from(pendingTools.entries()).sort((a, b) => a[0] - b[0]);
      for (const [, pending] of sortedEntries) {
        if (!pending.name) continue;
        const toolCall: ToolCallRequest = {
          id: pending.id,
          name: pending.name,
          arguments: safeJsonParse(pending.args),
        };
        yield { type: 'tool_call', toolCall };
      }

      yield { type: 'done', finishReason };
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError(this.id, err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const res = await fetchWithRetry(
        this.id,
        `${this.baseUrl}/models`,
        {
          method: 'GET',
          headers: this.headers(),
        },
        { maxRetries: 1 },
      );
      const json = (await res.json()) as { data?: Array<{ id: string }> };
      if (!json.data || !Array.isArray(json.data) || json.data.length === 0) {
        return this.defaultModels;
      }
      return json.data.map((m) => ({
        id: m.id,
        name: m.id,
        provider: this.id,
        contextWindow: 128_000,
      }));
    } catch {
      return this.defaultModels;
    }
  }

  async validateKey(testModel?: string): Promise<{ ok: boolean; error?: string }> {
    const model = testModel ?? this.defaultModels[0]?.id;
    if (!model) {
      // Fallback: check /models endpoint
      try {
        await fetchWithRetry(
          this.id,
          `${this.baseUrl}/models`,
          { method: 'GET', headers: this.headers() },
          { maxRetries: 0 },
        );
        return { ok: true };
      } catch (err) {
        return { ok: false, error: classifyUnknownError(this.id, err).message };
      }
    }

    try {
      await fetchWithRetry(
        this.id,
        `${this.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'Reply with OK' }],
            max_tokens: 5,
            stream: false,
          }),
        },
        { maxRetries: 0 },
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, error: classifyUnknownError(this.id, err).message };
    }
  }
}
