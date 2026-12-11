// Writes a caption text file into <project folder>/captions/ (pure Node: no electron import).
// The renderer only names a target; this module decides whether the target is allowed.
import { mkdir } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { ProjectError } from './format';
import { atomicWriteFile } from './service';
import type { FsOps } from './service';

export const CAPTIONS_DIR = 'captions';
export const MAX_TEXT_BYTES = 5 * 1024 * 1024;

const reject = (message: string): never => {
  throw new ProjectError('WRITE_FAILED', message);
};

/** Absolute target inside <folder>/captions/ (path may be absolute or relative to folder), or a ProjectError. */
export function resolveCaptionTarget(folder: unknown, path: unknown): string {
  if (typeof folder !== 'string' || !isAbsolute(folder)) {
    return reject('the project folder must be an absolute path');
  }
  if (typeof path !== 'string' || path === '' || path.includes('\0')) {
    return reject('the caption file path is missing or invalid');
  }
  const base = resolve(folder, CAPTIONS_DIR);
  const target = resolve(folder, path);
  const rel = relative(base, target);
  if (rel === '' || rel.split(/[\\/]/)[0] === '..' || isAbsolute(rel)) {
    return reject('the caption file must be inside the project captions folder');
  }
  if (extname(target).toLowerCase() !== '.srt') {
    return reject('only .srt caption files can be written');
  }
  return target;
}

/** writeTextFile {folder, path, text} -> {path}. Creates missing folders; the write is atomic. */
export async function writeTextFile(
  params: Record<string, unknown>,
  ops?: FsOps,
): Promise<{ path: string }> {
  const target = resolveCaptionTarget(params['folder'], params['path']);
  const text = params['text'];
  if (typeof text !== 'string') return reject('the caption text must be a string');
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
    return reject('the caption text is larger than 5 MB');
  }
  try {
    await mkdir(dirname(target), { recursive: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reject(`cannot create the captions folder: ${msg}`);
  }
  await atomicWriteFile(target, text, ops);
  return { path: target };
}
