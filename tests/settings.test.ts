import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { maskApiKey, resolveApiKey, saveStoredApiKey } from '../src/config/keys.js';
import { loadSettings, mergeSettingsLayers, saveSettings } from '../src/config/settings.js';

describe('settings merge order and key lookup', () => {
  let tmpHome: string;
  let tmpProject: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-home-'));
    tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), 'zorvex-proj-'));
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true });
    await fs.rm(tmpProject, { recursive: true, force: true });
  });

  it('merges settings in strict priority: CLI > local > project > user', async () => {
    await saveSettings(
      'user',
      {
        provider: 'openai',
        model: 'gpt-4o',
        theme: 'zorvex-dark',
        allowedCommandPatterns: ['git status'],
      },
      { homeDir: tmpHome },
    );
    await saveSettings(
      'project',
      {
        model: 'gpt-4.1',
        theme: 'zorvex-light',
        allowedCommandPatterns: ['npm test*'],
      },
      { projectRoot: tmpProject },
    );
    await saveSettings(
      'local',
      {
        model: 'anthropic/claude-sonnet-4',
        provider: 'openrouter',
        permissionMode: 'acceptEdits',
      },
      { projectRoot: tmpProject },
    );

    const { settings } = await loadSettings(
      tmpProject,
      { theme: 'terminal', model: 'qwen/qwen3-coder' },
      tmpHome,
    );

    expect(settings.provider).toBe('openrouter'); // from local (overrides user)
    expect(settings.model).toBe('qwen/qwen3-coder'); // from CLI (overrides local/project/user)
    expect(settings.theme).toBe('terminal'); // from CLI
    expect(settings.permissionMode).toBe('acceptEdits'); // from local
    expect(settings.allowedCommandPatterns).toEqual(['git status', 'npm test*']);
  });

  it('handles pure layer merge cleanly', () => {
    const merged = mergeSettingsLayers(
      { provider: 'anthropic', model: 'claude-3-5-haiku' },
      { model: 'claude-sonnet-4' },
      { permissionMode: 'acceptEdits' },
      { permissionMode: 'plan' },
    );
    expect(merged.provider).toBe('anthropic');
    expect(merged.model).toBe('claude-sonnet-4');
    expect(merged.permissionMode).toBe('plan');
  });

  it('resolves API keys in order: CLI -> env -> stored 0600 file and masks keys', async () => {
    const credsPath = path.join(tmpHome, 'creds.json');
    await saveStoredApiKey('openrouter', 'sk-or-v1-stored-12345678', {
      credentialsPath: credsPath,
      disableKeychain: true,
    });

    // Stored fallback
    const fromConfig = await resolveApiKey('openrouter', {
      env: {},
      credentialsPath: credsPath,
      disableKeychain: true,
    });
    expect(fromConfig.source).toBe('config');
    expect(fromConfig.apiKey).toBe('sk-or-v1-stored-12345678');

    // Env overrides stored
    const fromEnv = await resolveApiKey('openrouter', {
      env: { OPENROUTER_API_KEY: 'sk-or-v1-env-99999999' },
      credentialsPath: credsPath,
      disableKeychain: true,
    });
    expect(fromEnv.source).toBe('env');
    expect(fromEnv.apiKey).toBe('sk-or-v1-env-99999999');

    // CLI overrides env
    const fromCli = await resolveApiKey('openrouter', {
      cliApiKey: 'sk-or-v1-cli-00000000',
      env: { OPENROUTER_API_KEY: 'sk-or-v1-env-99999999' },
      credentialsPath: credsPath,
      disableKeychain: true,
    });
    expect(fromCli.source).toBe('cli');
    expect(fromCli.apiKey).toBe('sk-or-v1-cli-00000000');

    expect(maskApiKey('sk-or-v1-1234567890abcdef')).toBe('sk-o...cdef');
    expect(maskApiKey('short')).toBe('****');
  });
});
