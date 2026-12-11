import { OpenAICompatProvider } from './openaiCompat.js';
import type { ModelInfo } from './types.js';

export class CustomProvider extends OpenAICompatProvider {
  constructor(opts: { apiKey: string; baseUrl: string; model: string; name?: string }) {
    const defaultModel: ModelInfo = {
      id: opts.model,
      name: opts.name ? `${opts.model} (${opts.name})` : opts.model,
      provider: 'custom',
      contextWindow: 128_000,
    };
    super({
      id: 'custom',
      label: opts.name || 'Custom OpenAI-Compatible',
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl,
      includeStreamUsage: false,
      defaultModels: opts.model ? [defaultModel] : [],
    });
  }
}
