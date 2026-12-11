import React from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import type { Theme } from './themes/types.js';

const SLASH_HINTS = [
  '/help',
  '/model',
  '/agent',
  '/clear',
  '/compact',
  '/cost',
  '/init',
  '/memory',
  '/undo',
  '/theme',
  '/exit',
];

interface InputBoxProps {
  value: string;
  onChange: (val: string) => void;
  onSubmit: (val: string) => void;
  disabled?: boolean;
  theme: Theme;
  placeholder?: string;
}

export const InputBox: React.FC<InputBoxProps> = ({
  value,
  onChange,
  onSubmit,
  disabled = false,
  theme,
  placeholder = 'Ask Zorvex to build, debug, or inspect... (@file to attach, /help for commands)',
}) => {
  const matchingHints = value.startsWith('/')
    ? SLASH_HINTS.filter((cmd) => cmd.startsWith(value.split(/\s+/)[0] ?? '/'))
    : [];

  return (
    <Box flexDirection="column">
      {matchingHints.length > 0 && (
        <Box paddingX={1} gap={1} flexWrap="wrap">
          {matchingHints.map((h) => (
            <Text key={h} color={theme.secondary}>
              {h}
            </Text>
          ))}
        </Box>
      )}
      <Box borderStyle="round" borderColor={disabled ? theme.muted : theme.primary} paddingX={1}>
        <Text color={disabled ? theme.muted : theme.primary} bold>
          ❯{' '}
        </Text>
        {disabled ? (
          <Text color={theme.muted}>Running... (Esc or Ctrl+C to cancel)</Text>
        ) : (
          <TextInput
            value={value}
            onChange={onChange}
            onSubmit={onSubmit}
            placeholder={placeholder}
          />
        )}
      </Box>
    </Box>
  );
};
