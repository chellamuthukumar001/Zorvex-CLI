import fs from 'node:fs/promises';
import path from 'node:path';

export type MemoryCategory = 'project' | 'conventions' | 'commands' | 'decisions';

export const MEMORY_CATEGORIES: MemoryCategory[] = [
  'project',
  'conventions',
  'commands',
  'decisions',
];

const CATEGORY_TITLES: Record<MemoryCategory, string> = {
  project: 'Project Facts & Structure',
  conventions: 'Coding Conventions',
  commands: 'Verified Commands',
  decisions: 'Past Decisions',
};

export function getMemoryDir(projectRoot: string): string {
  return path.join(projectRoot, '.zorvex', 'memory');
}

export function getMemoryFilePath(projectRoot: string, category: MemoryCategory): string {
  return path.join(getMemoryDir(projectRoot), `${category}.md`);
}

function normalizeBullet(line: string): string {
  return line
    .replace(/^[-*]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export async function readMemoryCategory(
  projectRoot: string,
  category: MemoryCategory,
): Promise<string> {
  const filePath = getMemoryFilePath(projectRoot, category);
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return '';
    }
    throw err;
  }
}

export async function appendMemoryEntries(
  projectRoot: string,
  category: MemoryCategory,
  entries: string[],
  maxLinesPerFile = 80,
): Promise<{ added: string[]; skippedDuplicates: number; filePath: string }> {
  const dir = getMemoryDir(projectRoot);
  await fs.mkdir(dir, { recursive: true });
  const filePath = getMemoryFilePath(projectRoot, category);

  const existingRaw = await readMemoryCategory(projectRoot, category);
  const existingLines = existingRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- ') || l.startsWith('* '));

  const seen = new Set(existingLines.map(normalizeBullet));
  const added: string[] = [];
  let skippedDuplicates = 0;

  for (const rawEntry of entries) {
    const cleaned = rawEntry
      .replace(/^[-*]\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    const norm = normalizeBullet(cleaned);
    if (seen.has(norm)) {
      skippedDuplicates += 1;
      continue;
    }
    seen.add(norm);
    added.push(`- ${cleaned}`);
  }

  if (added.length === 0 && existingRaw.length > 0) {
    return { added: [], skippedDuplicates, filePath };
  }

  const combinedBullets = [...existingLines, ...added];
  const trimmedBullets =
    combinedBullets.length > maxLinesPerFile
      ? combinedBullets.slice(combinedBullets.length - maxLinesPerFile)
      : combinedBullets;

  const content = `# ${CATEGORY_TITLES[category]}\n\n${trimmedBullets.join('\n')}\n`;
  await fs.writeFile(filePath, content, 'utf8');

  return { added, skippedDuplicates, filePath };
}

export async function readAllMemorySummary(projectRoot: string, maxChars = 6000): Promise<string> {
  const dir = getMemoryDir(projectRoot);
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return '';
  }

  const mdFiles = files.filter((f) => f.endsWith('.md')).sort();
  if (mdFiles.length === 0) return '';

  const sections: string[] = [];
  let total = 0;
  for (const file of mdFiles) {
    const content = (await fs.readFile(path.join(dir, file), 'utf8')).trim();
    if (!content) continue;
    if (total + content.length > maxChars) {
      const remaining = Math.max(0, maxChars - total);
      if (remaining > 100) {
        sections.push(content.slice(0, remaining) + '\n... (memory truncated)');
      }
      break;
    }
    sections.push(content);
    total += content.length;
  }

  return sections.join('\n\n');
}

export async function listMemoryFiles(
  projectRoot: string,
): Promise<Array<{ name: string; path: string; content: string }>> {
  const dir = getMemoryDir(projectRoot);
  try {
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.md')).sort();
    const out: Array<{ name: string; path: string; content: string }> = [];
    for (const f of files) {
      const p = path.join(dir, f);
      out.push({ name: f, path: p, content: await fs.readFile(p, 'utf8') });
    }
    return out;
  } catch {
    return [];
  }
}
