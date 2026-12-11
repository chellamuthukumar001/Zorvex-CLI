import { OpenAICompatProvider } from './openaiCompat.js';
import { defaultModelsForProvider } from './pricing.js';

export class OpenAIProvider extends OpenAICompatProvider {
  constructor(apiKey: string, baseUrl = 'https://api.openai.com/v1') {
    super({
      id: 'openai',
      label: 'OpenAI',
      apiKey,
      baseUrl,
      includeStreamUsage: true,
      defaultModels: defaultModelsForProvider('openai'),
    });
  }
}
