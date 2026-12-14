// The settings file (P53): one JSON document in userData, versioned, with every default spelled out here.
//
// Two rules the rest of the app depends on:
//  - nothing here turns on a network call. `telemetry` is false and `updateFeedUrl` is empty until the user sets them, and an
//    empty feed is what keeps the updater switched off.
//  - an unknown or broken value never throws: it falls back to its default and the reason is reported, so a hand-edited file
//    cannot stop the app from starting.
import { isAbsolute } from 'node:path';

export const SETTINGS_VERSION = 1;

export interface Settings {
  version: number;
  /** UI language; 'auto' follows the system. */
  language: 'auto' | 'ar' | 'en';
  /** Where renders and proxies are cached; '' = the app's own cache folder. */
  cacheDir: string;
  /** Cache ceiling in MB; 0 = no ceiling. */
  cacheLimitMb: number;
  /** ffmpeg to use instead of the bundled one; '' = auto. */
  ffmpegPath: string;
  /** Where the AI models live; '' = the app's own models folder. */
  modelsDir: string;
  /** Preferred hardware encoder; '' = pick the best available. */
  encoder: string;
  /** Off unless the user turns it on: no telemetry leaves this machine by default. */
  telemetry: boolean;
  /** Release feed for auto-update; '' = updates are disabled (no request is ever made). */
  updateFeedUrl: string;
  /** False until the first-run wizard has been through once. */
  firstRunDone: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  language: 'auto',
  cacheDir: '',
  cacheLimitMb: 0,
  ffmpegPath: '',
  modelsDir: '',
  encoder: '',
  telemetry: false,
  updateFeedUrl: '',
  firstRunDone: false,
};

type Obj = Record<string, unknown>;

const LANGUAGES = ['auto', 'ar', 'en'] as const;

/** Any JSON value -> settings that are safe to use, plus what had to be replaced. */
export function normaliseSettings(raw: unknown): { settings: Settings; issues: string[] } {
  const issues: string[] = [];
  const source: Obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Obj) : {};
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    issues.push('the settings file is not a JSON object; defaults are in use');
  }
  const text = (key: keyof Settings, fallback: string): string => {
    const value = source[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'string') {
      issues.push(`${String(key)} is not text; the default is in use`);
      return fallback;
    }
    return value;
  };
  const language = text('language', DEFAULT_SETTINGS.language);
  const settings: Settings = {
    version: SETTINGS_VERSION,
    language: (LANGUAGES as readonly string[]).includes(language) ? (language as Settings['language']) : 'auto',
    cacheDir: text('cacheDir', ''),
    cacheLimitMb: 0,
    ffmpegPath: text('ffmpegPath', ''),
    modelsDir: text('modelsDir', ''),
    encoder: text('encoder', ''),
    telemetry: false,
    updateFeedUrl: text('updateFeedUrl', ''),
    firstRunDone: false,
  };
  if (settings.language !== language) issues.push(`language "${language}" is not one of auto, ar, en; auto is in use`);

  const limit = source['cacheLimitMb'];
  if (limit !== undefined) {
    const value = typeof limit === 'string' && limit.trim() !== '' ? Number(limit) : limit;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) settings.cacheLimitMb = Math.floor(value);
    else issues.push('cacheLimitMb is not a number of megabytes; 0 (no ceiling) is in use');
  }
  for (const key of ['telemetry', 'firstRunDone'] as const) {
    const value = source[key];
    if (value === undefined) continue;
    if (typeof value === 'boolean') settings[key] = value;
    else issues.push(`${key} is not true or false; the default is in use`);
  }
  const version = source['version'];
  if (version !== undefined && version !== SETTINGS_VERSION) {
    issues.push(`settings version ${String(version)} was read as version ${SETTINGS_VERSION}`);
  }
  return { settings, issues };
}

/** What stops these settings being usable, in the order the settings panel shows them. */
export function settingsProblems(settings: Settings): string[] {
  const problems: string[] = [];
  for (const key of ['cacheDir', 'modelsDir'] as const) {
    const value = settings[key];
    if (value && !isAbsolute(value)) problems.push(`${key} must be an absolute path`);
  }
  if (settings.ffmpegPath && !isAbsolute(settings.ffmpegPath)) problems.push('ffmpegPath must be an absolute path');
  if (settings.cacheLimitMb < 0) problems.push('the cache ceiling cannot be negative');
  if (settings.updateFeedUrl && !/^https:\/\//i.test(settings.updateFeedUrl)) {
    problems.push('the update feed must be an https address (or empty to keep updates off)');
  }
  return problems;
}

/** True only when the user has asked for updates: an empty feed means no update request is ever made. */
export function updatesEnabled(settings: Settings): boolean {
  return settings.updateFeedUrl.trim() !== '' && settingsProblems(settings).length === 0;
}
