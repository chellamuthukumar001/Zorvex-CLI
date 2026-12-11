import http from 'node:http';
import readline from 'node:readline';
import chalk from 'chalk';
import type { AgentMode, PermissionMode } from '../config/settings.js';
import type { Message, Provider } from '../providers/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import { PermissionManager } from '../permissions/policy.js';
import { runAgentTurn } from '../agent/loop.js';

export interface ServeOptions {
  host: string;
  port: number;
  projectRoot: string;
  provider: Provider;
  model: string;
  permissionMode: PermissionMode;
  tools: ToolRegistry;
  authToken?: string;
}

export function startZorvexServer(opts: ServeOptions): Promise<http.Server> {
  const sessions = new Map<string, Message[]>();

  const server = http.createServer(async (req, res) => {
    if (opts.authToken) {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${opts.authToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
    }

    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          name: 'zorvex',
          model: opts.model,
          projectRoot: opts.projectRoot,
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/chat') {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      req.on('end', async () => {
        let parsed: { prompt?: string; sessionId?: string; agentMode?: AgentMode };
        try {
          parsed = JSON.parse(body) as {
            prompt?: string;
            sessionId?: string;
            agentMode?: AgentMode;
          };
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }

        const prompt = parsed.prompt?.trim();
        if (!prompt) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing prompt' }));
          return;
        }

        const sessionId = parsed.sessionId || 'default';
        const history = sessions.get(sessionId) ?? [];
        history.push({ role: 'user', content: prompt });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        const sendEvent = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        const controller = new AbortController();
        req.on('close', () => controller.abort());

        const permissions = new PermissionManager({ mode: opts.permissionMode });
        const result = await runAgentTurn({
          projectRoot: opts.projectRoot,
          provider: opts.provider,
          model: opts.model,
          agentMode: parsed.agentMode ?? 'build',
          permissionMode: opts.permissionMode,
          permissions,
          tools: opts.tools,
          messages: history,
          todos: [],
          signal: controller.signal,
          callbacks: {
            onTextDelta: (text) => sendEvent('text', { text }),
            onToolStart: (tc) => sendEvent('tool_start', { name: tc.name, args: tc.arguments }),
            onToolEnd: (tc, r) => sendEvent('tool_end', { name: tc.name, ok: r.ok }),
          },
        });

        sessions.set(sessionId, result.messages);
        sendEvent('done', {
          usage: result.usage,
          costUsd: result.costUsd,
          error: result.error,
        });
        res.end();
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  return new Promise((resolve) => {
    server.listen(opts.port, opts.host, () => {
      resolve(server);
    });
  });
}

export async function runAttachClient(url: string, authToken?: string): Promise<void> {
  const baseUrl = url.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  const healthRes = await fetch(`${baseUrl}/health`, { headers });
  if (!healthRes.ok) {
    throw new Error(`Failed to connect to Zorvex server at ${baseUrl} (HTTP ${healthRes.status})`);
  }
  const info = (await healthRes.json()) as { model?: string; projectRoot?: string };
  console.log(
    chalk.cyan(`Connected to Zorvex remote server (${baseUrl})`) +
      chalk.gray(` | model: ${info.model ?? 'unknown'} | root: ${info.projectRoot ?? 'unknown'}`),
  );
  console.log(chalk.gray('Type a prompt and press Enter. Type "exit" to disconnect.\n'));

  const sessionId = `attach_${Date.now()}`;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.cyan('zorvex> '),
  });

  rl.prompt();
  for await (const line of rl) {
    const prompt = line.trim();
    if (!prompt) {
      rl.prompt();
      continue;
    }
    if (prompt === 'exit' || prompt === '/exit') {
      break;
    }

    const res = await fetch(`${baseUrl}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ prompt, sessionId }),
    });

    if (!res.ok || !res.body) {
      console.error(chalk.red(`Server error: HTTP ${res.status}`));
      rl.prompt();
      continue;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() ?? '';
      for (const block of blocks) {
        const eventLine = block.split('\n').find((l) => l.startsWith('event:'));
        const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
        if (!dataLine) continue;
        const event = eventLine?.slice(6).trim();
        const payload = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
        if (event === 'text' && typeof payload.text === 'string') {
          process.stdout.write(payload.text);
        } else if (event === 'tool_start') {
          process.stdout.write(chalk.yellow(`\n[tool: ${String(payload.name)}]\n`));
        } else if (event === 'done' && payload.error) {
          process.stdout.write(chalk.red(`\nError: ${String(payload.error)}\n`));
        }
      }
    }
    process.stdout.write('\n\n');
    rl.prompt();
  }
  rl.close();
}
