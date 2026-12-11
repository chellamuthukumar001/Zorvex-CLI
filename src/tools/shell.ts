import { spawn } from 'node:child_process';
import { resolveSafePath } from './pathSafety.js';
import type { Tool } from './types.js';

const MAX_OUTPUT_CHARS = 24_000;

export const runCommandTool: Tool = {
  readOnly: false,
  definition: {
    name: 'run_command',
    description:
      'Execute a shell command inside the project root with timeout and streaming output. Requires user approval unless pre-allowed.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Shell command to execute.',
        },
        cwd: {
          type: 'string',
          description: 'Optional working directory relative to project root (default: ".").',
        },
        timeout_ms: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 60000, max: 300000).',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const command = String(args.command ?? '').trim();
    if (!command) {
      return { ok: false, output: 'command must be non-empty.' };
    }

    const reqCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : '.';
    const { absPath: cwdPath, relPath: cwdRel } = await resolveSafePath(ctx.projectRoot, reqCwd);
    const timeoutMs = Math.min(Math.max(Number(args.timeout_ms ?? 60_000), 1000), 300_000);

    const firstToken = command.split(/\s+/)[0] ?? command;
    const decision = await ctx.permissions.checkAndApprove({
      action: 'command',
      title: `Run command: ${command}`,
      detail: `Working directory: ${cwdRel}`,
      command,
      suggestedAllowPattern: `${firstToken}*`,
    });

    if (!decision.approved) {
      return { ok: false, output: decision.reason ?? `Command denied: ${command}` };
    }

    return new Promise((resolve) => {
      const isWin = process.platform === 'win32';
      const shell = isWin ? 'powershell.exe' : '/bin/sh';
      const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];

      const child = spawn(shell, shellArgs, {
        cwd: cwdPath,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let output = '';
      let truncated = false;
      let timedOut = false;
      let aborted = false;

      const appendChunk = (chunk: string) => {
        ctx.onOutputChunk?.(chunk);
        if (output.length < MAX_OUTPUT_CHARS) {
          const remaining = MAX_OUTPUT_CHARS - output.length;
          output += chunk.slice(0, remaining);
          if (chunk.length > remaining) truncated = true;
        } else {
          truncated = true;
        }
      };

      child.stdout.on('data', (d: Buffer) => appendChunk(d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => appendChunk(d.toString('utf8')));

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      }, timeoutMs);

      const onAbort = () => {
        aborted = true;
        child.kill('SIGTERM');
      };
      ctx.signal?.addEventListener('abort', onAbort, { once: true });

      child.on('error', (err) => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
        resolve({ ok: false, output: `Failed to start command: ${err.message}` });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
        const notes: string[] = [];
        if (timedOut) notes.push(`Command timed out after ${timeoutMs}ms.`);
        if (aborted) notes.push('Command cancelled by user.');
        if (truncated) notes.push(`[Output truncated at ${MAX_OUTPUT_CHARS} chars]`);

        const body = output.trimEnd();
        const combined = [body, ...notes].filter(Boolean).join('\n');
        const ok = !timedOut && !aborted && code === 0;
        resolve({
          ok,
          output: `Exit code: ${code ?? 'null'}\n${combined || '(no output)'}`,
        });
      });
    });
  },
};
