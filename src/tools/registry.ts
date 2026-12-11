import type { AgentMode } from '../config/settings.js';
import type { ToolDefinition } from '../providers/types.js';
import { editFileTool, writeFileTool } from './edit.js';
import { listDirTool, readFileTool } from './fs.js';
import { gitCommitTool, gitDiffTool, gitStatusTool } from './git.js';
import { memoryTool } from './memory.js';
import { globTool, grepTool } from './search.js';
import { runCommandTool } from './shell.js';
import { todoTool } from './todo.js';
import type { Tool } from './types.js';
import { webFetchTool } from './web.js';

export const BUILTIN_TOOLS: Tool[] = [
  listDirTool,
  readFileTool,
  writeFileTool,
  editFileTool,
  globTool,
  grepTool,
  runCommandTool,
  gitStatusTool,
  gitDiffTool,
  gitCommitTool,
  webFetchTool,
  todoTool,
  memoryTool,
];

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(extraTools: Tool[] = []) {
    for (const t of BUILTIN_TOOLS) {
      this.tools.set(t.definition.name, t);
    }
    for (const t of extraTools) {
      this.tools.set(t.definition.name, t);
    }
  }

  register(tool: Tool): void {
    this.tools.set(tool.definition.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  getToolsForMode(mode: AgentMode): Tool[] {
    const all = Array.from(this.tools.values());
    if (mode === 'plan') {
      return all.filter((t) => t.readOnly);
    }
    return all;
  }

  getDefinitionsForMode(mode: AgentMode): ToolDefinition[] {
    return this.getToolsForMode(mode).map((t) => t.definition);
  }
}
