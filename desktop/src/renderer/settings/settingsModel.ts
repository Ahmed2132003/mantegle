// What the settings panel decides before it asks the main process (P53). The main process owns the real rules; this is the
// same judgement in the renderer, so a person sees the problem while typing instead of after a save.
import type { AppSettings } from '../../shared/ipc';

const ABSOLUTE = /^([A-Za-z]:[\\/]|\\\\|\/)/;

/** The same problems `main/settings/schema.ts` reports, in the same order. */
export function settingsProblems(settings: AppSettings): string[] {
  const problems: string[] = [];
  for (const key of ['cacheDir', 'modelsDir'] as const) {
    if (settings[key] && !ABSOLUTE.test(settings[key])) problems.push(`${key} must be an absolute path`);
  }
  if (settings.ffmpegPath && !ABSOLUTE.test(settings.ffmpegPath)) problems.push('ffmpegPath must be an absolute path');
  if (settings.cacheLimitMb < 0) problems.push('the cache ceiling cannot be negative');
  if (settings.updateFeedUrl && !/^https:\/\//i.test(settings.updateFeedUrl)) {
    problems.push('the update feed must be an https address (or empty to keep updates off)');
  }
  return problems;
}

/** A number typed into the ceiling field: '' is 0 (no ceiling), anything else is what was typed. */
export function parseCacheLimit(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  const value = Number(trimmed);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** One line under the save button, saying what a save actually did. */
export function savedMessage(result: { settings: AppSettings; issues: string[] }): string {
  return result.issues.length ? `Saved. ${result.issues.join('; ')}` : 'Saved.';
}
