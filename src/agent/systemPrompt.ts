import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentMode, PermissionMode } from '../config/settings.js';
import { readAllMemorySummary } from '../memory/store.js';

async function readOptionalFile(filePath: string, maxChars = 12_000): Promise<string | undefined> {
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const trimmed = content.trim();
    if (!trimmed) return undefined;
    return trimmed.length > maxChars ? trimmed.slice(0, maxChars) + '\n... (truncated)' : trimmed;
  } catch {
    return undefined;
  }
}

export async function buildSystemPrompt(opts: {
  projectRoot: string;
  agentMode: AgentMode;
  permissionMode: PermissionMode;
  mcpServers?: string[];
}): Promise<string> {
  const [zorvexMd, agentsMd, memorySummary] = await Promise.all([
    readOptionalFile(path.join(opts.projectRoot, 'ZORVEX.md')),
    readOptionalFile(path.join(opts.projectRoot, 'AGENTS.md')),
    readAllMemorySummary(opts.projectRoot),
  ]);

  const sections: string[] = [
    `You are Zorvex, a senior terminal-native AI software engineering agent operating inside the project root: ${opts.projectRoot}`,
    `Platform: ${process.platform} (${process.arch}), Node.js ${process.version}.`,
    `Active agent mode: ${opts.agentMode.toUpperCase()} | Permission mode: ${opts.permissionMode}.`,
  ];

  if (opts.agentMode === 'plan') {
    sections.push(
      `## PLAN MODE (READ-ONLY)
You are currently in PLAN mode. You MUST NOT modify any files or run mutating commands.
Explore the codebase using read-only tools (list_dir, read_file, glob, grep, git_status, git_diff, web_fetch, memory read) and produce a clear, concrete, step-by-step implementation plan with exact file paths, key symbol names, edge cases, and verification steps.`,
    );
  } else {
    sections.push(
      `## BUILD MODE
You are in BUILD mode with full coding and verification capabilities.
Workflow guidelines:
1. Inspect relevant files before editing; never guess file paths or existing symbol names.
2. Prefer edit_file (exact unique replacement) for targeted changes and write_file for new files.
3. For multi-step tasks, use the todo tool to track visible progress.
4. Run tests, typecheck, or build via run_command after making edits to verify your changes.
5. Respect project conventions and never access sensitive files (.env, private keys, ~/.ssh) unless explicitly instructed by the user.
6. Keep responses concise, factual, and grounded in tool output.`,
    );
  }

  if (opts.mcpServers && opts.mcpServers.length > 0) {
    sections.push(`Connected MCP servers: ${opts.mcpServers.join(', ')}.`);
  }

  if (zorvexMd) {
    sections.push(`## Project Instructions (ZORVEX.md)\n${zorvexMd}`);
  }

  if (agentsMd) {
    sections.push(`## Agent Instructions (AGENTS.md)\n${agentsMd}`);
  }

  if (memorySummary) {
    sections.push(`## Persistent Project Memory (.zorvex/memory)\n${memorySummary}`);
  }

  return sections.join('\n\n');
}
