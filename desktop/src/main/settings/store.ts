// Reading and writing the settings file. The filesystem is injected so the store is testable and so a failed write is a
// returned error rather than an exception in the middle of app startup.
import { DEFAULT_SETTINGS, normaliseSettings } from './schema';
import type { Settings } from './schema';

export type { Settings };

export const SETTINGS_FILE = 'settings.json';

export interface SettingsIo {
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
}

export interface LoadedSettings {
  settings: Settings;
  /** What had to be replaced while reading (a hand-edited file, an older version). Never fatal. */
  issues: string[];
}

export class SettingsStore {
  constructor(
    private readonly file: string,
    private readonly io: SettingsIo,
  ) {}

  /** Never throws: a missing or unreadable file is the defaults plus a reason. */
  async load(): Promise<LoadedSettings> {
    let text: string;
    try {
      text = await this.io.read(this.file);
    } catch (error) {
      const missing = (error as { code?: string }).code === 'ENOENT';
      return {
        settings: { ...DEFAULT_SETTINGS },
        issues: [missing ? 'no settings file yet; defaults are in use' : `the settings file could not be read: ${String(error)}`],
      };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { settings: { ...DEFAULT_SETTINGS }, issues: ['the settings file is not valid JSON; defaults are in use'] };
    }
    return normaliseSettings(raw);
  }

  /** Write the whole document, normalised first. A refused value is reported, not silently dropped. */
  async save(settings: Settings): Promise<{ settings: Settings; issues: string[] }> {
    const { settings: clean, issues } = normaliseSettings(settings);
    await this.io.write(this.file, `${JSON.stringify(clean, null, 2)}\n`);
    return { settings: clean, issues };
  }
}
