export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'custom';

export type ContentPart =
  { type: 'text'; text: string } | { type: 'image'; mediaType: string; dataBase64: string };

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[];
  toolCalls?: ToolCallRequest[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export type ProviderErrorCode =
  | 'invalid_key'
  | 'quota_exceeded'
  | 'context_overflow'
  | 'rate_limit'
  | 'server_error'
  | 'network_error'
  | 'aborted'
  | 'unknown';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    code: ProviderErrorCode,
    opts?: { status?: number; retryable?: boolean; cause?: unknown },
  ) {
    super(message, { cause: opts?.cause });
    this.name = 'ProviderError';
    this.code = code;
    this.status = opts?.status;
    this.retryable = opts?.retryable ?? false;
  }
}

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_call'; toolCall: ToolCallRequest }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; error: ProviderError };

export interface ModelInfo {
  id: string;
  name: string;
  provider: ProviderId;
  contextWindow: number;
  supportsVision?: boolean;
  inputCostPer1M?: number;
  outputCostPer1M?: number;
  description?: string;
}

export interface ChatOptions {
  model: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  systemPrompt?: string;
}

export interface Provider {
  readonly id: ProviderId;
  readonly label: string;
  chat(messages: Message[], tools: ToolDefinition[], opts: ChatOptions): AsyncIterable<StreamEvent>;
  listModels?(): Promise<ModelInfo[]>;
  validateKey?(): Promise<{ ok: boolean; error?: string }>;
}
