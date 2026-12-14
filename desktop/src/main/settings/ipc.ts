// Settings IPC (P53): one narrow channel, two methods, and a dispatcher that is testable without Electron.
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { atomicWriteFile } from '../project/service';
import { SETTINGS_FILE, SettingsStore } from './store';
import { cacheSize, clearCache } from './cache';
import type { CacheFs } from './cache';
import type { Settings, LoadedSettings } from './store';

export interface SettingsIoReal {
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
}

export const realSettingsIo: SettingsIoReal = {
  read: (path) => readFile(path, 'utf8'),
  write: (path, text) => atomicWriteFile(path, text),
};

export function settingsStoreFor(userData: string): SettingsStore {
  return new SettingsStore(`${userData}/${SETTINGS_FILE}`, realSettingsIo);
}

/** The real filesystem behind the cache methods: sizes from stat, removal recursive and forced. */
export const realCacheFs: CacheFs = {
  list: async (dir) =>
    Promise.all(
      (await readdir(dir, { withFileTypes: true })).map(async (entry) => {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return { name: entry.name, dir: true, size: 0 };
        try {
          return { name: entry.name, dir: false, size: (await stat(path)).size };
        } catch {
          return { name: entry.name, dir: false, size: 0 };
        }
      }),
    ),
  remove: (dir) => rm(dir, { recursive: true, force: true }),
};

export type SettingsOutcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

/** The two methods, dispatched by name so the IPC handler and its test take the same path. */
export async function runSettings(
  method: unknown,
  params: unknown,
  store: SettingsStore,
  cache: { fs?: CacheFs; roots?: () => string[] } = {},
): Promise<SettingsOutcome<LoadedSettings | { bytes: number; files: number } | { cleared: boolean; reason?: string }>> {
  if (!['get', 'save', 'cacheSize', 'clearCache'].includes(String(method))) {
    return { ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'settings method is not allowed' } };
  }
  try {
    if (method === 'cacheSize' || method === 'clearCache') {
      const asked = (params as { dir?: unknown } | undefined)?.dir;
      // An empty folder means "the one the app uses", which is the first root the main process knows.
      const dir = typeof asked === 'string' && asked ? asked : cache.roots?.()[0];
      if (!dir) return { ok: false, error: { code: 'INVALID_PARAMS', message: 'dir must be a folder' } };
      const outcome =
        method === 'cacheSize'
          ? await cacheSize(dir, cache.fs ?? realCacheFs)
          : await clearCache(dir, cache.roots?.() ?? [], cache.fs ?? realCacheFs);
      return { ok: true, result: outcome };
    }
    if (method === 'get') return { ok: true, result: await store.load() };
    const raw = (params as { settings?: unknown } | undefined)?.settings;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: { code: 'INVALID_PARAMS', message: 'settings must be an object' } };
    }
    return { ok: true, result: await store.save(raw as Settings) };
  } catch (error) {
    return { ok: false, error: { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) } };
  }
}
