// Cache size and clearing (P53). The measuring and deleting live here as pure functions over an injected filesystem, so the
// rule "never delete anything outside a cache folder" can be tested without touching a disk.
import { isAbsolute, relative, resolve } from 'node:path';

export interface CacheFs {
  list(dir: string): Promise<{ name: string; dir: boolean; size: number }[]>;
  remove(dir: string): Promise<void>;
}

/** Total bytes under `dir`. A folder that is not there is 0, not an error. */
export async function cacheSize(dir: string, fs: CacheFs): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const walk = async (current: string): Promise<void> => {
    let entries: { name: string; dir: boolean; size: number }[];
    try {
      entries = await fs.list(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${current}/${entry.name}`;
      if (entry.dir) await walk(path);
      else {
        bytes += entry.size;
        files += 1;
      }
    }
  };
  await walk(dir);
  return { bytes, files };
}

/** "0 B", "12.4 MB", "1.8 GB": what a person reads next to the button. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 10 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

/** A folder may be cleared only when it is one of the cache folders the app owns, or inside one. */
export function canClear(dir: string, allowed: readonly string[]): boolean {
  const target = resolve(dir);
  return allowed.filter(Boolean).some((root) => {
    const base = resolve(root);
    if (target === base) return true;
    const rel = relative(base, target);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  });
}

/** Delete one cache folder. Refuses anything outside `allowed`, and reports a failure instead of throwing. */
export async function clearCache(
  dir: string,
  allowed: readonly string[],
  fs: CacheFs,
): Promise<{ cleared: boolean; reason?: string }> {
  if (!canClear(dir, allowed)) return { cleared: false, reason: 'that folder is not a cache folder this app owns' };
  try {
    await fs.remove(dir);
    return { cleared: true };
  } catch (error) {
    return { cleared: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
