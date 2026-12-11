import React from 'react';
import { Box, Text, useStdout } from 'ink';
import type { DiffStyle } from '../config/settings.js';
import type { Theme } from './themes/types.js';

interface DiffProps {
  patch: string;
  theme: Theme;
  diffStyle?: DiffStyle;
  maxLines?: number;
}

interface SideRow {
  left: string;
  leftType: 'ctx' | 'del' | 'meta' | 'empty';
  right: string;
  rightType: 'ctx' | 'add' | 'meta' | 'empty';
}

function buildSideBySideRows(lines: string[]): SideRow[] {
  const rows: SideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (
      line.startsWith('===') ||
      line.startsWith('---') ||
      line.startsWith('+++') ||
      line.startsWith('@@')
    ) {
      rows.push({ left: line, leftType: 'meta', right: '', rightType: 'meta' });
      i += 1;
      continue;
    }

    if (line.startsWith('-')) {
      const dels: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('-')) {
        dels.push(lines[i]!.slice(1));
        i += 1;
      }
      const adds: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('+')) {
        adds.push(lines[i]!.slice(1));
        i += 1;
      }
      const maxLen = Math.max(dels.length, adds.length);
      for (let j = 0; j < maxLen; j++) {
        rows.push({
          left: dels[j] !== undefined ? `- ${dels[j]}` : '',
          leftType: dels[j] !== undefined ? 'del' : 'empty',
          right: adds[j] !== undefined ? `+ ${adds[j]}` : '',
          rightType: adds[j] !== undefined ? 'add' : 'empty',
        });
      }
      continue;
    }

    if (line.startsWith('+')) {
      rows.push({
        left: '',
        leftType: 'empty',
        right: `+ ${line.slice(1)}`,
        rightType: 'add',
      });
      i += 1;
      continue;
    }

    const ctxText = line.startsWith(' ') ? line.slice(1) : line;
    rows.push({
      left: `  ${ctxText}`,
      leftType: 'ctx',
      right: `  ${ctxText}`,
      rightType: 'ctx',
    });
    i += 1;
  }
  return rows;
}

function padOrClip(str: string, width: number): string {
  if (width <= 2) return str.slice(0, width);
  if (str.length > width) return str.slice(0, width - 1) + '…';
  return str.padEnd(width, ' ');
}

export const DiffView: React.FC<DiffProps> = ({
  patch,
  theme,
  diffStyle = 'auto',
  maxLines = 40,
}) => {
  const { stdout } = useStdout();
  const cols = stdout?.columns ?? 100;
  const rawLines = patch.split(/\r?\n/).filter((l) => l.length > 0);
  const clipped = rawLines.slice(0, maxLines);
  const hiddenCount = Math.max(0, rawLines.length - clipped.length);

  const useSideBySide = diffStyle === 'side-by-side' || (diffStyle === 'auto' && cols >= 112);

  if (useSideBySide) {
    const colWidth = Math.max(24, Math.floor((cols - 8) / 2));
    const rows = buildSideBySideRows(clipped);
    return (
      <Box flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
        {rows.map((r, idx) => {
          if (r.leftType === 'meta') {
            return (
              <Text key={idx} color={theme.diffMeta} bold>
                {r.left}
              </Text>
            );
          }
          const leftColor = r.leftType === 'del' ? theme.diffRemove : theme.muted;
          const rightColor = r.rightType === 'add' ? theme.diffAdd : theme.muted;
          return (
            <Box key={idx}>
              <Text color={leftColor}>{padOrClip(r.left, colWidth)}</Text>
              <Text color={theme.border}> │ </Text>
              <Text color={rightColor}>{padOrClip(r.right, colWidth)}</Text>
            </Box>
          );
        })}
        {hiddenCount > 0 && <Text color={theme.muted}>... ({hiddenCount} more diff lines)</Text>}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
      {clipped.map((line, idx) => {
        let color = theme.text;
        if (line.startsWith('+') && !line.startsWith('+++')) color = theme.diffAdd;
        else if (line.startsWith('-') && !line.startsWith('---')) color = theme.diffRemove;
        else if (line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')) {
          color = theme.diffMeta;
        }
        return (
          <Text key={idx} color={color}>
            {line}
          </Text>
        );
      })}
      {hiddenCount > 0 && <Text color={theme.muted}>... ({hiddenCount} more diff lines)</Text>}
    </Box>
  );
};
