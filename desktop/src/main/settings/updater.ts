// Auto-update (P53). Off until a person sets an https feed: with no feed this module never loads electron-updater and never
// makes a request. When a feed is set it only checks; downloading and installing stay with the user.
import { updatesEnabled } from './schema';
import type { Settings } from './schema';

export interface UpdateState {
  /** False when updates are switched off, which is the default. */
  enabled: boolean;
  /** The version a feed offers, when one was found. */
  available: string | null;
  error: string | null;
}

export interface UpdaterLike {
  autoDownload?: boolean;
  autoInstallOnAppQuit?: boolean;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  checkForUpdates(): Promise<{ updateInfo?: { version?: string } } | null>;
}

export const UPDATES_OFF: UpdateState = { enabled: false, available: null, error: null };

/** True only when the settings carry a usable https feed. */
export function shouldCheckForUpdates(settings: Settings): boolean {
  return updatesEnabled(settings);
}

/** Check once, if and only if the user asked for updates. Never downloads; a failure is a message, not a crash. */
export async function checkOnce(settings: Settings, load: () => Promise<UpdaterLike>): Promise<UpdateState> {
  if (!shouldCheckForUpdates(settings)) return UPDATES_OFF;
  try {
    const updater = await load();
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.setFeedURL({ provider: 'generic', url: settings.updateFeedUrl.trim() });
    const result = await updater.checkForUpdates();
    return { enabled: true, available: result?.updateInfo?.version ?? null, error: null };
  } catch (error) {
    return { enabled: true, available: null, error: error instanceof Error ? error.message : String(error) };
  }
}
