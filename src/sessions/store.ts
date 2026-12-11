import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentMode } from '../config/settings.js';
import type { Message, ProviderId, Usage } from '../providers/types.js';

export interface SavedSession {
  id: string;
  projectRoot: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  provider?: ProviderId;
  model?: string;
  agentMode: AgentMode;
  messages: Message[];
  usage: Usage;
  costUsd: number;
}

export function getSessionsDir(projectRoot: string): string {
  return path.join(projectRoot, '.zorvex', 'sessions');
}

export function generateSessionId(): string {
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${stamp}_${rand}`;
}

export function deriveSessionTitle(messages: Message[]): string {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return 'New session';
  const text =
    typeof firstUser.content === 'string'
      ? firstUser.content
      : firstUser.content
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join(' ');
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > 60 ? cleaned.slice(0, 57) + '...' : cleaned || 'New session';
}

export async function saveSession(session: SavedSession): Promise<string> {
  const dir = getSessionsDir(session.projectRoot);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${session.id}.json`);
  const payload: SavedSession = {
    ...session,
    updatedAt: new Date().toISOString(),
    title: session.title || deriveSessionTitle(session.messages),
  };
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

export async function loadSession(
  projectRoot: string,
  sessionId: string,
): Promise<SavedSession | undefined> {
  const filePath = path.join(getSessionsDir(projectRoot), `${sessionId}.json`);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as SavedSession;
  } catch {
    return undefined;
  }
}

export async function listSessions(projectRoot: string): Promise<SavedSession[]> {
  const dir = getSessionsDir(projectRoot);
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }

  const sessions: SavedSession[] = [];
  for (const f of files) {
    try {
      const raw = await fs.readFile(path.join(dir, f), 'utf8');
      sessions.push(JSON.parse(raw) as SavedSession);
    } catch {
      // skip corrupt file
    }
  }

  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sessions;
}

export async function getLatestSession(projectRoot: string): Promise<SavedSession | undefined> {
  const all = await listSessions(projectRoot);
  return all[0];
}
