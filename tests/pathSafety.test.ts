import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathSafetyError, resolveSafePath } from '../src/tools/pathSafety.js';

describe('pathSafety', () => {
  let tmpRoot: string;
  let outsideDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-root-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-outside-'));
    await fs.writeFile(path.join(tmpRoot, 'index.ts'), 'export const x = 1;\n', 'utf8');
    await fs.writeFile(path.join(tmpRoot, '.env'), 'SECRET=123\n', 'utf8');
    await fs.writeFile(path.join(tmpRoot, '.env.example'), 'SECRET=\n', 'utf8');
    await fs.writeFile(path.join(tmpRoot, '.gitignore'), 'ignored-dir/\n*.secret.txt\n', 'utf8');
    await fs.mkdir(path.join(tmpRoot, 'ignored-dir'), { recursive: true });
    await fs.writeFile(path.join(tmpRoot, 'ignored-dir', 'a.txt'), 'ignored\n', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'outside\n', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it('resolves valid relative and nested paths inside project root', async () => {
    const res = await resolveSafePath(tmpRoot, 'index.ts');
    expect(res.relPath).toBe('index.ts');

    const nested = await resolveSafePath(tmpRoot, 'src/new/file.ts');
    expect(nested.relPath).toBe('src/new/file.ts');
  });

  it('blocks directory traversal and home directory escapes', async () => {
    await expect(resolveSafePath(tmpRoot, '../outside.txt')).rejects.toThrow(PathSafetyError);
    await expect(resolveSafePath(tmpRoot, '~/.ssh/id_rsa')).rejects.toThrow(PathSafetyError);
    await expect(resolveSafePath(tmpRoot, outsideDir)).rejects.toThrow(PathSafetyError);
  });

  it('blocks sensitive files by default while allowing .env.example', async () => {
    await expect(resolveSafePath(tmpRoot, '.env')).rejects.toThrow(PathSafetyError);
    await expect(resolveSafePath(tmpRoot, 'certs/server.pem')).rejects.toThrow(PathSafetyError);

    const example = await resolveSafePath(tmpRoot, '.env.example');
    expect(example.relPath).toBe('.env.example');

    const explicit = await resolveSafePath(tmpRoot, '.env', { allowSensitive: true });
    expect(explicit.relPath).toBe('.env');
  });

  it('respects .gitignore when respectGitignore=true', async () => {
    await expect(
      resolveSafePath(tmpRoot, 'ignored-dir/a.txt', { respectGitignore: true }),
    ).rejects.toThrow(PathSafetyError);
  });

  it('blocks symlink escapes outside the project root when symlinks are supported', async () => {
    const linkPath = path.join(tmpRoot, 'escape-link');
    try {
      await fs.symlink(outsideDir, linkPath, 'junction');
    } catch {
      // Skip on Windows environments without symlink/junction privilege
      return;
    }

    await expect(resolveSafePath(tmpRoot, 'escape-link/secret.txt')).rejects.toThrow(
      PathSafetyError,
    );
    await expect(resolveSafePath(tmpRoot, 'escape-link/new-file.txt')).rejects.toThrow(
      PathSafetyError,
    );
  });
});
