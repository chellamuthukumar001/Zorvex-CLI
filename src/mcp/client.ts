import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpServerConfig } from '../config/settings.js';
import type { Tool } from '../tools/types.js';

export interface ConnectedMcpServer {
  name: string;
  client: Client;
  tools: Tool[];
  close: () => Promise<void>;
}

export class McpManager {
  private servers: ConnectedMcpServer[] = [];
  private warnings: string[] = [];

  getWarnings(): string[] {
    return [...this.warnings];
  }

  getConnectedServerNames(): string[] {
    return this.servers.map((s) => s.name);
  }

  getTools(): Tool[] {
    return this.servers.flatMap((s) => s.tools);
  }

  async connectAll(configs: Record<string, McpServerConfig>): Promise<void> {
    await this.closeAll();
    this.warnings = [];

    for (const [name, cfg] of Object.entries(configs)) {
      if (cfg.disabled) continue;
      try {
        const connected = await this.connectOne(name, cfg);
        this.servers.push(connected);
      } catch (err) {
        this.warnings.push(
          `MCP server "${name}" failed to connect: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async connectOne(name: string, cfg: McpServerConfig): Promise<ConnectedMcpServer> {
    const client = new Client({ name: 'zorvex', version: '0.1.0' }, { capabilities: {} });

    if (cfg.command) {
      const transport = new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        env: cfg.env ? ({ ...process.env, ...cfg.env } as Record<string, string>) : undefined,
      });
      await client.connect(transport);
    } else if (cfg.url) {
      const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
        requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
      });
      await client.connect(transport);
    } else {
      throw new Error(`Server "${name}" needs either "command" or "url".`);
    }

    const listed = await client.listTools();
    const safeServerName = name.replace(/[^a-zA-Z0-9_-]/g, '_');

    const tools: Tool[] = (listed.tools ?? []).map((mcpTool) => {
      const toolName = `mcp_${safeServerName}_${mcpTool.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      return {
        readOnly: false,
        definition: {
          name: toolName,
          description: `[MCP:${name}] ${mcpTool.description ?? mcpTool.name}`,
          parameters: (mcpTool.inputSchema as Record<string, unknown>) ?? {
            type: 'object',
            properties: {},
          },
        },
        async execute(args, ctx) {
          if (ctx.permissions.getMode() === 'plan') {
            return {
              ok: false,
              output: `MCP tool "${toolName}" is disabled in plan (read-only) mode.`,
            };
          }
          const decision = await ctx.permissions.checkAndApprove({
            action: 'command',
            title: `MCP call: ${name}.${mcpTool.name}`,
            detail: JSON.stringify(args, null, 2),
            command: `mcp:${name}:${mcpTool.name}`,
            suggestedAllowPattern: `mcp:${name}:*`,
          });
          if (!decision.approved) {
            return { ok: false, output: decision.reason ?? `MCP tool ${toolName} denied.` };
          }

          try {
            const res = await client.callTool({
              name: mcpTool.name,
              arguments: args,
            });
            const parts = Array.isArray(res.content)
              ? res.content.map((c) =>
                  typeof c === 'object' && c && 'text' in c
                    ? String((c as { text: unknown }).text)
                    : JSON.stringify(c),
                )
              : [JSON.stringify(res.content)];
            return {
              ok: !res.isError,
              output: parts.join('\n') || '(empty MCP tool output)',
            };
          } catch (err) {
            return {
              ok: false,
              output: `MCP call failed: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        },
      };
    });

    return {
      name,
      client,
      tools,
      close: async () => {
        try {
          await client.close();
        } catch {
          // ignore close errors
        }
      },
    };
  }

  async closeAll(): Promise<void> {
    for (const s of this.servers) {
      await s.close();
    }
    this.servers = [];
  }
}
