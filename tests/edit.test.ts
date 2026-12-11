import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../src/permissions/policy.js';
import { editFileTool, writeFileTool } from '../src/tools/edit.js';
import type { ToolExecutionContext, UndoSnapshot } from '../src/tools/types.js';

describe('edit_file and write_file', () => {
  let tmpRoot: string;
  let snapshots: UndoSnapshot[];
  let ctx: ToolExecutionContext;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-edit-'));
    snapshots = [];
    ctx = {
      projectRoot: tmpRoot,
      permissions: new PermissionManager({ mode: 'acceptEdits' }),
      todos: [],
      recordUndoSnapshot: (s) => snapshots.push(s),
    };
    await fs.writeFile(
      path.join(tmpRoot, 'sample.ts'),
      'const alpha = 1;\nconst beta = 2;\nconst alpha = 1;\n',
      'utf8',
    );
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('fails cleanly when old_string does not match', async () => {
    const res = await editFileTool.execute(
      { path: 'sample.ts', old_string: 'const gamma = 3;', new_string: 'const gamma = 4;' },
      ctx,
    );
    expect(res.ok).toBe(false);
    expect(res.output).toContain('was not found');
  });

  it('fails with line numbers when old_string matches multiple times', async () => {
    const res = await editFileTool.execute(
      { path: 'sample.ts', old_string: 'const alpha = 1;', new_string: 'const alpha = 9;' },
      ctx,
    );
    expect(res.ok).toBe(false);
    expect(res.output).toContain('matched 2 times');
    expect(res.output).toContain('1, 3');
  });

  it('replaces unique old_string and records undo snapshot', async () => {
    const res = await editFileTool.execute(
      { path: 'sample.ts', old_string: 'const beta = 2;', new_string: 'const beta = 42;' },
      ctx,
    );
    expect(res.ok).toBe(true);
    const updated = await fs.readFile(path.join(tmpRoot, 'sample.ts'), 'utf8');
    expect(updated).toContain('const beta = 42;');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.files[0]?.previousContent).toContain('const beta = 2;');
  });

  it('creates new files with write_file and records existedBefore=false', async () => {
    const res = await writeFileTool.execute(
      { path: 'nested/hello.txt', content: 'hello zorvex\n' },
      ctx,
    );
    expect(res.ok).toBe(true);
    const content = await fs.readFile(path.join(tmpRoot, 'nested/hello.txt'), 'utf8');
    expect(content).toBe('hello zorvex\n');
    expect(snapshots[0]?.files[0]?.existedBefore).toBe(false);
  });
});
