import {
  appendMemoryEntries,
  MEMORY_CATEGORIES,
  readAllMemorySummary,
  readMemoryCategory,
  type MemoryCategory,
} from '../memory/store.js';
import type { Tool } from './types.js';

export const memoryTool: Tool = {
  readOnly: true,
  definition: {
    name: 'memory',
    description:
      'Read or append persistent per-project memory stored in .zorvex/memory/*.md (categories: project, conventions, commands, decisions).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'append'],
          description: 'Read memory or append new deduplicated entries.',
        },
        category: {
          type: 'string',
          enum: ['project', 'conventions', 'commands', 'decisions'],
          description: 'Memory category (optional for read, required for append).',
        },
        entries: {
          type: 'array',
          items: { type: 'string' },
          description: 'Short bullet entries to append (when action="append").',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const action = String(args.action ?? 'read');

    if (action === 'read') {
      const cat = args.category as MemoryCategory | undefined;
      if (cat && MEMORY_CATEGORIES.includes(cat)) {
        const content = await readMemoryCategory(ctx.projectRoot, cat);
        return { ok: true, output: content || `(no entries in ${cat}.md)` };
      }
      const all = await readAllMemorySummary(ctx.projectRoot);
      return { ok: true, output: all || '(no project memory saved yet)' };
    }

    if (action === 'append') {
      if (ctx.permissions.getMode() === 'plan') {
        return { ok: false, output: 'Cannot write memory in plan (read-only) mode.' };
      }
      const cat = args.category as MemoryCategory | undefined;
      if (!cat || !MEMORY_CATEGORIES.includes(cat)) {
        return {
          ok: false,
          output: `Invalid category. Choose one of: ${MEMORY_CATEGORIES.join(', ')}`,
        };
      }
      const entries = Array.isArray(args.entries)
        ? args.entries.filter((x): x is string => typeof x === 'string')
        : [];
      if (entries.length === 0) {
        return { ok: false, output: 'Provide non-empty entries array to append.' };
      }
      const res = await appendMemoryEntries(ctx.projectRoot, cat, entries);
      return {
        ok: true,
        output: `Memory updated (${cat}.md): added ${res.added.length}, skipped ${res.skippedDuplicates} duplicate(s).`,
      };
    }

    return { ok: false, output: `Unknown memory action: ${action}` };
  },
};
