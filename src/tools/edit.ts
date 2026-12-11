import fs from 'node:fs/promises';
import path from 'node:path';
import { buildUnifiedDiff } from '../permissions/policy.js';
import { resolveSafePath } from './pathSafety.js';
import type { Tool } from './types.js';

export const writeFileTool: Tool = {
  readOnly: false,
  definition: {
    name: 'write_file',
    description:
      'Create a new file or overwrite an existing file with full content. Requires user approval when permission mode is default.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file relative to project root.',
        },
        content: {
          type: 'string',
          description: 'Complete file content to write.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const reqPath = String(args.path ?? '');
    const content = String(args.content ?? '');

    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, reqPath, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    let existedBefore = false;
    let previousContent: string | null = null;
    try {
      previousContent = await fs.readFile(absPath, 'utf8');
      existedBefore = true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }

    const diff = buildUnifiedDiff(relPath, previousContent ?? '', content);
    const decision = await ctx.permissions.checkAndApprove({
      action: 'write',
      title: existedBefore ? `Overwrite ${relPath}` : `Create ${relPath}`,
      detail: `${existedBefore ? 'Update' : 'Create'} ${relPath} (${content.split(/\r?\n/).length} lines)`,
      filePath: relPath,
      diff,
      suggestedAllowPattern: `edit:${relPath}`,
    });

    if (!decision.approved) {
      return { ok: false, output: decision.reason ?? `Write denied for ${relPath}.` };
    }

    ctx.recordUndoSnapshot({
      id: `undo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      description: `${existedBefore ? 'write_file' : 'create'} ${relPath}`,
      files: [{ filePath: absPath, existedBefore, previousContent }],
    });

    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, content, 'utf8');

    return {
      ok: true,
      output: `${existedBefore ? 'Updated' : 'Created'} ${relPath} (${content.length} bytes).`,
      metadata: { diff, filePath: relPath },
    };
  },
};

export const editFileTool: Tool = {
  readOnly: false,
  definition: {
    name: 'edit_file',
    description:
      'Replace an exact, unique string in an existing file. Fails with a helpful error if old_string is not found or matches multiple locations.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file relative to project root.',
        },
        old_string: {
          type: 'string',
          description: 'Exact text to find (must match uniquely in the file).',
        },
        new_string: {
          type: 'string',
          description: 'Replacement text.',
        },
      },
      required: ['path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const reqPath = String(args.path ?? '');
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');

    if (oldStr.length === 0) {
      return {
        ok: false,
        output: 'old_string must be non-empty. Use write_file to create or overwrite a file.',
      };
    }

    const { absPath, relPath } = await resolveSafePath(ctx.projectRoot, reqPath, {
      allowSensitive: ctx.allowSensitiveFiles,
    });

    let current: string;
    try {
      current = await fs.readFile(absPath, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { ok: false, output: `File not found: ${relPath}. Use write_file to create it.` };
      }
      throw err;
    }

    // Normalize line endings only if exact match fails on CRLF vs LF
    let searchTarget = oldStr;
    let replaceTarget = newStr;
    if (!current.includes(searchTarget) && current.includes('\r\n')) {
      const crlfOld = oldStr.replace(/\r?\n/g, '\r\n');
      if (current.includes(crlfOld)) {
        searchTarget = crlfOld;
        replaceTarget = newStr.replace(/\r?\n/g, '\r\n');
      }
    }

    const occurrences: number[] = [];
    let idx = current.indexOf(searchTarget);
    while (idx !== -1) {
      occurrences.push(idx);
      idx = current.indexOf(searchTarget, idx + Math.max(1, searchTarget.length));
    }

    if (occurrences.length === 0) {
      return {
        ok: false,
        output: `old_string was not found in ${relPath}. Read the file around the target lines and provide exact matching context (including indentation).`,
      };
    }

    if (occurrences.length > 1) {
      const lineNumbers = occurrences.map((pos) => current.slice(0, pos).split(/\r?\n/).length);
      return {
        ok: false,
        output: `old_string matched ${occurrences.length} times in ${relPath} (at lines ${lineNumbers.join(', ')}). Include more surrounding lines so old_string matches uniquely.`,
      };
    }

    const matchPos = occurrences[0]!;
    const updated =
      current.slice(0, matchPos) + replaceTarget + current.slice(matchPos + searchTarget.length);

    if (updated === current) {
      return { ok: true, output: `No changes needed in ${relPath} (content identical).` };
    }

    const diff = buildUnifiedDiff(relPath, current, updated);
    const decision = await ctx.permissions.checkAndApprove({
      action: 'edit',
      title: `Edit ${relPath}`,
      detail: `Apply exact edit to ${relPath}`,
      filePath: relPath,
      diff,
      suggestedAllowPattern: `edit:${relPath}`,
    });

    if (!decision.approved) {
      return { ok: false, output: decision.reason ?? `Edit denied for ${relPath}.` };
    }

    ctx.recordUndoSnapshot({
      id: `undo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      description: `edit_file ${relPath}`,
      files: [{ filePath: absPath, existedBefore: true, previousContent: current }],
    });

    await fs.writeFile(absPath, updated, 'utf8');
    return {
      ok: true,
      output: `Edited ${relPath} successfully.`,
      metadata: { diff, filePath: relPath },
    };
  },
};
