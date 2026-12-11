import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { Command } from 'commander';
import { render } from 'ink';
import chalk from 'chalk';
import { runAgentTurn } from '../agent/loop.js';
import { deleteStoredApiKey, maskApiKey } from '../config/keys.js';
import {
  loadSettings,
  type AgentMode,
  type DiffStyle,
  type PermissionMode,
  type ThemeName,
  type ZorvexSettings,
} from '../config/settings.js';
import { McpManager } from '../mcp/client.js';
import { PermissionManager } from '../permissions/policy.js';
import { formatCostUsd } from '../providers/pricing.js';
import { fetchProviderModels, resolveProviderAndKey } from '../providers/registry.js';
import type { ProviderId } from '../providers/types.js';
import { parseUserMentionsAndImages } from '../sessions/mentions.js';
import { runAttachClient, startZorvexServer } from '../sessions/server.js';
import {
  generateSessionId,
  getLatestSession,
  listSessions,
  saveSession,
  type SavedSession,
} from '../sessions/store.js';
import { ToolRegistry } from '../tools/registry.js';
import { App } from '../ui/App.js';

const VERSION = '0.1.0';

interface GlobalCliOpts {
  prompt?: string;
  output?: 'text' | 'json';
  apiKey?: string;
  provider?: ProviderId;
  model?: string;
  agent?: AgentMode;
  permissionMode?: PermissionMode;
  acceptEdits?: boolean;
  auto?: boolean;
  theme?: ThemeName;
  diffStyle?: DiffStyle;
  continue?: boolean;
  resume?: boolean;
  allowSensitive?: boolean;
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function buildCliSettingsPatch(opts: GlobalCliOpts): ZorvexSettings {
  let permissionMode = opts.permissionMode;
  if (opts.acceptEdits) permissionMode = 'acceptEdits';
  if (opts.auto) permissionMode = 'auto';
  if (opts.agent === 'plan') permissionMode = 'plan';

  return {
    provider: opts.provider,
    model: opts.model,
    theme: opts.theme,
    permissionMode,
    diffStyle: opts.diffStyle,
  };
}

async function resolveProjectRoot(targetPath?: string): Promise<string> {
  const resolved = path.resolve(targetPath ?? process.cwd());
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) {
      throw new Error(`Not a directory: ${resolved}`);
    }
    return resolved;
  } catch (err) {
    throw new Error(
      `Invalid project directory "${resolved}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function runHeadless(
  projectRoot: string,
  promptText: string,
  opts: GlobalCliOpts,
): Promise<void> {
  const { settings } = await loadSettings(projectRoot, buildCliSettingsPatch(opts));
  const resolved = await resolveProviderAndKey(settings, opts.apiKey);

  if (!resolved.provider || !resolved.model) {
    const errMsg =
      'No provider or API key configured. Run "zorvex login", set OPENROUTER_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY, or pass --api-key.';
    if (opts.output === 'json') {
      console.log(JSON.stringify({ ok: false, error: errMsg }));
    } else {
      console.error(chalk.red(errMsg));
    }
    process.exitCode = 1;
    return;
  }

  const mcp = new McpManager();
  await mcp.connectAll(settings.mcpServers);
  const tools = new ToolRegistry(mcp.getTools());
  const agentMode: AgentMode =
    opts.agent ?? (settings.permissionMode === 'plan' ? 'plan' : 'build');
  const permMode: PermissionMode = agentMode === 'plan' ? 'plan' : settings.permissionMode;

  if (permMode === 'auto' && opts.output !== 'json') {
    console.error(
      chalk.yellow(
        'WARNING: Running in AUTO permission mode (--auto). Edits and non-dangerous commands execute without prompting.',
      ),
    );
  }

  const permissions = new PermissionManager({ mode: permMode });
  const parsed = await parseUserMentionsAndImages(promptText, projectRoot, true);
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once('SIGINT', onSigint);

  try {
    const result = await runAgentTurn({
      projectRoot,
      provider: resolved.provider,
      model: resolved.model,
      agentMode,
      permissionMode: permMode,
      permissions,
      tools,
      messages: [{ role: 'user', content: parsed.content }],
      todos: [],
      maxIterations: settings.maxIterations,
      autoCompactRatio: settings.autoCompactRatio,
      mcpServerNames: mcp.getConnectedServerNames(),
      allowSensitiveFiles: Boolean(opts.allowSensitive),
      signal: controller.signal,
      callbacks:
        opts.output === 'json'
          ? undefined
          : {
              onTextDelta: (chunk) => process.stdout.write(chunk),
              onToolStart: (tc) => process.stderr.write(chalk.cyan(`\n[tool] ${tc.name}\n`)),
              onToolEnd: (tc, r) =>
                process.stderr.write(
                  (r.ok ? chalk.green : chalk.red)(`[${r.ok ? 'ok' : 'err'}] ${tc.name}\n`),
                ),
            },
    });

    await saveSession({
      id: generateSessionId(),
      projectRoot,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      title: promptText.slice(0, 60),
      provider: resolved.providerId,
      model: resolved.model,
      agentMode,
      messages: result.messages,
      usage: result.usage,
      costUsd: result.costUsd,
    });

    if (opts.output === 'json') {
      console.log(
        JSON.stringify(
          {
            ok: !result.error && !result.aborted,
            provider: resolved.providerId,
            model: resolved.model,
            output: result.finalText,
            iterations: result.iterations,
            usage: result.usage,
            costUsd: result.costUsd,
            aborted: result.aborted,
            error: result.error,
          },
          null,
          2,
        ),
      );
    } else {
      process.stdout.write('\n');
      if (result.error) {
        console.error(chalk.red(`\nError: ${result.error}`));
      }
      console.error(
        chalk.gray(
          `Tokens: ${result.usage.inputTokens} in / ${result.usage.outputTokens} out · Cost: ${formatCostUsd(result.costUsd)}`,
        ),
      );
    }

    if (result.error) process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
    await mcp.closeAll();
  }
}

async function launchTui(
  projectPath: string | undefined,
  opts: GlobalCliOpts,
  forceOnboarding = false,
): Promise<void> {
  const projectRoot = await resolveProjectRoot(projectPath);
  const stdinPrompt = !process.stdin.isTTY ? await readStdinIfPiped() : '';

  if (opts.prompt || stdinPrompt) {
    const combinedPrompt = [opts.prompt, stdinPrompt].filter(Boolean).join('\n\n');
    await runHeadless(projectRoot, combinedPrompt, opts);
    return;
  }

  const { settings } = await loadSettings(projectRoot, buildCliSettingsPatch(opts));
  const resolved = await resolveProviderAndKey(settings, opts.apiKey);
  const needsOnboarding = forceOnboarding || !resolved.provider || !resolved.model;

  let resumeSession: SavedSession | undefined;
  let availableSessions: SavedSession[] = [];
  if (opts.continue) {
    resumeSession = await getLatestSession(projectRoot);
  } else if (opts.resume) {
    availableSessions = await listSessions(projectRoot);
  }

  const mcp = new McpManager();
  await mcp.connectAll(settings.mcpServers);

  const instance = render(
    <App
      projectRoot={projectRoot}
      initialSettings={settings}
      initialProvider={resolved.provider}
      initialProviderId={resolved.providerId}
      initialModel={resolved.model}
      needsOnboarding={needsOnboarding}
      resumeSession={resumeSession}
      availableSessionsForPicker={availableSessions}
      showResumePicker={Boolean(opts.resume && availableSessions.length > 0)}
      mcpManager={mcp}
      allowSensitiveFiles={Boolean(opts.allowSensitive)}
    />,
    { exitOnCtrlC: false },
  );

  await instance.waitUntilExit();
  await mcp.closeAll();
}

const program = new Command();

program
  .name('zorvex')
  .description('Zorvex — open-source, terminal-native AI coding agent')
  .version(VERSION)
  .argument('[projectPath]', 'Project directory (defaults to current working directory)')
  .option('-p, --prompt <text>', 'Run non-interactively with a single prompt')
  .option('--output <format>', 'Output format for headless mode (text|json)', 'text')
  .option('-k, --api-key <key>', 'API key override (never logged)')
  .option('--provider <name>', 'Provider (openrouter|anthropic|openai|gemini|custom)')
  .option('-m, --model <id>', 'Model ID override')
  .option('--agent <mode>', 'Agent mode (build|plan)')
  .option('--permission-mode <mode>', 'Permission mode (default|acceptEdits|plan|auto)')
  .option('--accept-edits', 'Auto-approve file edits (still asks for commands)')
  .option('--auto, --yolo', 'Auto-approve edits and non-dangerous commands (use with caution)')
  .option('--theme <name>', 'UI theme (zorvex-dark|zorvex-light|terminal)')
  .option('--diff-style <style>', 'Diff layout (auto|unified|side-by-side)')
  .option('--continue', 'Resume the most recent session in this project')
  .option('--resume', 'Pick from saved sessions in this project')
  .option('--allow-sensitive', 'Explicitly allow reading .env or key files')
  .action(async (projectPath: string | undefined, opts: GlobalCliOpts) => {
    await launchTui(projectPath, opts, false);
  });

program
  .command('login')
  .description('Configure provider, API key, and default model')
  .action(async () => {
    await launchTui(undefined, program.opts<GlobalCliOpts>(), true);
  });

program
  .command('logout')
  .description('Remove stored API keys from keychain and local credentials file')
  .option('--provider <name>', 'Remove key for a single provider only')
  .action(async (cmdOpts: { provider?: ProviderId }) => {
    await deleteStoredApiKey(cmdOpts.provider);
    console.log(
      chalk.green(
        cmdOpts.provider
          ? `Removed stored credentials for ${cmdOpts.provider}.`
          : 'Removed all stored Zorvex credentials.',
      ),
    );
  });

program
  .command('config')
  .description('Show merged settings and masked key status')
  .action(async () => {
    const projectRoot = process.cwd();
    const globalOpts = program.opts<GlobalCliOpts>();
    const { settings } = await loadSettings(projectRoot, buildCliSettingsPatch(globalOpts));
    const resolved = await resolveProviderAndKey(settings, globalOpts.apiKey);

    console.log(chalk.cyan('Zorvex Effective Configuration:'));
    console.log(
      JSON.stringify(
        {
          ...settings,
          activeProvider: resolved.providerId ?? null,
          activeModel: resolved.model ?? null,
          apiKeyStatus: resolved.keyResult.apiKey
            ? `${maskApiKey(resolved.keyResult.apiKey)} (from ${resolved.keyResult.source})`
            : 'not set',
        },
        null,
        2,
      ),
    );
  });

program
  .command('models')
  .description(
    'List available models from the configured provider (including live OpenRouter fetch)',
  )
  .action(async () => {
    const projectRoot = process.cwd();
    const globalOpts = program.opts<GlobalCliOpts>();
    const { settings } = await loadSettings(projectRoot, buildCliSettingsPatch(globalOpts));
    const resolved = await resolveProviderAndKey(settings, globalOpts.apiKey);

    if (!resolved.provider || !resolved.providerId) {
      console.error(
        chalk.red('No provider configured. Run "zorvex login" or pass --api-key first.'),
      );
      process.exitCode = 1;
      return;
    }

    const models = await fetchProviderModels(resolved.provider, resolved.providerId);
    console.log(
      chalk.cyan(
        `Models for ${resolved.providerId} (${models.length} available, active: ${resolved.model ?? 'none'}):`,
      ),
    );
    for (const m of models.slice(0, 50)) {
      const marker = m.id === resolved.model ? chalk.green('*') : ' ';
      const ctx = m.contextWindow
        ? chalk.gray(` (${Math.round(m.contextWindow / 1000)}k ctx)`)
        : '';
      console.log(`${marker} ${m.id}${ctx}`);
    }
    if (models.length > 50) {
      console.log(chalk.gray(`... and ${models.length - 50} more.`));
    }
  });

program
  .command('serve')
  .description('Start a Zorvex HTTP/SSE server for remote terminal attachment')
  .option('--host <host>', 'Bind host', '127.0.0.1')
  .option('--port <port>', 'Bind port', '4096')
  .option('--token <token>', 'Optional Bearer auth token')
  .action(async (cmdOpts: { host: string; port: string; token?: string }) => {
    const projectRoot = process.cwd();
    const globalOpts = program.opts<GlobalCliOpts>();
    const { settings } = await loadSettings(projectRoot, buildCliSettingsPatch(globalOpts));
    const resolved = await resolveProviderAndKey(settings, globalOpts.apiKey);

    if (!resolved.provider || !resolved.model) {
      console.error(chalk.red('No provider/model configured. Run "zorvex login" first.'));
      process.exitCode = 1;
      return;
    }

    const mcp = new McpManager();
    await mcp.connectAll(settings.mcpServers);
    const tools = new ToolRegistry(mcp.getTools());
    const port = Number(cmdOpts.port) || 4096;

    await startZorvexServer({
      host: cmdOpts.host,
      port,
      projectRoot,
      provider: resolved.provider,
      model: resolved.model,
      permissionMode: settings.permissionMode,
      tools,
      authToken: cmdOpts.token,
    });

    console.log(
      chalk.cyan(
        `Zorvex server listening on http://${cmdOpts.host}:${port} (project: ${projectRoot}, model: ${resolved.model})`,
      ),
    );
  });

program
  .command('attach <url>')
  .description('Attach to a running Zorvex remote server')
  .option('--token <token>', 'Bearer auth token if server requires it')
  .action(async (url: string, cmdOpts: { token?: string }) => {
    await runAttachClient(url, cmdOpts.token);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(chalk.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
