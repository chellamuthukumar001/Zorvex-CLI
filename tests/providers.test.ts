import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../src/providers/anthropic.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { OpenRouterProvider } from '../src/providers/openrouter.js';
import type { StreamEvent } from '../src/providers/types.js';

function sseResponse(events: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

describe('provider adapters (mocked HTTP)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('streams OpenRouter text, reasoning, tool calls, usage, and fetches live models', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Inspecting file..."}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Let me read "}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"path\\":\\"src/"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"app.ts\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );

    const provider = new OpenRouterProvider('sk-or-test');
    const events = await collect(
      provider.chat([{ role: 'user', content: 'read app.ts' }], [], {
        model: 'qwen/qwen3-coder',
      }),
    );

    expect(events.some((e) => e.type === 'thinking_delta' && e.text.includes('Inspecting'))).toBe(
      true,
    );
    expect(events.some((e) => e.type === 'text_delta' && e.text === 'Let me read ')).toBe(true);
    const tc = events.find((e) => e.type === 'tool_call');
    expect(tc?.type === 'tool_call' && tc.toolCall.name).toBe('read_file');
    expect(tc?.type === 'tool_call' && tc.toolCall.arguments).toEqual({ path: 'src/app.ts' });
    const usage = events.find((e) => e.type === 'usage');
    expect(usage?.type === 'usage' && usage.usage).toEqual({ inputTokens: 120, outputTokens: 45 });

    // Live /models fetch
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'qwen/qwen3-coder',
              name: 'Qwen3 Coder',
              context_length: 262144,
              pricing: { prompt: '0.0000002', completion: '0.0000008' },
              architecture: { input_modalities: ['text'] },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const models = await provider.listModels();
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe('qwen/qwen3-coder');
    expect(models[0]?.contextWindow).toBe(262144);
  });

  it('streams Anthropic text and tool_use blocks', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking status."}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"git_status"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":22}}\n\n',
      ]),
    );

    const provider = new AnthropicProvider('sk-ant-test');
    const events = await collect(
      provider.chat([{ role: 'user', content: 'status' }], [], {
        model: 'claude-sonnet-4-20250514',
      }),
    );

    expect(events.some((e) => e.type === 'text_delta' && e.text === 'Checking status.')).toBe(true);
    const tc = events.find((e) => e.type === 'tool_call');
    expect(tc?.type === 'tool_call' && tc.toolCall.name).toBe('git_status');
    const usage = events.find((e) => e.type === 'usage');
    expect(usage?.type === 'usage' && usage.usage).toEqual({ inputTokens: 50, outputTokens: 22 });
  });

  it('streams Gemini functionCall and usageMetadata', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Listing files"},{"functionCall":{"name":"list_dir","args":{"path":"."}}}]}}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12}}\n\n',
      ]),
    );

    const provider = new GeminiProvider('AIza-test');
    const events = await collect(
      provider.chat([{ role: 'user', content: 'ls' }], [], {
        model: 'gemini-2.5-flash',
      }),
    );

    expect(events.some((e) => e.type === 'text_delta' && e.text === 'Listing files')).toBe(true);
    const tc = events.find((e) => e.type === 'tool_call');
    expect(tc?.type === 'tool_call' && tc.toolCall.name).toBe('list_dir');
    expect(tc?.type === 'tool_call' && tc.toolCall.arguments).toEqual({ path: '.' });
  });

  it('maps 401 invalid key and retries on 429', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // 401 returns friendly invalid_key immediately without retry
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), {
        status: 401,
      }),
    );
    const openai = new OpenAIProvider('bad-key');
    const errEvents = await collect(
      openai.chat([{ role: 'user', content: 'hi' }], [], { model: 'gpt-4.1' }),
    );
    const errEv = errEvents.find((e) => e.type === 'error');
    expect(errEv?.type === 'error' && errEv.error.code).toBe('invalid_key');

    // 429 then 200 succeeds via retry
    fetchMock
      .mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"choices":[{"delta":{"content":"Recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ]),
      );
    const retryEvents = await collect(
      openai.chat([{ role: 'user', content: 'hi' }], [], { model: 'gpt-4.1' }),
    );
    expect(retryEvents.some((e) => e.type === 'text_delta' && e.text === 'Recovered')).toBe(true);
  });
});
