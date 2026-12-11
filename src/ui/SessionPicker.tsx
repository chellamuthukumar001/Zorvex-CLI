import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { SavedSession } from '../sessions/store.js';
import type { Theme } from './themes/types.js';

interface SessionPickerProps {
  sessions: SavedSession[];
  theme: Theme;
  onSelect: (session: SavedSession) => void;
  onCancel: () => void;
}

export const SessionPicker: React.FC<SessionPickerProps> = ({
  sessions,
  theme,
  onSelect,
  onCancel,
}) => {
  const [idx, setIdx] = useState(0);
  const visible = sessions.slice(0, 15);

  useInput((_input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (visible.length === 0) return;
    if (key.upArrow) {
      setIdx((i) => (i - 1 + visible.length) % visible.length);
    } else if (key.downArrow) {
      setIdx((i) => (i + 1) % visible.length);
    } else if (key.return) {
      onSelect(visible[idx]!);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.primary} padding={1}>
      <Text color={theme.primary} bold>
        Resume Session (↑/↓, Enter to resume, Esc for new session):
      </Text>
      {visible.length === 0 ? (
        <Text color={theme.muted}>No saved sessions found in this project.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {visible.map((s, i) => {
            const active = i === idx;
            return (
              <Box key={s.id} gap={1}>
                <Text color={active ? theme.primary : theme.muted} bold={active}>
                  {active ? '❯' : ' '} {s.title}
                </Text>
                <Text color={theme.muted}>
                  ({s.messages.length} msgs · {s.updatedAt.slice(0, 16).replace('T', ' ')})
                </Text>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
};
