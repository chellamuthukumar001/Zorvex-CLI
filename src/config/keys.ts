import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProviderId } from '../providers/types.js';
import { APP_PATHS } from './settings.js';

const KEYCHAIN_SERVICE = 'zorvex-ai-agent';

export const PROVIDER_ENV_VARS: Record<ProviderId, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  custom: ['ZORVEX_CUSTOM_API_KEY', 'OPENAI_API_KEY'],
};

interface KeytarLike {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

let cachedKeytar: KeytarLike | null | undefined;

async function getKeytar(): Promise<KeytarLike | null> {
  if (cachedKeytar !== undefined) {
    return cachedKeytar;
  }
  try {
    const mod = (await import('keytar')) as unknown as { default?: KeytarLike } & KeytarLike;
    const kt = mod.default ?? mod;
    if (kt && typeof kt.getPassword === 'function') {
      cachedKeytar = kt;
      return kt;
    }
  } catch {
    // keytar optional dependency unavailable; fall back to 0600 file
  }
  cachedKeytar = null;
  return null;
}

export function getCredentialsFilePath(configDir = APP_PATHS.config): string {
  return path.join(configDir, 'credentials.json');
}

async function readCredentialsFile(filePath: string): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.length > 0) {
          out[k] = v;
        }
      }
      return out;
    }
    return {};
  } catch {
    return {};
  }
}

async function writeCredentialsFile(filePath: string, data: Record<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    await fs.chmod(filePath, 0o600);
  } catch {
    // Windows chmod is best-effort
  }
}

export function maskApiKey(key?: string | null): string {
  if (!key) return '(not set)';
  const trimmed = key.trim();
  if (trimmed.length <= 8) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export async function saveStoredApiKey(
  provider: ProviderId,
  apiKey: string,
  opts: { credentialsPath?: string; disableKeychain?: boolean } = {},
): Promise<'keychain' | 'file'> {
  const cleaned = apiKey.trim();
  if (!opts.disableKeychain) {
    const kt = await getKeytar();
    if (kt) {
      try {
        await kt.setPassword(KEYCHAIN_SERVICE, provider, cleaned);
        return 'keychain';
      } catch {
        // fallback to file
      }
    }
  }

  const filePath = opts.credentialsPath ?? getCredentialsFilePath();
  const data = await readCredentialsFile(filePath);
  data[provider] = cleaned;
  await writeCredentialsFile(filePath, data);
  return 'file';
}

export async function getStoredApiKey(
  provider: ProviderId,
  opts: { credentialsPath?: string; disableKeychain?: boolean } = {},
): Promise<string | undefined> {
  if (!opts.disableKeychain) {
    const kt = await getKeytar();
    if (kt) {
      try {
        const val = await kt.getPassword(KEYCHAIN_SERVICE, provider);
        if (val) return val;
      } catch {
        // fallback to file
      }
    }
  }

  const filePath = opts.credentialsPath ?? getCredentialsFilePath();
  const data = await readCredentialsFile(filePath);
  return data[provider];
}

export async function deleteStoredApiKey(
  provider?: ProviderId,
  opts: { credentialsPath?: string; disableKeychain?: boolean } = {},
): Promise<void> {
  const providers: ProviderId[] = provider
    ? [provider]
    : ['anthropic', 'openai', 'gemini', 'openrouter', 'custom'];

  if (!opts.disableKeychain) {
    const kt = await getKeytar();
    if (kt) {
      for (const p of providers) {
        try {
          await kt.deletePassword(KEYCHAIN_SERVICE, p);
        } catch {
          // ignore
        }
      }
    }
  }

  const filePath = opts.credentialsPath ?? getCredentialsFilePath();
  const data = await readCredentialsFile(filePath);
  for (const p of providers) {
    delete data[p];
  }
  if (Object.keys(data).length === 0) {
    try {
      await fs.unlink(filePath);
    } catch {
      // ignore if missing
    }
  } else {
    await writeCredentialsFile(filePath, data);
  }
}

export interface KeyLookupResult {
  apiKey?: string;
  source?: 'cli' | 'env' | 'config';
  envVarName?: string;
}

/**
 * Lookup order: CLI flag (-k/--api-key) -> env vars -> saved config.
 */
export async function resolveApiKey(
  provider: ProviderId,
  opts: {
    cliApiKey?: string;
    env?: NodeJS.ProcessEnv;
    credentialsPath?: string;
    disableKeychain?: boolean;
  } = {},
): Promise<KeyLookupResult> {
  if (opts.cliApiKey && opts.cliApiKey.trim().length > 0) {
    return { apiKey: opts.cliApiKey.trim(), source: 'cli' };
  }

  const env = opts.env ?? process.env;
  for (const envName of PROVIDER_ENV_VARS[provider]) {
    const val = env[envName];
    if (val && val.trim().length > 0) {
      return { apiKey: val.trim(), source: 'env', envVarName: envName };
    }
  }

  const stored = await getStoredApiKey(provider, {
    credentialsPath: opts.credentialsPath,
    disableKeychain: opts.disableKeychain,
  });
  if (stored && stored.trim().length > 0) {
    return { apiKey: stored.trim(), source: 'config' };
  }

  return {};
}
