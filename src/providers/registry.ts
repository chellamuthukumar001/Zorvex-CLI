import { AnthropicProvider } from './anthropic.js';
import { CustomProvider } from './custom.js';
import { GeminiProvider } from './gemini.js';
import { OpenAIProvider } from './openai.js';
import { OpenRouterProvider } from './openrouter.js';
import { defaultModelsForProvider } from './pricing.js';
import type { ModelInfo, Provider, ProviderId } from './types.js';
import type { CustomProviderConfig, ResolvedSettings } from '../config/settings.js';
import { resolveApiKey, type KeyLookupResult } from '../config/keys.js';

export interface ProviderCreateOptions {
  provider: ProviderId;
  apiKey: string;
  customProvider?: CustomProviderConfig;
}

export function createProvider(opts: ProviderCreateOptions): Provider {
  switch (opts.provider) {
    case 'anthropic':
      return new AnthropicProvider(opts.apiKey);
    case 'openai':
      return new OpenAIProvider(opts.apiKey);
    case 'gemini':
      return new GeminiProvider(opts.apiKey);
    case 'openrouter':
      return new OpenRouterProvider(opts.apiKey);
    case 'custom': {
      const cfg = opts.customProvider;
      if (!cfg?.baseUrl) {
        throw new Error('Custom provider requires customProvider.baseUrl in settings.');
      }
      return new CustomProvider({
        apiKey: opts.apiKey,
        baseUrl: cfg.baseUrl,
        model: cfg.model || 'default',
        name: cfg.name,
      });
    }
  }
}

export const ALL_PROVIDERS: Array<{ id: ProviderId; label: string; description: string }> = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Access 200+ coding models (Claude, Qwen3 Coder, DeepSeek, Gemini) with one key',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: 'Claude Sonnet 4, Claude 3.7 Sonnet, Claude 3.5 Haiku',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'GPT-4.1, GPT-4.1 mini, o4-mini',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini 2.5 Pro, Gemini 2.5 Flash',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    description: 'Ollama, vLLM, LM Studio, LiteLLM, MiMo, or any OpenAI-compatible base URL',
  },
];

export async function resolveProviderAndKey(
  settings: ResolvedSettings,
  cliApiKey?: string,
): Promise<{
  providerId?: ProviderId;
  keyResult: KeyLookupResult;
  provider?: Provider;
  model?: string;
}> {
  // If user configured a provider, resolve its key
  if (settings.provider) {
    const keyResult = await resolveApiKey(settings.provider, { cliApiKey });
    if (keyResult.apiKey || settings.provider === 'custom') {
      const provider = createProvider({
        provider: settings.provider,
        apiKey: keyResult.apiKey ?? '',
        customProvider: settings.customProvider,
      });
      const model =
        settings.model ??
        (settings.provider === 'custom'
          ? settings.customProvider?.model
          : defaultModelsForProvider(settings.provider)[0]?.id);
      return { providerId: settings.provider, keyResult, provider, model };
    }
    return { providerId: settings.provider, keyResult, model: settings.model };
  }

  // Auto-detect from CLI key or env vars when provider isn't saved yet
  if (cliApiKey) {
    const guessed = guessProviderFromKey(cliApiKey);
    const provider = createProvider({ provider: guessed, apiKey: cliApiKey });
    return {
      providerId: guessed,
      keyResult: { apiKey: cliApiKey, source: 'cli' },
      provider,
      model: settings.model ?? defaultModelsForProvider(guessed)[0]?.id,
    };
  }

  const order: ProviderId[] = ['openrouter', 'anthropic', 'openai', 'gemini'];
  for (const pid of order) {
    const keyResult = await resolveApiKey(pid);
    if (keyResult.apiKey) {
      const provider = createProvider({ provider: pid, apiKey: keyResult.apiKey });
      return {
        providerId: pid,
        keyResult,
        provider,
        model: settings.model ?? defaultModelsForProvider(pid)[0]?.id,
      };
    }
  }

  return { keyResult: {} };
}

export function guessProviderFromKey(key: string): ProviderId {
  const k = key.trim();
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('sk-')) return 'openai';
  return 'openrouter';
}

export async function fetchProviderModels(
  provider: Provider,
  fallbackId: ProviderId,
): Promise<ModelInfo[]> {
  if (provider.listModels) {
    const models = await provider.listModels();
    if (models.length > 0) return models;
  }
  return defaultModelsForProvider(fallbackId);
}
