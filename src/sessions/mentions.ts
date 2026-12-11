import fs from 'node:fs/promises';
import path from 'node:path';
import type { ContentPart } from '../providers/types.js';
import { resolveSafePath } from '../tools/pathSafety.js';

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export interface ParsedUserInput {
  content: string | ContentPart[];
  attachedFiles: string[];
  attachedImages: string[];
  warnings: string[];
}

function unquotePath(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses `@path/to/file` mentions and dragged/pasted image paths in user input.
 */
export async function parseUserMentionsAndImages(
  rawInput: string,
  projectRoot: string,
  supportsVision = true,
): Promise<ParsedUserInput> {
  const attachedFiles: string[] = [];
  const attachedImages: string[] = [];
  const warnings: string[] = [];
  const fileSnippets: string[] = [];
  const imageParts: ContentPart[] = [];

  // Detect @file mentions (e.g. @src/app.ts or @"path with spaces.ts")
  const mentionRegex = /@(?:"([^"]+)"|'([^']+)'|([^\s,;]+))/g;
  const seenMentions = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = mentionRegex.exec(rawInput)) !== null) {
    const candidate = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!candidate || seenMentions.has(candidate)) continue;
    seenMentions.add(candidate);

    const ext = path.extname(candidate).toLowerCase();
    if (IMAGE_MIME_BY_EXT[ext]) {
      await tryAttachImage(candidate);
      continue;
    }

    try {
      const { absPath, relPath } = await resolveSafePath(projectRoot, candidate);
      const stat = await fs.stat(absPath);
      if (stat.isFile() && stat.size <= 256 * 1024) {
        const buf = await fs.readFile(absPath);
        if (!buf.includes(0)) {
          attachedFiles.push(relPath);
          fileSnippets.push(
            `<attached_file path="${relPath}">\n${buf.toString('utf8')}\n</attached_file>`,
          );
        }
      }
    } catch (err) {
      warnings.push(
        `Could not attach @${candidate}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Detect standalone/pasted image file paths (Windows C:\...\img.png, POSIX /.../img.png, or relative ./img.png)
  const imagePathRegex =
    /(?:["']([^"']+\.(?:png|jpe?g|webp|gif))["']|((?:[A-Za-z]:\\|\/|\.\.?[\\/])[^\s"'<>|]+\.(?:png|jpe?g|webp|gif)))/gi;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = imagePathRegex.exec(rawInput)) !== null) {
    const candidate = unquotePath(imgMatch[1] ?? imgMatch[2] ?? '');
    if (candidate) {
      await tryAttachImage(candidate);
    }
  }

  async function tryAttachImage(candidate: string): Promise<void> {
    if (attachedImages.includes(candidate)) return;
    const ext = path.extname(candidate).toLowerCase();
    const mime = IMAGE_MIME_BY_EXT[ext];
    if (!mime) return;

    if (!supportsVision) {
      warnings.push(`Image "${candidate}" skipped (current model may not support vision).`);
      return;
    }

    try {
      // Images may be dragged from Desktop/Screenshots or inside project
      const resolved = path.isAbsolute(candidate)
        ? path.resolve(candidate)
        : (await resolveSafePath(projectRoot, candidate)).absPath;
      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) {
        warnings.push(`Image "${candidate}" exceeds 10MB or is not a file.`);
        return;
      }
      const dataBase64 = (await fs.readFile(resolved)).toString('base64');
      attachedImages.push(candidate);
      imageParts.push({ type: 'image', mediaType: mime, dataBase64 });
    } catch (err) {
      warnings.push(
        `Could not read image "${candidate}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const textBody =
    fileSnippets.length > 0 ? `${rawInput}\n\n${fileSnippets.join('\n\n')}` : rawInput;

  if (imageParts.length > 0) {
    return {
      content: [{ type: 'text', text: textBody }, ...imageParts],
      attachedFiles,
      attachedImages,
      warnings,
    };
  }

  return {
    content: textBody,
    attachedFiles,
    attachedImages,
    warnings,
  };
}
