import type { ToolDefinition } from '../providers/types.js';
import type { PermissionManager } from '../permissions/policy.js';
import type { TodoItem } from './todo.js';

export interface UndoSnapshot {
  id: string;
  timestamp: number;
  description: string;
  files: Array<{
    filePath: string;
    existedBefore: boolean;
    previousContent: string | null;
  }>;
}

export interface ToolExecutionContext {
  projectRoot: string;
  permissions: PermissionManager;
  signal?: AbortSignal;
  onOutputChunk?: (chunk: string) => void;
  recordUndoSnapshot: (snapshot: UndoSnapshot) => void;
  todos: TodoItem[];
  onTodosChange?: (todos: TodoItem[]) => void;
  allowSensitiveFiles?: boolean;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  metadata?: Record<string, unknown>;
}

export interface Tool {
  definition: ToolDefinition;
  readOnly: boolean;
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolResult>;
}
