import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import envPaths from 'env-paths';
import type { ProviderId } from '../providers/types.js';

export type AgentMode = 'build' | 'plan';
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto';
export type ThemeName = 'zorvex-dark' | 'zorvex-light' | 'terminal';
export type DiffStyle = 'auto' | 'unified' | 'side-by-side';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface CustomProviderConfig {
  baseUrl: string;
  model: string;
  name?: string;
}

export interface ZorvexSettings {
  provider?: ProviderId;
  model?: string;
  theme?: ThemeName;
  permissionMode?: PermissionMode;
  allowedCommandPatterns?: string[];
  deniedCommandPatterns?: string[];
  mcpServers?: Record<string, McpServerConfig>;
  diffStyle?: DiffStyle;
  customProvider?: CustomProviderConfig;
  maxIterations?: number;
  autoCompactRatio?: number;
  onboarded?: boolean;
}

export type ResolvedSettings = Required<
  Pick<
    ZorvexSettings,
    | 'theme'
    | 'permissionMode'
    | 'allowedCommandPatterns'
    | 'deniedCommandPatterns'
    | 'mcpServers'
    | 'diffStyle'
    | 'maxIterations'
    | 'autoCompactRatio'
    | 'onboarded'
  >
> &
  Pick<ZorvexSettings, 'provider' | 'model' | 'customProvider'>;

export const DEFAULT_SETTINGS: ResolvedSettings = {
  provider: undefined,
  model: undefined,
  theme: 'zorvex-dark',
  permissionMode: 'default',
  allowedCommandPatterns: [],
  deniedCommandPatterns: [],
  mcpServers: {},
  diffStyle: 'auto',
  customProvider: undefined,
  maxIterations: 30,
  autoCompactRatio: 0.8,
  onboarded: false,
};

export const APP_PATHS = envPaths('zorvex', { suffix: '' });

export function getUserSettingsPath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.zorvex', 'settings.json');
}

export function getProjectSettingsPath(projectRoot: string): string {
  return path.join(projectRoot, '.zorvex', 'settings.json');
}

export function getLocalProjectSettingsPath(projectRoot: string): string {
  return path.join(projectRoot, '.zorvex', 'settings.local.json');
}

async function readJsonFile(filePath: string): Promise<ZorvexSettings> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ZorvexSettings;
    }
    return {};
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return {};
    }
    return {};
  }
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items));
}

export function mergeSettingsLayers(
  userSettings: ZorvexSettings,
  projectSettings: ZorvexSettings,
  localSettings: ZorvexSettings,
  cliFlags: ZorvexSettings = {},
): ResolvedSettings {
  const layers = [userSettings, projectSettings, localSettings, cliFlags];
  let merged: ResolvedSettings = { ...DEFAULT_SETTINGS };

  for (const layer of layers) {
    if (!layer) continue;
    merged = {
      ...merged,
      ...stripUndefined(layer),
      allowedCommandPatterns: uniqueStrings([
        ...merged.allowedCommandPatterns,
        ...(layer.allowedCommandPatterns ?? []),
      ]),
      deniedCommandPatterns: uniqueStrings([
        ...merged.deniedCommandPatterns,
        ...(layer.deniedCommandPatterns ?? []),
      ]),
      mcpServers: {
        ...merged.mcpServers,
        ...(layer.mcpServers ?? {}),
      },
      customProvider: layer.customProvider
        ? { ...(merged.customProvider ?? { baseUrl: '', model: '' }), ...layer.customProvider }
        : merged.customProvider,
    };
  }

  return merged;
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export async function loadSettings(
  projectRoot: string,
  cliFlags: ZorvexSettings = {},
  homeDir = os.homedir(),
): Promise<{
  settings: ResolvedSettings;
  sources: {
    user: ZorvexSettings;
    project: ZorvexSettings;
    local: ZorvexSettings;
  };
}> {
  const [user, project, local] = await Promise.all([
    readJsonFile(getUserSettingsPath(homeDir)),
    readJsonFile(getProjectSettingsPath(projectRoot)),
    readJsonFile(getLocalProjectSettingsPath(projectRoot)),
  ]);

  return {
    settings: mergeSettingsLayers(user, project, local, cliFlags),
    sources: { user, project, local },
  };
}

export type SettingsScope = 'user' | 'project' | 'local';

export async function saveSettings(
  scope: SettingsScope,
  patch: Partial<ZorvexSettings>,
  opts: { projectRoot?: string; homeDir?: string } = {},
): Promise<string> {
  const homeDir = opts.homeDir ?? os.homedir();
  const projectRoot = opts.projectRoot ?? process.cwd();

  const filePath =
    scope === 'user'
      ? getUserSettingsPath(homeDir)
      : scope === 'project'
        ? getProjectSettingsPath(projectRoot)
        : getLocalProjectSettingsPath(projectRoot);

  const existing = await readJsonFile(filePath);
  const next: ZorvexSettings = {
    ...existing,
    ...stripUndefined(patch),
  };

  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(next, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });

  if (scope === 'local') {
    await ensureLocalSettingsGitignored(projectRoot);
  }

  return filePath;
}

export async function ensureLocalSettingsGitignored(projectRoot: string): Promise<void> {
  const gitignorePath = path.join(projectRoot, '.gitignore');
  const entry = '.zorvex/settings.local.json';
  try {
    const content = await fs.readFile(gitignorePath, 'utf8');
    if (content.split(/\r?\n/).some((line) => line.trim() === entry)) {
      return;
    }
    const prefix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
    await fs.writeFile(gitignorePath, `${content}${prefix}${entry}\n`, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      // Only create .gitignore if this is a git repo
      try {
        await fs.access(path.join(projectRoot, '.git'));
        await fs.writeFile(gitignorePath, `${entry}\n`, 'utf8');
      } catch {
        // Not a git repository; skip creating .gitignore
      }
    }
  }
}
