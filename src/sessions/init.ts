import fs from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import type { Provider } from '../providers/types.js';
import { loadGitignoreMatcher } from '../tools/pathSafety.js';

export async function scanProjectAndGenerateZorvexMd(
  projectRoot: string,
  opts?: { provider?: Provider; model?: string },
): Promise<{ filePath: string; content: string; usedLlm: boolean }> {
  const matcher = await loadGitignoreMatcher(projectRoot);
  const files = (
    await fg('**/*', {
      cwd: projectRoot,
      onlyFiles: true,
      deep: 3,
      ignore: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**'],
    })
  )
    .filter((f) => !matcher.ignores(f))
    .slice(0, 120);

  const readSmall = async (name: string): Promise<string | undefined> => {
    try {
      const text = await fs.readFile(path.join(projectRoot, name), 'utf8');
      return text.slice(0, 3000);
    } catch {
      return undefined;
    }
  };

  const pkgRaw = await readSmall('package.json');
  const tsconfigRaw = await readSmall('tsconfig.json');
  const pyprojectRaw = await readSmall('pyproject.toml');
  const cargoRaw = await readSmall('Cargo.toml');
  const goModRaw = await readSmall('go.mod');
  const readmeRaw = await readSmall('README.md');

  let pkgName = path.basename(projectRoot);
  let scriptsSection = '';
  let stackNotes: string[] = [];

  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        name?: string;
        description?: string;
        scripts?: Record<string, string>;
      };
      if (pkg.name) pkgName = pkg.name;
      stackNotes.push('Node.js / JavaScript');
      if (tsconfigRaw) stackNotes.push('TypeScript');
      if (pkg.scripts && Object.keys(pkg.scripts).length > 0) {
        scriptsSection = Object.entries(pkg.scripts)
          .map(([k, v]) => `- \`npm run ${k}\`: \`${v}\``)
          .join('\n');
      }
    } catch {
      // ignore invalid package.json
    }
  }
  if (pyprojectRaw) stackNotes.push('Python');
  if (cargoRaw) stackNotes.push('Rust');
  if (goModRaw) stackNotes.push('Go');
  if (stackNotes.length === 0) stackNotes = ['General repository'];

  const fallbackMd = [
    `# ${pkgName} — Zorvex Project Guide`,
    '',
    `## Stack`,
    stackNotes.map((s) => `- ${s}`).join('\n'),
    '',
    scriptsSection ? `## Commands\n${scriptsSection}\n` : '',
    `## Key Files`,
    files
      .slice(0, 30)
      .map((f) => `- \`${f}\``)
      .join('\n'),
    '',
    `## Agent Guidelines`,
    `- Inspect existing files and conventions before editing.`,
    `- Run project tests/linters after code changes.`,
    `- Keep changes minimal, well-typed, and properly scoped.`,
  ]
    .filter(Boolean)
    .join('\n');

  let finalContent = fallbackMd;
  let usedLlm = false;

  if (opts?.provider && opts.model) {
    try {
      const prompt = [
        `Generate a concise, practical ZORVEX.md project instruction file for this repository.`,
        `Include: Project Overview, Tech Stack, Common Commands (build/test/lint), Architecture/Directory Map, and Coding Conventions.`,
        `Files (up to 120):\n${files.join('\n')}`,
        pkgRaw ? `package.json:\n${pkgRaw}` : '',
        pyprojectRaw ? `pyproject.toml:\n${pyprojectRaw}` : '',
        cargoRaw ? `Cargo.toml:\n${cargoRaw}` : '',
        readmeRaw ? `README.md excerpt:\n${readmeRaw.slice(0, 1500)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      let generated = '';
      for await (const ev of opts.provider.chat([{ role: 'user', content: prompt }], [], {
        model: opts.model,
        maxTokens: 1200,
        temperature: 0.2,
        systemPrompt:
          'Output clean Markdown for ZORVEX.md. Only state facts present in the provided files.',
      })) {
        if (ev.type === 'text_delta') generated += ev.text;
      }
      if (generated.trim().length > 80) {
        finalContent = generated.trim() + '\n';
        usedLlm = true;
      }
    } catch {
      // Fallback to deterministic ZORVEX.md
    }
  }

  const filePath = path.join(projectRoot, 'ZORVEX.md');
  await fs.writeFile(
    filePath,
    finalContent.endsWith('\n') ? finalContent : finalContent + '\n',
    'utf8',
  );
  return { filePath, content: finalContent, usedLlm };
}
