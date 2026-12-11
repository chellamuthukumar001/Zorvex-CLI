import { defaultModelsForProvider } from './pricing.js';
import { classifyUnknownError, fetchWithRetry } from './retry.js';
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

function sanitizeGeminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties' || k === '$schema' || k === 'default') continue;
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

function toGeminiParts(content: string | ContentPart[]): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return [{ text: content }];
  }
  return content.map((p) => {
    if (p.type === 'text') return { text: p.text };
    return {
      inlineData: {
        mimeType: p.mediaType,
        data: p.dataBase64,
      },
    };
  });
}

function toGeminiContents(
  messages: Message[],
  systemPrompt?: string,
): { systemInstruction?: Record<string, unknown>; contents: Array<Record<string, unknown>> } {
  const sysParts: string[] = [];
  if (systemPrompt && systemPrompt.trim()) {
    sysParts.push(systemPrompt.trim());
  }

  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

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
      const parts = toGeminiParts(msg.content);
      const last = contents[contents.length - 1];
      if (last && last.role === 'user') {
        last.parts.push(...parts);
      } else {
        contents.push({ role: 'user', parts });
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('');
      if (text.length > 0) {
        parts.push({ text });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments ?? {},
            },
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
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
      const part = {
        functionResponse: {
          name: msg.toolName ?? 'tool',
          response: { result: text },
        },
      };
      const last = contents[contents.length - 1];
      if (last && last.role === 'user') {
        last.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }
  }

  return {
    systemInstruction:
      sysParts.length > 0 ? { parts: [{ text: sysParts.join('\n\n') }] } : undefined,
    contents,
  };
}

export class GeminiProvider implements Provider {
  readonly id = 'gemini' as const;
  readonly label = 'Google Gemini';
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(apiKey: string, baseUrl = 'https://generativelanguage.googleapis.com/v1beta') {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async *chat(
    messages: Message[],
    tools: ToolDefinition[],
    opts: ChatOptions,
  ): AsyncIterable<StreamEvent> {
    const converted = toGeminiContents(messages, opts.systemPrompt);
    const body: Record<string, unknown> = {
      contents: converted.contents,
    };
    if (converted.systemInstruction) {
      body.systemInstruction = converted.systemInstruction;
    }
    if (tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: sanitizeGeminiSchema(t.parameters),
          })),
        },
      ];
    }
    if (opts.temperature !== undefined || opts.maxTokens !== undefined) {
      body.generationConfig = {
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        ...(opts.maxTokens !== undefined ? { maxOutputTokens: opts.maxTokens } : {}),
      };
    }

    const modelPath = opts.model.startsWith('models/') ? opts.model : `models/${opts.model}`;
    const url = `${this.baseUrl}/${modelPath}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.apiKey)}`;

    let response: Response;
    try {
      response = await fetchWithRetry(
        'gemini',
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { signal: opts.signal },
      );
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError('gemini', err) };
      return;
    }

    if (!response.body) {
      yield {
        type: 'error',
        error: classifyUnknownError('gemini', new Error('Empty response stream')),
      };
      return;
    }

    let toolCounter = 0;
    let finishReason: string | undefined;

    try {
      for await (const ev of parseSseStream(response.body, opts.signal)) {
        if (!ev.data || ev.data === '[DONE]') continue;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          continue;
        }

        const usageMeta = chunk.usageMetadata as
          { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
        if (usageMeta) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: usageMeta.promptTokenCount ?? 0,
              outputTokens: usageMeta.candidatesTokenCount ?? 0,
            },
          };
        }

        const candidates = chunk.candidates as Array<Record<string, unknown>> | undefined;
        const cand = candidates?.[0];
        if (!cand) continue;

        if (typeof cand.finishReason === 'string') {
          finishReason = cand.finishReason;
        }

        const content = cand.content as { parts?: Array<Record<string, unknown>> } | undefined;
        if (!content?.parts) continue;

        for (const part of content.parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            if (part.thought === true) {
              yield { type: 'thinking_delta', text: part.text };
            } else {
              yield { type: 'text_delta', text: part.text };
            }
          }
          const fnCall = part.functionCall as
            { name?: string; args?: Record<string, unknown> } | undefined;
          if (fnCall?.name) {
            toolCounter += 1;
            yield {
              type: 'tool_call',
              toolCall: {
                id: `gemini_call_${toolCounter}_${Date.now()}`,
                name: fnCall.name,
                arguments: fnCall.args ?? {},
              },
            };
          }
        }
      }

      yield { type: 'done', finishReason };
    } catch (err) {
      yield { type: 'error', error: classifyUnknownError('gemini', err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const res = await fetchWithRetry(
        'gemini',
        `${this.baseUrl}/models?key=${encodeURIComponent(this.apiKey)}`,
        { method: 'GET' },
        { maxRetries: 1 },
      );
      const json = (await res.json()) as {
        models?: Array<{
          name: string;
          displayName?: string;
          inputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }>;
      };
      if (!json.models) return defaultModelsForProvider('gemini');

      const filtered = json.models
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({
          id: m.name.replace(/^models\//, ''),
          name: m.displayName || m.name.replace(/^models\//, ''),
          provider: 'gemini' as const,
          contextWindow: m.inputTokenLimit ?? 1_000_000,
          supportsVision: true,
        }));

      return filtered.length > 0 ? filtered : defaultModelsForProvider('gemini');
    } catch {
      return defaultModelsForProvider('gemini');
    }
  }

  async validateKey(testModel?: string): Promise<{ ok: boolean; error?: string }> {
    const model = testModel ?? defaultModelsForProvider('gemini')[1]?.id ?? 'gemini-2.5-flash';
    const modelPath = model.startsWith('models/') ? model : `models/${model}`;
    try {
      await fetchWithRetry(
        'gemini',
        `${this.baseUrl}/${modelPath}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 5 },
          }),
        },
        { maxRetries: 0 },
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, error: classifyUnknownError('gemini', err).message };
    }
  }
}
