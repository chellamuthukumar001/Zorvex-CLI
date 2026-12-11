import React from 'react';
import { Box, Text } from 'ink';
import { Marked } from 'marked';
import { markedTerminal } from 'marked-terminal';
import type { TodoItem } from '../tools/todo.js';
import type { Theme } from './themes/types.js';

export interface UiChatEntry {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'system' | 'error';
  text: string;
  thinking?: string;
  toolName?: string;
  toolOk?: boolean;
}

const terminalRenderer = new Marked(
  markedTerminal(
    {
      reflowText: false,
      showSectionPrefix: false,
      tab: 2,
    },
    { ignoreIllegals: true },
  ),
);

export function renderMarkdownForTerminal(md: string): string {
  if (!md) return '';
  try {
    const rendered = terminalRenderer.parse(md);
    if (typeof rendered === 'string') {
      return rendered.trimEnd();
    }
    return md;
  } catch {
    return md;
  }
}

interface ChatProps {
  entries: UiChatEntry[];
  streamingText: string;
  streamingThinking: string;
  todos: TodoItem[];
  theme: Theme;
  scrollOffset: number;
  maxVisibleEntries?: number;
}

export const ChatView: React.FC<ChatProps> = ({
  entries,
  streamingText,
  streamingThinking,
  todos,
  theme,
  scrollOffset,
  maxVisibleEntries = 18,
}) => {
  const endIdx = Math.max(0, entries.length - scrollOffset);
  const startIdx = Math.max(0, endIdx - maxVisibleEntries);
  const visible = entries.slice(startIdx, endIdx);

  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1}>
      {startIdx > 0 && (
        <Text color={theme.muted}>
          ↑ {startIdx} earlier item(s) above (PgUp / Ctrl+U to scroll)
        </Text>
      )}

      {visible.map((entry) => {
        if (entry.kind === 'user') {
          return (
            <Box key={entry.id} flexDirection="column" marginTop={1}>
              <Text color={theme.primary} bold>
                ❯ You
              </Text>
              <Text color={theme.text}>{entry.text}</Text>
            </Box>
          );
        }

        if (entry.kind === 'assistant') {
          return (
            <Box key={entry.id} flexDirection="column" marginTop={1}>
              <Text color={theme.accent} bold>
                ◆ Zorvex
              </Text>
              {entry.thinking && (
                <Text color={theme.muted} italic>
                  [thought] {entry.thinking.slice(0, 220)}
                  {entry.thinking.length > 220 ? '…' : ''}
                </Text>
              )}
              <Text>{renderMarkdownForTerminal(entry.text)}</Text>
            </Box>
          );
        }

        if (entry.kind === 'tool') {
          return (
            <Box key={entry.id} marginLeft={2}>
              <Text color={entry.toolOk ? theme.success : theme.error}>
                {entry.toolOk ? '✓' : '✗'} {entry.toolName}
              </Text>
              <Text color={theme.muted}> — {entry.text.slice(0, 140)}</Text>
            </Box>
          );
        }

        if (entry.kind === 'error') {
          return (
            <Box key={entry.id} marginTop={1}>
              <Text color={theme.error}>✖ {entry.text}</Text>
            </Box>
          );
        }

        return (
          <Box key={entry.id} marginTop={1}>
            <Text color={theme.secondary}>ℹ {entry.text}</Text>
          </Box>
        );
      })}

      {(streamingThinking || streamingText) && (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.accent} bold>
            ◆ Zorvex
          </Text>
          {streamingThinking && (
            <Text color={theme.muted} italic>
              [thinking] {streamingThinking.slice(-240)}
            </Text>
          )}
          {streamingText && <Text color={theme.text}>{streamingText}</Text>}
        </Box>
      )}

      {scrollOffset > 0 && (
        <Text color={theme.muted}>
          ↓ {scrollOffset} newer item(s) below (PgDn / Ctrl+D to scroll)
        </Text>
      )}

      {todos.length > 0 && (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={theme.border}
          paddingX={1}
          marginTop={1}
        >
          <Text color={theme.secondary} bold>
            Tasks
          </Text>
          {todos.map((t) => (
            <Text
              key={t.id}
              color={
                t.status === 'completed'
                  ? theme.success
                  : t.status === 'in_progress'
                    ? theme.primary
                    : theme.muted
              }
            >
              {t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]'}{' '}
              {t.content}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
};
