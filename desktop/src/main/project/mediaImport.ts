// Media import (main process): link or copy files into a project. Originals are only ever read, never modified.
// Ids derive from the absolute source path, so importing the same file again is a deterministic DUPLICATE skip.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import type {
  ImportMode,
  ImportResult,
  ImportSkip,
  MediaEntry,
  ProjectData,
} from '../../shared/ipc';
import { errMsg } from './format';

export const mediaIdFor = (absSource: string): string =>
  `m_${createHash('sha1').update(absSource).digest('hex').slice(0, 12)}`;

/** Copy `src` into <folder>/media without ever overwriting: name.ext, name-1.ext, name-2.ext ... Returns the destination. */
async function copyUnique(src: string, folder: string): Promise<string> {
  const dir = join(folder, 'media');
  await mkdir(dir, { recursive: true });
  const ext = extname(src);
  const stem = basename(src, ext);
  for (let i = 0; i < 1000; i += 1) {
    const dest = join(dir, i === 0 ? `${stem}${ext}` : `${stem}-${i}${ext}`);
    try {
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      return dest;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`too many files named ${stem}${ext}`);
}

/**
 * Adds one entry per importable path. 'link' keeps the file where it is; 'copy' puts a copy in <folder>/media.
 * Never throws for a bad path: it is reported in `skipped` (NOT_FOUND, NOT_A_FILE, COPY_FAILED, DUPLICATE).
 */
export async function importMediaFiles(
  project: ProjectData,
  folder: string,
  paths: readonly string[],
  mode: ImportMode,
): Promise<ImportResult> {
  const media: MediaEntry[] = [...project.media];
  const imported: string[] = [];
  const skipped: ImportSkip[] = [];
  const skip = (path: string, code: ImportSkip['code'], message: string, id?: string): void => {
    skipped.push(id === undefined ? { path, code, message } : { path, code, message, id });
  };
  for (const raw of paths) {
    const src = resolve(raw);
    const id = mediaIdFor(src);
    const dup = media.find((e) => e.id === id || e.originalPath === src);
    if (dup) {
      skip(raw, 'DUPLICATE', `already in the project as ${dup.id}`, dup.id);
      continue;
    }
    try {
      if (!(await stat(src)).isFile()) {
        skip(raw, 'NOT_A_FILE', `${src} is not a file`);
        continue;
      }
    } catch (e) {
      skip(raw, 'NOT_FOUND', errMsg(e));
      continue;
    }
    let target = src;
    if (mode === 'copy') {
      try {
        target = await copyUnique(src, folder);
      } catch (e) {
        skip(raw, 'COPY_FAILED', errMsg(e));
        continue;
      }
    }
    media.push({ id, path: relative(folder, target).split(sep).join('/'), originalPath: target });
    imported.push(id);
  }
  return { project: { ...project, media }, imported, skipped };
}
