import fs from 'node:fs/promises';
import path from 'node:path';
import { loadGitignoreMatcher, resolveSafePath } from './pathSafety.js';
import type { Tool } from './types.js';

export const listDirTool: Tool = {
  readOnly: true,
  definition: {
    name: 'list_dir',
    description:
      'List files and directories inside a project directory. Respects .gitignore by default.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path from project root (default: ".").',
        },
        depth: {
          type: 'number',
          description: 'Max directory recursion depth (default: 2, max: 5).',
        },
        include_ignored: {
          type: 'boolean',
          description: 'Include files ignored by .gitignore (default: false).',
        },
      },
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const reqPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
    const maxDepth = Math.min(Math.max(Number(args.depth ?? 2), 1), 5);
    const includeIgnored = Boolean(args.include_ignored);

    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, reqPath, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    const stat = await fs.stat(absPath);
    if (!stat.isDirectory()) {
      return { ok: false, output: `Not a directory: ${relPath}` };
    }

    const matcher = includeIgnored ? null : await loadGitignoreMatcher(ctx.projectRoot);
    const lines: string[] = [];

    async function walk(dirAbs: string, dirRel: string, depth: number): Promise<void> {
      if (lines.length >= 400) return;
      const entries = await fs.readdir(dirAbs, { withFileTypes: true });
      entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (const entry of entries) {
        if (lines.length >= 400) {
          lines.push('... (truncated at 400 entries)');
          return;
        }
        const entryRel = dirRel === '.' ? entry.name : `${dirRel}/${entry.name}`;
        if (matcher && matcher.ignores(entry.isDirectory() ? `${entryRel}/` : entryRel)) {
          continue;
        }
        const indent = '  '.repeat(depth);
        if (entry.isDirectory()) {
          lines.push(`${indent}${entry.name}/`);
          if (depth + 1 < maxDepth) {
            await walk(path.join(dirAbs, entry.name), entryRel, depth + 1);
          }
        } else {
          lines.push(`${indent}${entry.name}`);
        }
      }
    }

    await walk(absPath, relPath, 0);
    return {
      ok: true,
      output: lines.length > 0 ? lines.join('\n') : '(empty directory)',
    };
  },
};

export const readFileTool: Tool = {
  readOnly: true,
  definition: {
    name: 'read_file',
    description:
      'Read file contents with optional 1-based start_line and end_line range. Blocks sensitive files unless explicitly permitted.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file relative to project root.',
        },
        start_line: {
          type: 'number',
          description: '1-based start line (inclusive).',
        },
        end_line: {
          type: 'number',
          description: '1-based end line (inclusive).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const filePath = String(args.path ?? '');
    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, filePath, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    const stat = await fs.stat(absPath);
    if (stat.isDirectory()) {
      return { ok: false, output: `"${relPath}" is a directory. Use list_dir instead.` };
    }
    if (stat.size > 2 * 1024 * 1024) {
      return {
        ok: false,
        output: `File "${relPath}" is too large (${stat.size} bytes). Use grep or read a smaller file.`,
      };
    }

    const buf = await fs.readFile(absPath);
    if (buf.includes(0)) {
      return { ok: false, output: `File "${relPath}" appears to be binary.` };
    }

    const text = buf.toString('utf8');
    const allLines = text.split(/\r?\n/);
    const total = allLines.length;

    const start = Math.max(1, Number(args.start_line ?? 1));
    const requestedEnd =
      args.end_line !== undefined ? Number(args.end_line) : Math.min(total, start + 399);
    const end = Math.min(total, Math.max(start, requestedEnd));

    const slice = allLines.slice(start - 1, end);
    const numbered = slice.map((line, i) => `${start + i}: ${line}`).join('\n');
    const truncatedNotice =
      args.end_line === undefined && end < total
        ? `\n\n[Showing lines ${start}-${end} of ${total}. Pass start_line/end_line to read more.]`
        : '';

    return {
      ok: true,
      output: `${relPath} (${total} lines):\n${numbered}${truncatedNotice}`,
    };
  },
};
