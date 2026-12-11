import type { AgentMode, PermissionMode } from '../config/settings.js';
import type { Provider, Usage } from '../providers/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { PermissionManager } from '../permissions/policy.js';
import { runAgentTurn } from './loop.js';

export interface WorkUnit {
  id: string;
  title: string;
  prompt: string;
  mode?: AgentMode;
}

export interface OrchestratorResult {
  units: Array<{ unit: WorkUnit; summary: string; ok: boolean }>;
  verificationSummary: string;
  usage: Usage;
  costUsd: number;
}

/**
 * Clean extension point for decomposing a large goal into discrete work units,
 * running isolated sub-agent turns on each, and performing a final verification pass.
 */
export async function runOrchestratedWorkflow(opts: {
  goal: string;
  projectRoot: string;
  provider: Provider;
  model: string;
  permissionMode: PermissionMode;
  permissions: PermissionManager;
  tools: ToolRegistry;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}): Promise<OrchestratorResult> {
  const totalUsage: Usage = { inputTokens: 0, outputTokens: 0 };
  let totalCostUsd = 0;

  opts.onProgress?.('Decomposing goal into work units...');

  let planJson = '';
  for await (const ev of opts.provider.chat(
    [
      {
        role: 'user',
        content:
          `Break this engineering goal into 2-4 concrete, ordered work units in JSON array format:\n` +
          `[{"id":"1","title":"...","prompt":"...","mode":"plan|build"}]\n\nGoal: ${opts.goal}`,
      },
    ],
    [],
    {
      model: opts.model,
      maxTokens: 1000,
      temperature: 0.2,
      signal: opts.signal,
      systemPrompt: 'Return only a JSON array of work units.',
    },
  )) {
    if (ev.type === 'text_delta') planJson += ev.text;
    if (ev.type === 'usage') {
      totalUsage.inputTokens += ev.usage.inputTokens;
      totalUsage.outputTokens += ev.usage.outputTokens;
    }
  }

  let units: WorkUnit[] = [];
  const match = planJson.match(/\[[\s\S]*\]/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as WorkUnit[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        units = parsed.slice(0, 5);
      }
    } catch {
      // fallback below
    }
  }
  if (units.length === 0) {
    units = [{ id: '1', title: 'Execute goal', prompt: opts.goal, mode: 'build' }];
  }

  const results: Array<{ unit: WorkUnit; summary: string; ok: boolean }> = [];
  for (const unit of units) {
    if (opts.signal?.aborted) break;
    opts.onProgress?.(`Running sub-agent [${unit.id}]: ${unit.title}`);
    const run = await runAgentTurn({
      projectRoot: opts.projectRoot,
      provider: opts.provider,
      model: opts.model,
      agentMode: unit.mode ?? 'build',
      permissionMode: opts.permissionMode,
      permissions: opts.permissions,
      tools: opts.tools,
      messages: [{ role: 'user', content: unit.prompt }],
      todos: [],
      signal: opts.signal,
    });
    totalUsage.inputTokens += run.usage.inputTokens;
    totalUsage.outputTokens += run.usage.outputTokens;
    totalCostUsd += run.costUsd;
    results.push({
      unit,
      summary: run.finalText || run.error || '(no output)',
      ok: !run.error && !run.aborted,
    });
  }

  opts.onProgress?.('Running verification pass...');
  const verifyPrompt =
    `Verify the completed work units for goal: "${opts.goal}".\n` +
    results
      .map((r) => `- ${r.unit.title} (${r.ok ? 'ok' : 'error'}): ${r.summary.slice(0, 400)}`)
      .join('\n') +
    `\nRun relevant tests or checks and summarize verification status.`;

  const verifyRun = await runAgentTurn({
    projectRoot: opts.projectRoot,
    provider: opts.provider,
    model: opts.model,
    agentMode: 'build',
    permissionMode: opts.permissionMode,
    permissions: opts.permissions,
    tools: opts.tools,
    messages: [{ role: 'user', content: verifyPrompt }],
    todos: [],
    signal: opts.signal,
  });

  totalUsage.inputTokens += verifyRun.usage.inputTokens;
  totalUsage.outputTokens += verifyRun.usage.outputTokens;
  totalCostUsd += verifyRun.costUsd;

  return {
    units: results,
    verificationSummary: verifyRun.finalText || verifyRun.error || '',
    usage: totalUsage,
    costUsd: totalCostUsd,
  };
}
