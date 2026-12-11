import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { isSensitiveRelativePath, loadGitignoreMatcher, resolveSafePath } from './pathSafety.js';
import type { Tool } from './types.js';

export const globTool: Tool = {
  readOnly: true,
  definition: {
    name: 'glob',
    description:
      'Find files matching a glob pattern inside the project root, respecting .gitignore and hiding sensitive files.',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'Glob pattern (e.g., "src/**/*.ts", "**/*.md").',
        },
        path: {
          type: 'string',
          description: 'Subdirectory to search within (default: ".").',
        },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const pattern = String(args.pattern ?? '**/*');
    const subDir = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, subDir, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    const matcher = await loadGitignoreMatcher(ctx.projectRoot);
    const entries = await fg(pattern, {
      cwd: absPath,
      dot: false,
      onlyFiles: true,
      ignore: ['**/node_modules/**', '**/.git/**'],
      followSymbolicLinks: false,
    });

    const filtered: string[] = [];
    for (const entry of entries) {
      const fullRel = relPath === '.' ? entry : `${relPath}/${entry}`;
      const norm = fullRel.replace(/\\/g, '/');
      if (matcher.ignores(norm)) continue;
      if (!ctx.allowSensitiveFiles && isSensitiveRelativePath(norm)) continue;
      filtered.push(norm);
      if (filtered.length >= 250) break;
    }

    filtered.sort();
    const suffix =
      entries.length > filtered.length && filtered.length >= 250
        ? '\n... (truncated at 250 matches)'
        : '';
    return {
      ok: true,
      output: filtered.length > 0 ? filtered.join('\n') + suffix : '(no matching files)',
    };
  },
};

async function runRipgrep(
  cwd: string,
  pattern: string,
  isRegex: boolean,
  globFilter?: string,
  signal?: AbortSignal,
): Promise<{ available: boolean; lines: string[]; error?: string }> {
  return new Promise((resolve) => {
    const rgArgs = ['--line-number', '--no-heading', '--color', 'never', '--max-count', '50'];
    if (!isRegex) rgArgs.push('--fixed-strings');
    if (globFilter) rgArgs.push('--glob', globFilter);
    rgArgs.push('--', pattern, '.');

    const child = spawn('rg', rgArgs, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let killed = false;

    const onAbort = () => {
      killed = true;
      child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 120_000) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', onAbort);
      if (err.code === 'ENOENT') {
        resolve({ available: false, lines: [] });
      } else {
        resolve({ available: true, lines: [], error: err.message });
      }
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (killed) {
        resolve({ available: true, lines: [], error: 'Search aborted' });
        return;
      }
      if (code === 0 || code === 1) {
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trimEnd())
          .filter(Boolean);
        resolve({ available: true, lines });
      } else {
        resolve({ available: true, lines: [], error: stderr.trim() || `rg exited ${code}` });
      }
    });
  });
}

export const grepTool: Tool = {
  readOnly: true,
  definition: {
    name: 'grep',
    description:
      'Search file contents for text or regex pattern (uses ripgrep if available, falls back to built-in search). Respects .gitignore.',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'Search query (literal text or regex).',
        },
        path: {
          type: 'string',
          description: 'Subdirectory or file to search (default: ".").',
        },
        glob: {
          type: 'string',
          description: 'Optional file glob filter (e.g., "*.ts").',
        },
        regex: {
          type: 'boolean',
          description: 'Treat pattern as regular expression (default: false).',
        },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const query = String(args.pattern ?? '');
    if (!query) return { ok: false, output: 'pattern must be non-empty.' };

    const subPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
    const globFilter =
      typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : undefined;
    const isRegex = Boolean(args.regex);

    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, subPath, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    const stat = await fs.stat(absPath);
    if (stat.isDirectory()) {
      const rgRes = await runRipgrep(absPath, query, isRegex, globFilter, ctx.signal);
      if (rgRes.available && !rgRes.error) {
        const safeLines = rgRes.lines
          .filter((line) => {
            const colonIdx = line.indexOf(':');
            const filePart = colonIdx > 0 ? line.slice(0, colonIdx).replace(/^\.\//, '') : '';
            const fullRel = relPath === '.' ? filePart : `${relPath}/${filePart}`;
            return ctx.allowSensitiveFiles || !isSensitiveRelativePath(fullRel);
          })
          .slice(0, 150);

        return {
          ok: true,
          output: safeLines.length > 0 ? safeLines.join('\n') : '(no matches)',
        };
      }
    }

    // Fallback pure-JS search
    const matcher = await loadGitignoreMatcher(ctx.projectRoot);
    let files: string[];
    if (stat.isFile()) {
      files = [relPath];
    } else {
      const rawFiles = await fg(globFilter ? `**/${globFilter}` : '**/*', {
        cwd: absPath,
        onlyFiles: true,
        ignore: ['**/node_modules/**', '**/.git/**'],
        followSymbolicLinks: false,
      });
      files = rawFiles
        .map((f) => (relPath === '.' ? f : `${relPath}/${f}`).replace(/\\/g, '/'))
        .filter(
          (f) => !matcher.ignores(f) && (ctx.allowSensitiveFiles || !isSensitiveRelativePath(f)),
        );
    }

    let re: RegExp | null = null;
    if (isRegex) {
      try {
        re = new RegExp(query);
      } catch (err) {
        return { ok: false, output: `Invalid regex: ${(err as Error).message}` };
      }
    }

    const matches: string[] = [];
    for (const fileRel of files) {
      if (matches.length >= 150) break;
      const full = path.resolve(ctx.projectRoot, fileRel);
      try {
        const buf = await fs.readFile(full);
        if (buf.length > 512 * 1024 || buf.includes(0)) continue;
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          const hit = re ? re.test(line) : line.includes(query);
          if (hit) {
            matches.push(`${fileRel}:${i + 1}:${line.slice(0, 240)}`);
            if (matches.length >= 150) break;
          }
        }
      } catch {
        // skip unreadable
      }
    }

    return {
      ok: true,
      output: matches.length > 0 ? matches.join('\n') : '(no matches)',
    };
  },
};
