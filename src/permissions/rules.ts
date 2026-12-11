export interface DangerCheckResult {
  dangerous: boolean;
  reason?: string;
}

const DANGEROUS_COMMAND_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)*(\/|~|\$HOME|C:\\|\*)\s*($|[;&|])/i,
    reason: 'Destructive recursive delete targeting root, home, or wildcard',
  },
  {
    pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/($|\s)/i,
    reason: 'Destructive rm -rf on root filesystem',
  },
  {
    pattern: /\b(remove-item|rmdir|del)\b.*(\/s\b|-recurse\b).*([cC]:\\|\/|\$env:userprofile)/i,
    reason: 'Destructive recursive Windows delete on system or user root',
  },
  {
    pattern: /\bgit\s+push\b.*(--force|-f)\b.*\b(main|master)\b/i,
    reason: 'Force-pushing to main/master branch',
  },
  {
    pattern: /\bgit\s+push\b.*\b(main|master)\b.*(--force|-f)\b/i,
    reason: 'Force-pushing to main/master branch',
  },
  {
    pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|dash)\b/i,
    reason: 'Piping remote script directly into shell',
  },
  {
    pattern:
      /\b(irm|invoke-restmethod|iwr|invoke-webrequest)\b[^|]*\|\s*(iex|invoke-expression)\b/i,
    reason: 'Piping remote PowerShell script directly into Invoke-Expression',
  },
  {
    pattern: /\b(mkfs(\.[a-z0-9]+)?|dd\s+if=|format\s+[a-z]:)\b/i,
    reason: 'Low-level disk formatting or raw device write',
  },
  {
    pattern: /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/,
    reason: 'Fork bomb detected',
  },
  {
    pattern: /\b(shutdown|reboot|halt|poweroff)\b/i,
    reason: 'System shutdown or reboot command',
  },
  {
    pattern: /\bchmod\s+(-R\s+)?777\s+\/($|\s)/i,
    reason: 'Recursive chmod 777 on root filesystem',
  },
];

export function checkDangerousCommand(command: string): DangerCheckResult {
  const normalized = command.trim();
  for (const rule of DANGEROUS_COMMAND_RULES) {
    if (rule.pattern.test(normalized)) {
      return { dangerous: true, reason: rule.reason };
    }
  }
  return { dangerous: false };
}

/**
 * Matches a command or pattern string against a user-configured glob/prefix pattern.
 * Supports `*` wildcards; if pattern has no `*`, matches exact command or `pattern + " "` prefix.
 */
export function matchCommandPattern(command: string, pattern: string): boolean {
  const cmd = command.trim();
  const pat = pattern.trim();
  if (!pat) return false;

  if (!pat.includes('*')) {
    return cmd === pat || cmd.startsWith(`${pat} `);
  }

  const escaped = pat
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  const regex = new RegExp(`^${escaped}$`, 'i');
  return regex.test(cmd);
}

export function isCommandDenied(command: string, deniedPatterns: string[]): string | undefined {
  for (const pat of deniedPatterns) {
    if (matchCommandPattern(command, pat)) {
      return pat;
    }
  }
  return undefined;
}

export function isCommandAllowed(command: string, allowedPatterns: string[]): boolean {
  return allowedPatterns.some((pat) => matchCommandPattern(command, pat));
}
