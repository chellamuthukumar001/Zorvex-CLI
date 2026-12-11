import { saveStoredApiKey } from './keys.js';
import { saveSettings, type SettingsScope } from './settings.js';
import { createProvider, fetchProviderModels } from '../providers/registry.js';
import type { ModelInfo, ProviderId } from '../providers/types.js';

export interface OnboardingInput {
  provider: ProviderId;
  apiKey: string;
  model: string;
  customBaseUrl?: string;
  customName?: string;
  scope?: SettingsScope;
}

export async function validateAndFetchModels(opts: {
  provider: ProviderId;
  apiKey: string;
  customBaseUrl?: string;
  customModel?: string;
  customName?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  models: ModelInfo[];
}> {
  const providerInstance = createProvider({
    provider: opts.provider,
    apiKey: opts.apiKey.trim(),
    customProvider:
      opts.provider === 'custom'
        ? {
            baseUrl: opts.customBaseUrl ?? '',
            model: opts.customModel ?? 'default',
            name: opts.customName,
          }
        : undefined,
  });

  const validation = providerInstance.validateKey
    ? await providerInstance.validateKey()
    : { ok: true };

  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error || 'Key validation failed.',
      models: [],
    };
  }

  const models = await fetchProviderModels(providerInstance, opts.provider);
  return { ok: true, models };
}

export async function saveOnboardingResult(input: OnboardingInput): Promise<{
  settingsPath: string;
  keyStorage: 'keychain' | 'file';
}> {
  const keyStorage = input.apiKey.trim()
    ? await saveStoredApiKey(input.provider, input.apiKey.trim())
    : 'file';

  const settingsPath = await saveSettings(input.scope ?? 'user', {
    provider: input.provider,
    model: input.model,
    onboarded: true,
    ...(input.provider === 'custom'
      ? {
          customProvider: {
            baseUrl: (input.customBaseUrl ?? '').trim(),
            model: input.model.trim(),
            name: input.customName?.trim() || 'Custom',
          },
        }
      : {}),
  });

  return { settingsPath, keyStorage };
}
