import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../../shared/ipc';
import { runSettings } from './ipc';
import { SettingsStore } from './store';

function store(initial?: string) {
  let text = initial;
  const io = {
    read: vi.fn(async () => {
      if (text === undefined) throw Object.assign(new Error('no file'), { code: 'ENOENT' });
      return text;
    }),
    write: vi.fn(async (_path: string, next: string) => {
      text = next;
    }),
  };
  return { store: new SettingsStore('/userData/settings.json', io), written: () => text };
}

describe('settings IPC', () => {
  it('reads the defaults when nothing is saved yet', async () => {
    const { store: s } = store();
    const outcome = await runSettings('get', undefined, s);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const result = outcome.result as { settings: unknown; issues: string[] };
    expect(result.settings).toEqual(DEFAULT_APP_SETTINGS);
    expect(result.issues[0]).toContain('no settings file yet');
  });

  it('saves what it is given and reads it back', async () => {
    const { store: s, written } = store();
    const save = await runSettings('save', { settings: { ...DEFAULT_APP_SETTINGS, ffmpegPath: '/opt/ff/bin/ffmpeg' } }, s);
    expect(save.ok).toBe(true);
    expect(JSON.parse(written() as string).ffmpegPath).toBe('/opt/ff/bin/ffmpeg');
    const read = await runSettings('get', undefined, s);
    expect(read.ok && (read.result as { settings: { ffmpegPath: string } }).settings.ffmpegPath).toBe('/opt/ff/bin/ffmpeg');
  });

  it('refuses a method it does not have, and params that are not settings', async () => {
    const { store: s } = store();
    const wrong = await runSettings('delete', {}, s);
    expect(wrong).toEqual({ ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'settings method is not allowed' } });
    const bad = await runSettings('save', { settings: 'nope' }, s);
    expect(bad).toEqual({ ok: false, error: { code: 'INVALID_PARAMS', message: 'settings must be an object' } });
  });

  it('reports a write failure instead of throwing', async () => {
    const failing = new SettingsStore('/userData/settings.json', {
      read: async () => '{}',
      write: async () => {
        throw new Error('disk full');
      },
    });
    const outcome = await runSettings('save', { settings: DEFAULT_APP_SETTINGS }, failing);
    expect(outcome).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'disk full' } });
  });
});
