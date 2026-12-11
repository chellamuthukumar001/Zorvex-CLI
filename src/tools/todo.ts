import type { Tool } from './types.js';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export const todoTool: Tool = {
  readOnly: true,
  definition: {
    name: 'todo',
    description:
      'Manage the visible task list for multi-step coding work. Pass action="set" with items, or action="list".',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'set'],
          description: 'Whether to list current todos or replace the todo list.',
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              content: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  async execute(args, ctx) {
    const action = String(args.action ?? 'list');
    if (action === 'set' && Array.isArray(args.items)) {
      const next: TodoItem[] = args.items.map((item, i) => {
        const rec = item as Record<string, unknown>;
        const status =
          rec.status === 'in_progress' || rec.status === 'completed' ? rec.status : 'pending';
        return {
          id: typeof rec.id === 'string' && rec.id ? rec.id : String(i + 1),
          content: String(rec.content ?? ''),
          status,
        };
      });
      ctx.todos.splice(0, ctx.todos.length, ...next);
      ctx.onTodosChange?.([...ctx.todos]);
    }

    if (ctx.todos.length === 0) {
      return { ok: true, output: '(todo list is empty)' };
    }
    const formatted = ctx.todos
      .map((t) => {
        const icon = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]';
        return `${icon} (${t.id}) ${t.content}`;
      })
      .join('\n');
    return { ok: true, output: formatted };
  },
};
