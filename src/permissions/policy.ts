import { createTwoFilesPatch } from 'diff';
import type { PermissionMode } from '../config/settings.js';
import { checkDangerousCommand, isCommandAllowed, isCommandDenied } from './rules.js';

export type ApprovalActionType = 'edit' | 'write' | 'command' | 'git_commit';

export interface ApprovalRequest {
  action: ApprovalActionType;
  title: string;
  detail: string;
  diff?: string;
  filePath?: string;
  command?: string;
  dangerousReason?: string;
  suggestedAllowPattern?: string;
}

export type ApprovalDecision =
  | { approved: true; alwaysAllowPattern?: string; persistAlwaysAllow?: boolean }
  | { approved: false; reason?: string };

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export function buildUnifiedDiff(filePath: string, oldContent: string, newContent: string): string {
  return createTwoFilesPatch(`a/${filePath}`, `b/${filePath}`, oldContent, newContent, '', '', {
    context: 3,
  });
}

export class PermissionManager {
  private mode: PermissionMode;
  private allowedPatterns: string[];
  private deniedPatterns: string[];
  private handler?: ApprovalHandler;
  private onPersistPattern?: (pattern: string) => Promise<void> | void;

  constructor(opts: {
    mode: PermissionMode;
    allowedPatterns?: string[];
    deniedPatterns?: string[];
    handler?: ApprovalHandler;
    onPersistPattern?: (pattern: string) => Promise<void> | void;
  }) {
    this.mode = opts.mode;
    this.allowedPatterns = [...(opts.allowedPatterns ?? [])];
    this.deniedPatterns = [...(opts.deniedPatterns ?? [])];
    this.handler = opts.handler;
    this.onPersistPattern = opts.onPersistPattern;
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  setHandler(handler: ApprovalHandler): void {
    this.handler = handler;
  }

  getAllowedPatterns(): string[] {
    return [...this.allowedPatterns];
  }

  getDeniedPatterns(): string[] {
    return [...this.deniedPatterns];
  }

  addAllowedPattern(pattern: string): void {
    if (!this.allowedPatterns.includes(pattern)) {
      this.allowedPatterns.push(pattern);
    }
  }

  async checkAndApprove(req: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.mode === 'plan') {
      return {
        approved: false,
        reason: `Blocked in plan (read-only) mode: ${req.title}`,
      };
    }

    if (req.action === 'command' && req.command) {
      const deniedBy = isCommandDenied(req.command, this.deniedPatterns);
      if (deniedBy) {
        return {
          approved: false,
          reason: `Command blocked by denied pattern "${deniedBy}".`,
        };
      }

      const danger = checkDangerousCommand(req.command);
      if (danger.dangerous) {
        req.dangerousReason = danger.reason;
        // Dangerous commands ALWAYS require explicit approval even in auto/acceptEdits unless user explicitly approves
        if (!this.handler) {
          return {
            approved: false,
            reason: `Dangerous command blocked without interactive approval: ${danger.reason}`,
          };
        }
        return this.promptUser(req);
      }

      if (isCommandAllowed(req.command, this.allowedPatterns)) {
        return { approved: true };
      }

      if (this.mode === 'auto') {
        return { approved: true };
      }

      return this.promptUser(req);
    }

    // File edits / writes / git commit
    if (req.action === 'edit' || req.action === 'write') {
      if (this.mode === 'auto' || this.mode === 'acceptEdits') {
        return { approved: true };
      }
      if (req.filePath && isCommandAllowed(`edit:${req.filePath}`, this.allowedPatterns)) {
        return { approved: true };
      }
      return this.promptUser(req);
    }

    if (req.action === 'git_commit') {
      if (this.mode === 'auto') {
        return { approved: true };
      }
      return this.promptUser(req);
    }

    return this.promptUser(req);
  }

  private async promptUser(req: ApprovalRequest): Promise<ApprovalDecision> {
    if (!this.handler) {
      return {
        approved: false,
        reason: `Approval required for "${req.title}" (no interactive handler available; use --auto or --accept-edits in headless mode).`,
      };
    }

    const decision = await this.handler(req);
    if (decision.approved && decision.alwaysAllowPattern) {
      this.addAllowedPattern(decision.alwaysAllowPattern);
      if (decision.persistAlwaysAllow && this.onPersistPattern) {
        await this.onPersistPattern(decision.alwaysAllowPattern);
      }
    }
    return decision;
  }
}
