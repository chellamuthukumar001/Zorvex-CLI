import React from 'react';
import { Box, Text, useInput } from 'ink';
import type { DiffStyle } from '../config/settings.js';
import type { ApprovalDecision, ApprovalRequest } from '../permissions/policy.js';
import { DiffView } from './Diff.js';
import type { Theme } from './themes/types.js';

interface ApprovalPromptProps {
  request: ApprovalRequest;
  theme: Theme;
  diffStyle: DiffStyle;
  onResolve: (decision: ApprovalDecision) => void;
}

export const ApprovalPrompt: React.FC<ApprovalPromptProps> = ({
  request,
  theme,
  diffStyle,
  onResolve,
}) => {
  useInput((input, key) => {
    const ch = input.toLowerCase();
    if (ch === 'y' || key.return) {
      onResolve({ approved: true });
    } else if (ch === 'a') {
      onResolve({
        approved: true,
        alwaysAllowPattern: request.suggestedAllowPattern,
        persistAlwaysAllow: true,
      });
    } else if (ch === 'n' || key.escape) {
      onResolve({ approved: false, reason: 'Denied by user.' });
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={request.dangerousReason ? theme.error : theme.warning}
      padding={1}
      marginY={1}
    >
      <Text color={request.dangerousReason ? theme.error : theme.warning} bold>
        {request.dangerousReason ? '⚠ DANGEROUS ACTION APPROVAL REQUIRED' : 'Approval Required'}:{' '}
        {request.title}
      </Text>

      {request.dangerousReason && <Text color={theme.error}>Risk: {request.dangerousReason}</Text>}

      <Text color={theme.muted}>{request.detail}</Text>

      {request.diff && (
        <Box marginTop={1}>
          <DiffView patch={request.diff} theme={theme} diffStyle={diffStyle} maxLines={30} />
        </Box>
      )}

      <Box marginTop={1} gap={2}>
        <Text color={theme.success} bold>
          [y / Enter] Approve once
        </Text>
        {request.suggestedAllowPattern && !request.dangerousReason && (
          <Text color={theme.primary} bold>
            [a] Always allow ({request.suggestedAllowPattern})
          </Text>
        )}
        <Text color={theme.error} bold>
          [n / Esc] Deny
        </Text>
      </Box>
    </Box>
  );
};
