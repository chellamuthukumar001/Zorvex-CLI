import { OpenAICompatProvider } from './openaiCompat.js';
import { defaultModelsForProvider, registerModelPricing } from './pricing.js';
import { fetchWithRetry, classifyUnknownError } from './retry.js';
import type { ModelInfo } from './types.js';

interface OpenRouterApiModel {
  id: string;
  name?: string;
  description?: string;
  context_length?: number;
  pricing?: {
    prompt?: string;
    completion?: string;
  };
  architecture?: {
    input_modalities?: string[];
  };
}

export class OpenRouterProvider extends OpenAICompatProvider {
  constructor(apiKey: string, baseUrl = 'https://openrouter.ai/api/v1') {
    super({
      id: 'openrouter',
      label: 'OpenRouter',
      apiKey,
      baseUrl,
      extraHeaders: {
        'HTTP-Referer': 'https://github.com/zorvex-ai/zorvex',
        'X-Title': 'Zorvex AI Coding Agent',
      },
      includeStreamUsage: true,
      defaultModels: defaultModelsForProvider('openrouter'),
    });
  }

  override async listModels(): Promise<ModelInfo[]> {
    try {
      const res = await fetchWithRetry(
        'openrouter',
        `${this.baseUrl}/models`,
        {
          method: 'GET',
          headers: this.headers(),
        },
        { maxRetries: 1 },
      );
      const json = (await res.json()) as { data?: OpenRouterApiModel[] };
      if (!json.data || !Array.isArray(json.data)) {
        return this.defaultModels;
      }

      const models: ModelInfo[] = json.data.map((m) => {
        const promptCostPerTok = m.pricing?.prompt ? Number(m.pricing.prompt) : undefined;
        const compCostPerTok = m.pricing?.completion ? Number(m.pricing.completion) : undefined;
        const inputCostPer1M =
          promptCostPerTok !== undefined && !Number.isNaN(promptCostPerTok) && promptCostPerTok >= 0
            ? promptCostPerTok * 1_000_000
            : undefined;
        const outputCostPer1M =
          compCostPerTok !== undefined && !Number.isNaN(compCostPerTok) && compCostPerTok >= 0
            ? compCostPerTok * 1_000_000
            : undefined;

        const supportsVision = m.architecture?.input_modalities?.includes('image') ?? false;
        return {
          id: m.id,
          name: m.name || m.id,
          provider: 'openrouter',
          contextWindow: m.context_length ?? 128_000,
          supportsVision,
          inputCostPer1M,
          outputCostPer1M,
          description: m.description,
        };
      });

      registerModelPricing(models);
      return models;
    } catch {
      return this.defaultModels;
    }
  }

  override async validateKey(testModel?: string): Promise<{ ok: boolean; error?: string }> {
    // OpenRouter provides /auth/key for fast, zero-token key validation
    try {
      await fetchWithRetry(
        'openrouter',
        `${this.baseUrl}/auth/key`,
        {
          method: 'GET',
          headers: this.headers(),
        },
        { maxRetries: 0 },
      );
      if (testModel) {
        return super.validateKey(testModel);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: classifyUnknownError('openrouter', err).message };
    }
  }
}
