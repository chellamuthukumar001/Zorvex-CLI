import type { ModelInfo, ProviderId, Usage } from './types.js';

export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
  contextWindow: number;
}

const KNOWN_MODEL_PRICING: Array<[RegExp, ModelPricing]> = [
  [
    /claude-sonnet-4|claude-3-7-sonnet|claude-3\.5-sonnet/i,
    { inputPer1M: 3, outputPer1M: 15, contextWindow: 200_000 },
  ],
  [/claude-opus-4|claude-3-opus/i, { inputPer1M: 15, outputPer1M: 75, contextWindow: 200_000 }],
  [/claude-haiku|claude-3-5-haiku/i, { inputPer1M: 0.8, outputPer1M: 4, contextWindow: 200_000 }],
  [/gpt-4\.1-mini/i, { inputPer1M: 0.4, outputPer1M: 1.6, contextWindow: 1_000_000 }],
  [/gpt-4\.1-nano/i, { inputPer1M: 0.1, outputPer1M: 0.4, contextWindow: 1_000_000 }],
  [/gpt-4\.1/i, { inputPer1M: 2, outputPer1M: 8, contextWindow: 1_000_000 }],
  [/gpt-4o-mini/i, { inputPer1M: 0.15, outputPer1M: 0.6, contextWindow: 128_000 }],
  [/gpt-4o/i, { inputPer1M: 2.5, outputPer1M: 10, contextWindow: 128_000 }],
  [/o3-mini|o4-mini/i, { inputPer1M: 1.1, outputPer1M: 4.4, contextWindow: 200_000 }],
  [/o3\b/i, { inputPer1M: 2, outputPer1M: 8, contextWindow: 200_000 }],
  [/gemini-2\.5-pro/i, { inputPer1M: 1.25, outputPer1M: 10, contextWindow: 1_000_000 }],
  [
    /gemini-2\.5-flash|gemini-2\.0-flash/i,
    { inputPer1M: 0.15, outputPer1M: 0.6, contextWindow: 1_000_000 },
  ],
  [/deepseek/i, { inputPer1M: 0.27, outputPer1M: 1.1, contextWindow: 128_000 }],
  [/qwen.*coder/i, { inputPer1M: 0.2, outputPer1M: 0.8, contextWindow: 128_000 }],
  [/:free$/i, { inputPer1M: 0, outputPer1M: 0, contextWindow: 128_000 }],
];

const dynamicPricing = new Map<string, ModelPricing>();

export function registerModelPricing(models: ModelInfo[]): void {
  for (const m of models) {
    if (m.inputCostPer1M !== undefined && m.outputCostPer1M !== undefined) {
      dynamicPricing.set(m.id, {
        inputPer1M: m.inputCostPer1M,
        outputPer1M: m.outputCostPer1M,
        contextWindow: m.contextWindow || 128_000,
      });
    }
  }
}

export function getModelPricing(model: string): ModelPricing {
  const dyn = dynamicPricing.get(model);
  if (dyn) return dyn;
  for (const [pattern, pricing] of KNOWN_MODEL_PRICING) {
    if (pattern.test(model)) return pricing;
  }
  return { inputPer1M: 0, outputPer1M: 0, contextWindow: 128_000 };
}

export function estimateCostUsd(model: string, usage: Usage): number {
  const p = getModelPricing(model);
  const inputCost = (usage.inputTokens / 1_000_000) * p.inputPer1M;
  const outputCost = (usage.outputTokens / 1_000_000) * p.outputPer1M;
  return inputCost + outputCost;
}

export function formatCostUsd(usd: number): string {
  if (usd <= 0) return '$0.0000';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export function defaultModelsForProvider(provider: ProviderId): ModelInfo[] {
  switch (provider) {
    case 'anthropic':
      return [
        {
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4',
          provider: 'anthropic',
          contextWindow: 200_000,
          supportsVision: true,
          inputCostPer1M: 3,
          outputCostPer1M: 15,
        },
        {
          id: 'claude-3-7-sonnet-20250219',
          name: 'Claude 3.7 Sonnet',
          provider: 'anthropic',
          contextWindow: 200_000,
          supportsVision: true,
          inputCostPer1M: 3,
          outputCostPer1M: 15,
        },
        {
          id: 'claude-3-5-haiku-20241022',
          name: 'Claude 3.5 Haiku',
          provider: 'anthropic',
          contextWindow: 200_000,
          supportsVision: true,
          inputCostPer1M: 0.8,
          outputCostPer1M: 4,
        },
      ];
    case 'openai':
      return [
        {
          id: 'gpt-4.1',
          name: 'GPT-4.1',
          provider: 'openai',
          contextWindow: 1_000_000,
          supportsVision: true,
          inputCostPer1M: 2,
          outputCostPer1M: 8,
        },
        {
          id: 'gpt-4.1-mini',
          name: 'GPT-4.1 mini',
          provider: 'openai',
          contextWindow: 1_000_000,
          supportsVision: true,
          inputCostPer1M: 0.4,
          outputCostPer1M: 1.6,
        },
        {
          id: 'o4-mini',
          name: 'o4-mini',
          provider: 'openai',
          contextWindow: 200_000,
          supportsVision: true,
          inputCostPer1M: 1.1,
          outputCostPer1M: 4.4,
        },
      ];
    case 'gemini':
      return [
        {
          id: 'gemini-2.5-pro',
          name: 'Gemini 2.5 Pro',
          provider: 'gemini',
          contextWindow: 1_000_000,
          supportsVision: true,
          inputCostPer1M: 1.25,
          outputCostPer1M: 10,
        },
        {
          id: 'gemini-2.5-flash',
          name: 'Gemini 2.5 Flash',
          provider: 'gemini',
          contextWindow: 1_000_000,
          supportsVision: true,
          inputCostPer1M: 0.15,
          outputCostPer1M: 0.6,
        },
      ];
    case 'openrouter':
      return [
        {
          id: 'anthropic/claude-sonnet-4',
          name: 'Claude Sonnet 4 (OpenRouter)',
          provider: 'openrouter',
          contextWindow: 200_000,
          supportsVision: true,
          inputCostPer1M: 3,
          outputCostPer1M: 15,
        },
        {
          id: 'qwen/qwen3-coder',
          name: 'Qwen3 Coder (OpenRouter)',
          provider: 'openrouter',
          contextWindow: 128_000,
          supportsVision: false,
        },
        {
          id: 'deepseek/deepseek-chat-v3-0324',
          name: 'DeepSeek V3 (OpenRouter)',
          provider: 'openrouter',
          contextWindow: 128_000,
          supportsVision: false,
        },
        {
          id: 'google/gemini-2.5-flash',
          name: 'Gemini 2.5 Flash (OpenRouter)',
          provider: 'openrouter',
          contextWindow: 1_000_000,
          supportsVision: true,
        },
      ];
    case 'custom':
      return [];
  }
}
