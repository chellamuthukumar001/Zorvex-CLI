import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { AgentSpinnerState } from '../agent/loop.js';
import type { AgentMode, PermissionMode } from '../config/settings.js';
import { formatCostUsd } from '../providers/pricing.js';
import type { ProviderId } from '../providers/types.js';
import type { Theme } from './themes/types.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

interface StatusBarProps {
  theme: Theme;
  agentMode: AgentMode;
  provider?: ProviderId;
  model?: string;
  permissionMode: PermissionMode;
  spinnerState: AgentSpinnerState;
  spinnerDetail?: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  mcpCount?: number;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  theme,
  agentMode,
  provider,
  model,
  permissionMode,
  spinnerState,
  spinnerDetail,
  inputTokens,
  outputTokens,
  costUsd,
  mcpCount = 0,
}) => {
  const [frame, setFrame] = useState(0);
  const isBusy =
    spinnerState === 'thinking' || spinnerState === 'streaming' || spinnerState === 'running_tool';

  useEffect(() => {
    if (!isBusy) return;
    const timer = setInterval(() => {
      setFrame((f) => (f + 1) % SPINNER_FRAMES.length);
    }, 90);
    return () => clearInterval(timer);
  }, [isBusy]);

  const spinnerGlyph = isBusy
    ? SPINNER_FRAMES[frame]
    : spinnerState === 'error'
      ? '✖'
      : spinnerState === 'done'
        ? '✔'
        : '●';

  const spinnerColor = isBusy
    ? theme.primary
    : spinnerState === 'error'
      ? theme.error
      : spinnerState === 'done'
        ? theme.success
        : theme.muted;

  const totalTokens = inputTokens + outputTokens;

  return (
    <Box
      borderStyle="round"
      borderColor={theme.border}
      paddingX={1}
      justifyContent="space-between"
      flexWrap="wrap"
    >
      <Box gap={1}>
        <Text color={spinnerColor}>{spinnerGlyph}</Text>
        <Text color={agentMode === 'plan' ? theme.warning : theme.primary} bold>
          [{agentMode.toUpperCase()}]
        </Text>
        <Text color={theme.muted}>(Tab)</Text>
        <Text color={theme.text}>
          {provider ?? 'unconfigured'}/{model ?? 'no-model'}
        </Text>
        {spinnerDetail && isBusy && <Text color={theme.secondary}>· {spinnerDetail}</Text>}
      </Box>

      <Box gap={2}>
        {mcpCount > 0 && <Text color={theme.accent}>MCP:{mcpCount}</Text>}
        <Text color={theme.muted}>
          tok:{totalTokens.toLocaleString()} ({formatCostUsd(costUsd)})
        </Text>
        <Text
          color={
            permissionMode === 'auto'
              ? theme.error
              : permissionMode === 'plan'
                ? theme.warning
                : theme.success
          }
          bold={permissionMode === 'auto'}
        >
          perm:{permissionMode === 'auto' ? 'AUTO ⚠' : permissionMode}
        </Text>
      </Box>
    </Box>
  );
};
