import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from './schema';
import { checkOnce, shouldCheckForUpdates } from './updater';

const feed = { ...DEFAULT_SETTINGS, updateFeedUrl: 'https://releases.example.com/feed' };

function fakeUpdater(version?: string) {
  return {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({ updateInfo: { version } })),
  };
}

describe('auto-update', () => {
  it('is off by default and never loads the updater', async () => {
    const load = vi.fn(async () => fakeUpdater('9.9.9'));
    expect(shouldCheckForUpdates(DEFAULT_SETTINGS)).toBe(false);
    expect(await checkOnce(DEFAULT_SETTINGS, load)).toEqual({ enabled: false, available: null, error: null });
    expect(load).not.toHaveBeenCalled();
  });

  it('stays off for a feed that is not https', async () => {
    const load = vi.fn(async () => fakeUpdater('9.9.9'));
    const http = { ...DEFAULT_SETTINGS, updateFeedUrl: 'http://example.com/feed' };
    expect(shouldCheckForUpdates(http)).toBe(false);
    expect(await checkOnce(http, load)).toEqual({ enabled: false, available: null, error: null });
    expect(load).not.toHaveBeenCalled();
  });

  it('checks the feed the user set, without downloading anything', async () => {
    const updater = fakeUpdater('1.4.0');
    const state = await checkOnce(feed, async () => updater);
    expect(updater.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: 'https://releases.example.com/feed' });
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(state).toEqual({ enabled: true, available: '1.4.0', error: null });
  });

  it('reports a feed that cannot be reached instead of throwing', async () => {
    const state = await checkOnce(feed, async () => {
      throw new Error('getaddrinfo ENOTFOUND releases.example.com');
    });
    expect(state.enabled).toBe(true);
    expect(state.error).toContain('ENOTFOUND');
  });
});
