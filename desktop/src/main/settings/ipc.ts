// Settings IPC (P53): one narrow channel, two methods, and a dispatcher that is testable without Electron.
import { readFile } from 'node:fs/promises';
import { atomicWriteFile } from '../project/service';
import { SETTINGS_FILE, SettingsStore } from './store';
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

export type SettingsOutcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

/** The two methods, dispatched by name so the IPC handler and its test take the same path. */
export async function runSettings(
  method: unknown,
  params: unknown,
  store: SettingsStore,
): Promise<SettingsOutcome<LoadedSettings>> {
  if (method !== 'get' && method !== 'save') {
    return { ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'settings method is not allowed' } };
  }
  try {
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
