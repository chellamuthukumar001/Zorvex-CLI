import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathSafetyError';
  }
}

const SENSITIVE_BASENAMES = new Set([
  '.env',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  '.npmrc',
  '.pypirc',
  '.netrc',
  'credentials.json',
]);

const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.kdbx']);

const SAFE_ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template', '.env.schema']);

export function isSensitiveRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase();
  const base = path.posix.basename(normalized);

  if (SAFE_ENV_EXAMPLES.has(base)) {
    return false;
  }
  if (base === '.env' || base.startsWith('.env.')) {
    return true;
  }
  if (SENSITIVE_BASENAMES.has(base)) {
    return true;
  }
  const ext = path.posix.extname(base);
  if (SENSITIVE_EXTENSIONS.has(ext)) {
    return true;
  }
  if (normalized.includes('/.ssh/') || normalized.startsWith('.ssh/')) {
    return true;
  }
  if (normalized === '.zorvex/settings.local.json') {
    return false;
  }
  return false;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function resolveNearestExistingRealpath(targetPath: string): Promise<string> {
  let current = targetPath;
  const tailSegments: string[] = [];

  while (true) {
    try {
      const real = await fs.realpath(current);
      return tailSegments.length > 0 ? path.join(real, ...tailSegments.reverse()) : real;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return targetPath;
      }
      tailSegments.push(path.basename(current));
      current = parent;
    }
  }
}

export interface SafePathOptions {
  allowSensitive?: boolean;
  respectGitignore?: boolean;
  gitignoreMatcher?: Ignore;
}

export async function loadGitignoreMatcher(projectRoot: string): Promise<Ignore> {
  const ig = ignore();
  ig.add(['.git/', 'node_modules/']);
  try {
    const content = await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf8');
    ig.add(content);
  } catch {
    // No .gitignore
  }
  return ig;
}

export function loadGitignoreMatcherSync(projectRoot: string): Ignore {
  const ig = ignore();
  ig.add(['.git/', 'node_modules/']);
  try {
    const content = fsSync.readFileSync(path.join(projectRoot, '.gitignore'), 'utf8');
    ig.add(content);
  } catch {
    // No .gitignore
  }
  return ig;
}

export async function resolveSafePath(
  projectRoot: string,
  userPath: string,
  opts: SafePathOptions = {},
): Promise<{ absPath: string; relPath: string }> {
  if (!userPath || typeof userPath !== 'string') {
    throw new PathSafetyError('Path must be a non-empty string.');
  }
  if (userPath.includes('\0')) {
    throw new PathSafetyError('Path contains invalid null byte.');
  }

  const trimmed = userPath.trim();
  if (trimmed.startsWith('~')) {
    throw new PathSafetyError(
      `Access denied: "${userPath}" targets home directory outside project root.`,
    );
  }

  const realRoot = await fs.realpath(path.resolve(projectRoot));
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(realRoot, trimmed);

  if (!isInsideRoot(realRoot, candidate)) {
    throw new PathSafetyError(
      `Path traversal blocked: "${userPath}" resolves outside project root "${realRoot}".`,
    );
  }

  const realCandidate = await resolveNearestExistingRealpath(candidate);
  if (!isInsideRoot(realRoot, realCandidate)) {
    throw new PathSafetyError(
      `Symlink escape blocked: "${userPath}" points outside project root "${realRoot}".`,
    );
  }

  const relPath = path.relative(realRoot, realCandidate).replace(/\\/g, '/') || '.';

  if (!opts.allowSensitive && relPath !== '.' && isSensitiveRelativePath(relPath)) {
    throw new PathSafetyError(
      `Sensitive file access blocked: "${relPath}". Ask the user explicitly if you need to inspect secrets or key files.`,
    );
  }

  if (opts.respectGitignore && relPath !== '.') {
    const matcher = opts.gitignoreMatcher ?? (await loadGitignoreMatcher(realRoot));
    const checkPath = relPath.replace(/\/+$/, '');
    if (matcher.ignores(checkPath)) {
      throw new PathSafetyError(`Path "${relPath}" is ignored by .gitignore.`);
    }
  }

  return { absPath: realCandidate, relPath };
}
