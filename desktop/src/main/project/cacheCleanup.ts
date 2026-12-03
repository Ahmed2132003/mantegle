// Cache cleanup (main process): deletes the generated files of removed media from <project>/cache.
// Only files DIRECTLY inside <project>/cache whose name is one the engine writes (probe_/proxy_/thumbs_/wave_ + .json/.jpg/.mp4)
// are ever deleted: never the user's media, never anything outside the cache folder. Missing files are ignored.
// Which files belong to a media item: (a) the asset paths the renderer received from the engine (and their .json meta), and
// (b) every cache .json whose content names the item's source path (probe / waveform results, metas of other assets).
import { readFile, readdir, unlink } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { CacheCleanupItem } from '../../shared/ipc';

export const CACHE_DIR = 'cache';
const CACHE_NAME = /^(probe|proxy|thumbs|wave)_.+\.(json|jpg|mp4)$/;
const ARTIFACT_EXTS = ['.json', '.jpg', '.mp4'] as const;

/** Renderer input is never trusted: keeps well-formed items only. */
export function parseCleanupItems(raw: unknown): CacheCleanupItem[] {
  if (!Array.isArray(raw)) return [];
  const out: CacheCleanupItem[] = [];
  for (const e of raw as unknown[]) {
    if (typeof e !== 'object' || e === null) continue;
    const o = e as Record<string, unknown>;
    const source = o['source'];
    if (typeof source !== 'string' || source === '') continue;
    const files = Array.isArray(o['files'])
      ? (o['files'] as unknown[]).filter((f): f is string => typeof f === 'string')
      : [];
    out.push({ source, files });
  }
  return out;
}

/** True when some string value inside `value` equals one of `targets` (exact match, bounded depth). */
function mentions(value: unknown, targets: ReadonlySet<string>, depth = 0): boolean {
  if (typeof value === 'string') return targets.has(value);
  if (depth > 6 || typeof value !== 'object' || value === null) return false;
  return Object.values(value).some((v) => mentions(v, targets, depth + 1));
}

/** Returns how many files were deleted. Never throws for missing or undeletable files (the cache is regenerable). */
export async function cleanupCacheFiles(
  folder: string,
  items: readonly CacheCleanupItem[],
): Promise<{ removed: number }> {
  const root = resolve(folder, CACHE_DIR);
  const doomed = new Set<string>();
  const add = (file: string): void => {
    const abs = resolve(file);
    if (dirname(abs) !== root || !CACHE_NAME.test(basename(abs))) return;
    const stem = abs.slice(0, abs.length - extname(abs).length);
    for (const ext of ARTIFACT_EXTS) doomed.add(stem + ext);
  };
  const sources = new Set<string>();
  for (const it of items) {
    sources.add(it.source);
    sources.add(resolve(it.source));
    for (const f of it.files) add(f);
  }
  let names: string[] = [];
  try {
    names = await readdir(root);
  } catch {
    return { removed: 0 };
  }
  for (const n of names) {
    if (!n.endsWith('.json') || !CACHE_NAME.test(n)) continue;
    const file = join(root, n);
    try {
      if (mentions(JSON.parse(await readFile(file, 'utf8')), sources)) add(file);
    } catch {
      // unreadable or not JSON: leave it alone
    }
  }
  let removed = 0;
  for (const f of doomed) {
    try {
      await unlink(f);
      removed += 1;
    } catch {
      // already gone (ENOENT) or busy: best effort
    }
  }
  return { removed };
}
