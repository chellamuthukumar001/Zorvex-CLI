import type { Tool } from './types.js';

function isBlockedPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(lower) ||
    lower === '169.254.169.254'
  ) {
    return true;
  }
  return false;
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const webFetchTool: Tool = {
  readOnly: true,
  definition: {
    name: 'web_fetch',
    description:
      'Fetch public HTTP/HTTPS documentation or web pages and return readable text (truncated to 20KB).',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public http:// or https:// URL to fetch.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const rawUrl = String(args.url ?? '').trim();
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, output: `Invalid URL: ${rawUrl}` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, output: `Unsupported protocol: ${parsed.protocol}` };
    }
    if (isBlockedPrivateHost(parsed.hostname)) {
      return {
        ok: false,
        output: `Refused to fetch private/local host "${parsed.hostname}".`,
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const onAbort = () => controller.abort();
    ctx.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const res = await fetch(parsed.toString(), {
        method: 'GET',
        headers: {
          'User-Agent': 'Zorvex-CLI/0.1 (+https://github.com/zorvex-ai/zorvex)',
          Accept: 'text/plain, text/markdown, text/html, application/json',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        return { ok: false, output: `HTTP ${res.status} fetching ${parsed.toString()}` };
      }

      const contentType = res.headers.get('content-type') ?? '';
      const rawText = await res.text();
      const text = contentType.includes('html') ? htmlToPlainText(rawText) : rawText;
      const maxChars = 20_000;
      const output =
        text.length > maxChars
          ? text.slice(0, maxChars) + '\n\n... (content truncated at 20KB)'
          : text;

      return { ok: true, output };
    } catch (err) {
      return {
        ok: false,
        output: `Failed to fetch ${rawUrl}: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timeout);
      ctx.signal?.removeEventListener('abort', onAbort);
    }
  },
};
