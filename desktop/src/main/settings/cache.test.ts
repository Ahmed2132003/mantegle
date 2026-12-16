import { describe, expect, it } from 'vitest';
import { cacheSize, canClear, clearCache, formatBytes } from './cache';
import type { CacheFs } from './cache';

function fakeFs(tree: Record<string, { name: string; dir: boolean; size: number }[]>) {
  const removed: string[] = [];
  const fs: CacheFs = {
    list: async (dir) => {
      if (!(dir in tree)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      return tree[dir];
    },
    remove: async (dir) => {
      removed.push(dir);
    },
  };
  return { fs, removed };
}

describe('cache size', () => {
  const { fs } = fakeFs({
    '/cache': [
      { name: 'a.mp4', dir: false, size: 1000 },
      { name: 'sub', dir: true, size: 0 },
    ],
    '/cache/sub': [{ name: 'b.png', dir: false, size: 24 }],
  });

  it('adds the files under a folder, at any depth', async () => {
    expect(await cacheSize('/cache', fs)).toEqual({ bytes: 1024, files: 2 });
  });

  it('is zero for a folder that is not there', async () => {
    expect(await cacheSize('/missing', fs)).toEqual({ bytes: 0, files: 0 });
  });

  it('writes sizes a person reads', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1024 * 1024 * 12.44)).toBe('12 MB');
    expect(formatBytes(1024 * 1024 * 9.44)).toBe('9.4 MB');
    expect(formatBytes(1024 * 1024 * 1024 * 1.8)).toBe('1.8 GB');
  });
});

describe('clearing', () => {
  it('clears a cache folder the app owns', async () => {
    const { fs, removed } = fakeFs({});
    expect(await clearCache('/userData/cache', ['/userData/cache', '/projects/p/cache'], fs)).toEqual({ cleared: true });
    expect(removed).toEqual(['/userData/cache']);
  });

  it('clears a folder inside one the app owns', async () => {
    const { fs } = fakeFs({});
    expect((await clearCache('/userData/cache/stills', ['/userData/cache'], fs)).cleared).toBe(true);
  });

  it('refuses anything outside, and says why', async () => {
    const { fs, removed } = fakeFs({});
    const outcome = await clearCache('/home/ahmed/Documents', ['/userData/cache'], fs);
    expect(outcome.cleared).toBe(false);
    expect(outcome.reason).toContain('not a cache folder this app owns');
    expect(removed).toEqual([]);
  });

  it('refuses a folder that only looks like a prefix', async () => {
    expect(canClear('/userData/cache-other', ['/userData/cache'])).toBe(false);
    expect(canClear('/userData/cache', ['/userData/cache'])).toBe(true);
  });

  it('reports a delete failure instead of throwing', async () => {
    const fs: CacheFs = {
      list: async () => [],
      remove: async () => {
        throw new Error('in use');
      },
    };
    expect(await clearCache('/userData/cache', ['/userData/cache'], fs)).toEqual({ cleared: false, reason: 'in use' });
  });
});
