import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { maskApiKey } from '../config/keys.js';
import { saveOnboardingResult, validateAndFetchModels } from '../config/onboarding.js';
import { ALL_PROVIDERS } from '../providers/registry.js';
import { defaultModelsForProvider } from '../providers/pricing.js';
import type { ModelInfo, ProviderId } from '../providers/types.js';
import { ZORVEX_ASCII_LOGO } from './logo.js';
import type { Theme } from './themes/types.js';

interface OnboardingProps {
  theme: Theme;
  onComplete: (result: {
    provider: ProviderId;
    model: string;
    apiKey: string;
    customBaseUrl?: string;
    customName?: string;
  }) => void;
  onCancel?: () => void;
}

type Step =
  'provider' | 'custom_url' | 'custom_model' | 'api_key' | 'validating' | 'model' | 'saving';

export const Onboarding: React.FC<OnboardingProps> = ({ theme, onComplete, onCancel }) => {
  const [step, setStep] = useState<Step>('provider');
  const [providerIdx, setProviderIdx] = useState(0);
  const [provider, setProvider] = useState<ProviderId>('openrouter');

  const [customBaseUrl, setCustomBaseUrl] = useState('https://api.openai.com/v1');
  const [customModel, setCustomModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | undefined>();

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelFilter, setModelFilter] = useState('');
  const [modelIdx, setModelIdx] = useState(0);

  const filteredModels = models.filter((m) => {
    if (!modelFilter.trim()) return true;
    const q = modelFilter.toLowerCase();
    return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
  });
  const visibleModels = filteredModels.slice(0, 10);

  useInput((_input, key) => {
    if (key.escape && onCancel) {
      onCancel();
      return;
    }

    if (step === 'provider') {
      if (key.upArrow) {
        setProviderIdx((i) => (i - 1 + ALL_PROVIDERS.length) % ALL_PROVIDERS.length);
      } else if (key.downArrow) {
        setProviderIdx((i) => (i + 1) % ALL_PROVIDERS.length);
      } else if (key.return) {
        const chosen = ALL_PROVIDERS[providerIdx]!;
        setProvider(chosen.id);
        setError(undefined);
        if (chosen.id === 'custom') {
          setStep('custom_url');
        } else {
          setStep('api_key');
        }
      }
      return;
    }

    if (step === 'model' && visibleModels.length > 0) {
      if (key.upArrow) {
        setModelIdx((i) => (i - 1 + visibleModels.length) % visibleModels.length);
      } else if (key.downArrow) {
        setModelIdx((i) => (i + 1) % visibleModels.length);
      }
    }
  });

  const handleValidateKey = async (enteredKey: string) => {
    const cleanedKey = enteredKey.trim();
    if (!cleanedKey && provider !== 'custom') {
      setError('API key cannot be empty.');
      return;
    }

    setError(undefined);
    setStep('validating');

    const res = await validateAndFetchModels({
      provider,
      apiKey: cleanedKey,
      customBaseUrl: provider === 'custom' ? customBaseUrl : undefined,
      customModel: provider === 'custom' ? customModel : undefined,
    });

    if (!res.ok) {
      setError(res.error ?? 'Validation failed.');
      setStep('api_key');
      return;
    }

    const list = res.models.length > 0 ? res.models : defaultModelsForProvider(provider);

    if (provider === 'custom' && customModel.trim()) {
      await finishSetup(customModel.trim(), cleanedKey);
      return;
    }

    setModels(list);
    setModelIdx(0);
    setModelFilter('');
    setStep('model');
  };

  const finishSetup = async (selectedModel: string, cleanedKey = apiKey.trim()) => {
    setStep('saving');
    try {
      await saveOnboardingResult({
        provider,
        apiKey: cleanedKey,
        model: selectedModel,
        customBaseUrl: provider === 'custom' ? customBaseUrl : undefined,
      });
      onComplete({
        provider,
        model: selectedModel,
        apiKey: cleanedKey,
        customBaseUrl: provider === 'custom' ? customBaseUrl : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStep('model');
    }
  };

  return (
    <Box flexDirection="column" padding={1}>
      <Box gap={2} marginBottom={1}>
        <Text color={theme.primary} bold>
          {ZORVEX_ASCII_LOGO}
        </Text>
        <Box flexDirection="column" justifyContent="center">
          <Text color={theme.primary} bold>
            Welcome to Zorvex
          </Text>
          <Text color={theme.text}>Terminal-native AI coding agent · Bring your own API key</Text>
          <Text color={theme.muted}>
            Keys are stored locally (OS keychain or 0600 file) and never logged.
          </Text>
        </Box>
      </Box>

      {error && (
        <Box borderStyle="round" borderColor={theme.error} paddingX={1} marginBottom={1}>
          <Text color={theme.error}>{error}</Text>
        </Box>
      )}

      {step === 'provider' && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.border} padding={1}>
          <Text color={theme.secondary} bold>
            Step 1/3 · Choose a provider (↑/↓ and Enter):
          </Text>
          <Box flexDirection="column" marginTop={1}>
            {ALL_PROVIDERS.map((p, idx) => {
              const selected = idx === providerIdx;
              return (
                <Box key={p.id} gap={1}>
                  <Text color={selected ? theme.primary : theme.muted} bold={selected}>
                    {selected ? '❯' : ' '} {p.label}
                  </Text>
                  <Text color={theme.muted}>— {p.description}</Text>
                </Box>
              );
            })}
          </Box>
        </Box>
      )}

      {step === 'custom_url' && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.border} padding={1}>
          <Text color={theme.secondary} bold>
            Custom OpenAI-Compatible · Base URL:
          </Text>
          <Text color={theme.muted}>
            Examples: https://openrouter.ai/api/v1, http://localhost:11434/v1
          </Text>
          <Box marginTop={1}>
            <Text color={theme.primary}>❯ </Text>
            <TextInput
              value={customBaseUrl}
              onChange={setCustomBaseUrl}
              onSubmit={(val) => {
                if (!val.trim()) {
                  setError('Base URL is required.');
                  return;
                }
                setCustomBaseUrl(val.trim());
                setError(undefined);
                setStep('custom_model');
              }}
            />
          </Box>
        </Box>
      )}

      {step === 'custom_model' && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.border} padding={1}>
          <Text color={theme.secondary} bold>
            Custom OpenAI-Compatible · Model Name:
          </Text>
          <Text color={theme.muted}>
            Leave empty to pick from /models after connecting, or enter model ID:
          </Text>
          <Box marginTop={1}>
            <Text color={theme.primary}>❯ </Text>
            <TextInput
              value={customModel}
              onChange={setCustomModel}
              onSubmit={(val) => {
                setCustomModel(val.trim());
                setStep('api_key');
              }}
            />
          </Box>
        </Box>
      )}

      {step === 'api_key' && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.border} padding={1}>
          <Text color={theme.secondary} bold>
            Step 2/3 · Paste {provider} API key (hidden input):
          </Text>
          <Text color={theme.muted}>Press Enter to validate key and fetch available models.</Text>
          <Box marginTop={1}>
            <Text color={theme.primary}>❯ </Text>
            <TextInput value={apiKey} onChange={setApiKey} mask="*" onSubmit={handleValidateKey} />
          </Box>
        </Box>
      )}

      {step === 'validating' && (
        <Box borderStyle="round" borderColor={theme.primary} padding={1}>
          <Text color={theme.primary}>
            Validating key ({maskApiKey(apiKey)}) and fetching models from {provider}...
          </Text>
        </Box>
      )}

      {step === 'model' && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.border} padding={1}>
          <Text color={theme.secondary} bold>
            Step 3/3 · Pick default model ({filteredModels.length} available):
          </Text>
          <Text color={theme.muted}>
            Type to filter (e.g. "coder", "claude", "deepseek", "free"), use ↑/↓, press Enter:
          </Text>
          <Box marginTop={1}>
            <Text color={theme.primary}>Filter❯ </Text>
            <TextInput
              value={modelFilter}
              onChange={(val) => {
                setModelFilter(val);
                setModelIdx(0);
              }}
              onSubmit={() => {
                const picked = visibleModels[modelIdx] ?? visibleModels[0];
                if (picked) {
                  void finishSetup(picked.id);
                } else if (modelFilter.trim()) {
                  void finishSetup(modelFilter.trim());
                }
              }}
            />
          </Box>
          <Box flexDirection="column" marginTop={1}>
            {visibleModels.map((m, idx) => {
              const selected = idx === modelIdx;
              return (
                <Text key={m.id} color={selected ? theme.primary : theme.text} bold={selected}>
                  {selected ? '❯' : ' '} {m.id}
                  {m.contextWindow ? ` (${Math.round(m.contextWindow / 1000)}k ctx)` : ''}
                </Text>
              );
            })}
            {visibleModels.length === 0 && (
              <Text color={theme.muted}>
                No matches — press Enter to use "{modelFilter}" directly.
              </Text>
            )}
          </Box>
        </Box>
      )}

      {step === 'saving' && (
        <Box borderStyle="round" borderColor={theme.success} padding={1}>
          <Text color={theme.success}>Saving configuration...</Text>
        </Box>
      )}
    </Box>
  );
};
