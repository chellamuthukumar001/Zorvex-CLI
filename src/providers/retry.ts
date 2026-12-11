import { ProviderError, type ProviderId } from './types.js';

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
}

export function classifyHttpError(
  provider: ProviderId,
  status: number,
  bodyText: string,
): ProviderError {
  const lower = bodyText.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('invalid_api_key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('authentication_error') ||
    lower.includes('api key not valid') ||
    lower.includes('incorrect api key')
  ) {
    return new ProviderError(
      `Invalid or unauthorized API key for ${provider} (HTTP ${status}). Run "zorvex login" or pass --api-key.`,
      'invalid_key',
      { status, retryable: false },
    );
  }

  if (
    lower.includes('context_length_exceeded') ||
    lower.includes('maximum context length') ||
    lower.includes('prompt is too long') ||
    lower.includes('too many tokens') ||
    lower.includes('exceeds the maximum number of tokens') ||
    lower.includes('input is too long')
  ) {
    return new ProviderError(
      `Context limit exceeded for ${provider}. Use /compact to summarize history or /clear to start fresh.`,
      'context_overflow',
      { status, retryable: false },
    );
  }

  if (
    status === 402 ||
    lower.includes('insufficient_quota') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('credit balance is too low') ||
    lower.includes('insufficient credits') ||
    lower.includes('billing')
  ) {
    return new ProviderError(
      `Quota or credit limit exceeded for ${provider}. Check your provider account billing/limits.`,
      'quota_exceeded',
      { status, retryable: false },
    );
  }

  if (status === 429) {
    return new ProviderError(
      `Rate limited by ${provider} (HTTP 429). Retrying with backoff...`,
      'rate_limit',
      { status, retryable: true },
    );
  }

  if (status >= 500 && status <= 599) {
    return new ProviderError(`${provider} server error (HTTP ${status}).`, 'server_error', {
      status,
      retryable: true,
    });
  }

  const snippet = bodyText.trim().slice(0, 300);
  return new ProviderError(
    `${provider} request failed (HTTP ${status})${snippet ? `: ${snippet}` : ''}`,
    'unknown',
    { status, retryable: false },
  );
}

export function classifyUnknownError(provider: ProviderId, err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;

  if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted'))) {
    return new ProviderError('Request cancelled by user.', 'aborted', {
      retryable: false,
      cause: err,
    });
  }

  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const isNetwork =
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('enotfound') ||
    lower.includes('socket hang up') ||
    lower.includes('network');

  if (isNetwork) {
    return new ProviderError(`Network error reaching ${provider}: ${msg}`, 'network_error', {
      retryable: true,
      cause: err,
    });
  }

  return new ProviderError(`${provider} error: ${msg}`, 'unknown', {
    retryable: false,
    cause: err,
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new ProviderError('Request cancelled by user.', 'aborted', { retryable: false }),
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProviderError('Request cancelled by user.', 'aborted', { retryable: false }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetry<T>(
  provider: ProviderId,
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 600;
  const maxDelayMs = opts.maxDelayMs ?? 12_000;

  let lastError: ProviderError | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted) {
      throw new ProviderError('Request cancelled by user.', 'aborted', { retryable: false });
    }
    try {
      return await fn(attempt);
    } catch (err) {
      const classified = classifyUnknownError(provider, err);
      lastError = classified;
      if (!classified.retryable || attempt === maxRetries) {
        throw classified;
      }
      const jitter = Math.random() * 250;
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt + jitter);
      await sleep(delay, opts.signal);
    }
  }

  throw lastError ?? new ProviderError(`${provider} request failed`, 'unknown');
}

export async function fetchWithRetry(
  provider: ProviderId,
  url: string,
  init: RequestInit,
  opts: RetryOptions = {},
): Promise<Response> {
  return withRetry(
    provider,
    async () => {
      const res = await fetch(url, {
        ...init,
        signal: opts.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw classifyHttpError(provider, res.status, body);
      }
      return res;
    },
    opts,
  );
}
