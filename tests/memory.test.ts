import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compactConversation } from '../src/agent/compact.js';
import { distillSessionMemory } from '../src/memory/distill.js';
import { appendMemoryEntries, readAllMemorySummary } from '../src/memory/store.js';
import type { Message } from '../src/providers/types.js';

describe('memory store, distillation, and compaction', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-mem-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('stores and deduplicates markdown entries in .zorvex/memory/', async () => {
    const first = await appendMemoryEntries(tmpRoot, 'conventions', [
      'Use strict TypeScript with ESM .js imports.',
      'Prefer vitest for unit tests.',
    ]);
    expect(first.added).toHaveLength(2);

    const second = await appendMemoryEntries(tmpRoot, 'conventions', [
      '  use strict typescript with esm .js imports. ',
      'Run npm run lint before committing.',
    ]);
    expect(second.added).toHaveLength(1);
    expect(second.skippedDuplicates).toBe(1);

    const summary = await readAllMemorySummary(tmpRoot);
    expect(summary).toContain('Coding Conventions');
    expect(summary).toContain('Run npm run lint before committing.');
  });

  it('distills verified test/build commands deterministically from session history', async () => {
    const messages: Message[] = [
      { role: 'user', content: 'run tests' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'run_command', arguments: { command: 'npm test' } }],
      },
      {
        role: 'tool',
        toolCallId: 'c1',
        toolName: 'run_command',
        content: 'Exit code: 0\nAll passed',
      },
    ];

    const added = await distillSessionMemory(tmpRoot, messages);
    expect(added).toBe(1);
    const summary = await readAllMemorySummary(tmpRoot);
    expect(summary).toContain('npm test');
  });

  it('compacts older messages while preserving recent tool pairs', async () => {
    const messages: Message[] = [
      { role: 'user', content: 'Goal 1' },
      { role: 'assistant', content: 'Answer 1' },
      { role: 'user', content: 'Goal 2' },
      { role: 'assistant', content: 'Answer 2' },
      { role: 'user', content: 'Goal 3' },
      { role: 'assistant', content: 'Answer 3' },
      { role: 'user', content: 'Goal 4' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } }],
      },
      { role: 'tool', toolCallId: 'c1', toolName: 'read_file', content: '1: const a = 1;' },
      { role: 'assistant', content: 'Done reading a.ts' },
    ];

    const res = await compactConversation(messages, {
      projectRoot: tmpRoot,
      keepRecent: 3,
    });
    expect(res.messages.length).toBeLessThan(messages.length);
    expect(String(res.messages[0]?.content)).toContain('<conversation_summary>');
    expect(res.messages.some((m) => m.role === 'tool')).toBe(true);
  });
});
