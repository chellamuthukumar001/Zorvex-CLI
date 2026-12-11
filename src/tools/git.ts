import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Tool } from './types.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 2 * 1024 * 1024,
    });
    const combined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n');
    return { ok: true, output: combined || '(clean)' };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const msg = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
    return { ok: false, output: msg || 'git command failed' };
  }
}

export const gitStatusTool: Tool = {
  readOnly: true,
  definition: {
    name: 'git_status',
    description: 'Show git working tree status and current branch.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  async execute(_args, ctx) {
    return runGit(ctx.projectRoot, ['status', '--short', '--branch']);
  },
};

export const gitDiffTool: Tool = {
  readOnly: true,
  definition: {
    name: 'git_diff',
    description: 'Show git diff (unstaged or staged) for the repository or a specific path.',
    parameters: {
      type: 'object',
      properties: {
        staged: {
          type: 'boolean',
          description: 'Show staged changes (--cached).',
        },
        path: {
          type: 'string',
          description: 'Optional file path to diff.',
        },
      },
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const gitArgs = ['diff'];
    if (args.staged) gitArgs.push('--cached');
    if (typeof args.path === 'string' && args.path.trim()) {
      gitArgs.push('--', args.path.trim());
    }
    const res = await runGit(ctx.projectRoot, gitArgs);
    if (res.output.length > 24_000) {
      res.output = res.output.slice(0, 24_000) + '\n... (diff truncated)';
    }
    return res;
  },
};

export const gitCommitTool: Tool = {
  readOnly: false,
  definition: {
    name: 'git_commit',
    description:
      'Stage specified files (or all tracked modified files) and create a git commit. Always asks for user approval unless auto mode is enabled.',
    parameters: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'Commit message.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Files to stage before committing. If omitted, stages modified tracked files (-a).',
        },
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const message = String(args.message ?? '').trim();
    if (!message) {
      return { ok: false, output: 'Commit message must be non-empty.' };
    }
    const files = Array.isArray(args.files) ? args.files.map(String) : [];
    const statusRes = await runGit(ctx.projectRoot, ['status', '--short']);

    const decision = await ctx.permissions.checkAndApprove({
      action: 'git_commit',
      title: `Git commit: "${message}"`,
      detail: `Files: ${files.length > 0 ? files.join(', ') : '(all modified tracked files)'}\n\n${statusRes.output}`,
    });

    if (!decision.approved) {
      return { ok: false, output: decision.reason ?? 'Git commit denied.' };
    }

    if (files.length > 0) {
      const addRes = await runGit(ctx.projectRoot, ['add', '--', ...files]);
      if (!addRes.ok) return addRes;
      return runGit(ctx.projectRoot, ['commit', '-m', message]);
    }

    return runGit(ctx.projectRoot, ['commit', '-am', message]);
  },
};
