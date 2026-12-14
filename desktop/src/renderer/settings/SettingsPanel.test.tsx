// The settings panel: what it loads, what it saves, and the two switches that must stay off by default.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_APP_SETTINGS } from '../../shared/ipc';
import type { AppSettings, SettingsResult } from '../../shared/ipc';
import { SettingsPanel } from './SettingsPanel';
import type { SettingsBridge } from './SettingsPanel';
import { parseCacheLimit, savedMessage, settingsProblems } from './settingsModel';

afterEach(cleanup);

const SAVED: AppSettings = {
  ...DEFAULT_APP_SETTINGS,
  ffmpegPath: 'C:\\tools\\ffmpeg\\bin\\ffmpeg.exe',
  cacheDir: 'C:\\cache',
  cacheLimitMb: 2048,
  language: 'ar',
  encoder: 'h264_nvenc',
  firstRunDone: true,
};

function harness(script: Partial<SettingsBridge> = {}) {
  const bridge: SettingsBridge = {
    get: vi.fn(async () => ({ ok: true as const, result: { settings: SAVED, issues: [] } as SettingsResult })),
    save: vi.fn(async (settings: AppSettings) => ({ ok: true as const, result: { settings, issues: [] } as SettingsResult })),
    pickFolder: vi.fn(async () => ({ ok: true as const, result: 'D:\\picked' })),
    cacheSize: vi.fn(async () => ({ ok: true as const, result: { bytes: 1024 * 1024 * 12.4, files: 30 } })),
    clearCache: vi.fn(async () => ({ ok: true as const, result: { cleared: true } })),
    diagnostics: vi.fn(async () => ({ ok: true as const, result: { path: 'C:\\diag.txt' } })),
    updateCheck: vi.fn(async () => ({ ok: true as const, result: { enabled: false, available: null, error: null } })),
    ...script,
  };
  return { bridge };
}

describe('SettingsPanel', () => {
  it('shows what is saved, including the two switches', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect((screen.getByLabelText('ffmpeg') as HTMLInputElement).value).toBe(SAVED.ffmpegPath));
    expect((screen.getByLabelText('Cache folder') as HTMLInputElement).value).toBe('C:\\cache');
    expect((screen.getByLabelText('Cache limit') as HTMLInputElement).value).toBe('2048');
    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('ar');
    expect((screen.getByLabelText('Telemetry') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Update feed') as HTMLInputElement).value).toBe('');
  });

  it('saves the edited paths, ceiling and switches', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect((screen.getByLabelText('ffmpeg') as HTMLInputElement).value).toBe(SAVED.ffmpegPath));
    fireEvent.change(screen.getByLabelText('Models folder'), { target: { value: 'C:\\models' } });
    fireEvent.change(screen.getByLabelText('Cache limit'), { target: { value: '4096' } });
    fireEvent.click(screen.getByLabelText('Telemetry'));
    fireEvent.change(screen.getByLabelText('Update feed'), { target: { value: 'https://releases.example.com/feed' } });
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() => expect(bridge.save).toHaveBeenCalled());
    const sent = vi.mocked(bridge.save).mock.calls[0][0];
    expect(sent.modelsDir).toBe('C:\\models');
    expect(sent.cacheLimitMb).toBe(4096);
    expect(sent.telemetry).toBe(true);
    expect(sent.updateFeedUrl).toBe('https://releases.example.com/feed');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved.'));
  });

  it('refuses a feed that is not https, before asking the main process', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect((screen.getByLabelText('Update feed') as HTMLInputElement).value).toBe(''));
    fireEvent.change(screen.getByLabelText('Update feed'), { target: { value: 'http://example.com/feed' } });
    expect((screen.getByText('Save settings') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('must be an https address');
    expect(bridge.save).not.toHaveBeenCalled();
  });

  it('takes a folder from the picker', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByText('Save settings')).toBeTruthy());
    const buttons = screen.getAllByText('Choose...');
    fireEvent.click(buttons[1]);
    await waitFor(() => expect((screen.getByLabelText('Cache folder') as HTMLInputElement).value).toBe('D:\\picked'));
  });

  it('shows what had to be replaced when the file was broken', async () => {
    const { bridge } = harness({
      get: vi.fn(async () => ({
        ok: true as const,
        result: { settings: DEFAULT_APP_SETTINGS, issues: ['language "fr" is not one of auto, ar, en; auto is in use'] },
      })),
    });
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('language "fr"'));
  });

  it('measures the cache folder and shows the size', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('cache-size').textContent).toBe('not measured'));
    fireEvent.click(screen.getByText('Measure'));
    await waitFor(() => expect(bridge.cacheSize).toHaveBeenCalledWith('C:\\cache'));
    await waitFor(() => expect(screen.getByTestId('cache-size').textContent).toBe('12 MB in 30 files'));
  });

  it('clears the cache, and reports a refusal in the main process words', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByText('Clear cache')).toBeTruthy());
    fireEvent.click(screen.getByText('Clear cache'));
    await waitFor(() => expect(bridge.clearCache).toHaveBeenCalledWith('C:\\cache'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Cache cleared.'));

    const refused = harness({
      clearCache: vi.fn(async () => ({
        ok: true as const,
        result: { cleared: false, reason: 'that folder is not a cache folder this app owns' },
      })),
    });
    cleanup();
    render(<SettingsPanel bridge={refused.bridge} />);
    await waitFor(() => expect(screen.getByText('Clear cache')).toBeTruthy());
    fireEvent.click(screen.getByText('Clear cache'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('not a cache folder this app owns'));
  });

  it('saves a diagnostics bundle and says where it went', async () => {
    const { bridge } = harness();
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByText('Save diagnostics...')).toBeTruthy());
    fireEvent.click(screen.getByText('Save diagnostics...'));
    await waitFor(() => expect(bridge.diagnostics).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('C:\\diag.txt'));
  });

  it('will not check for updates until an https feed is set, then reports what the feed says', async () => {
    const { bridge } = harness({
      updateCheck: vi.fn(async () => ({ ok: true as const, result: { enabled: true, available: '1.4.0', error: null } })),
    });
    render(<SettingsPanel bridge={bridge} />);
    await waitFor(() => expect(screen.getByText('Check for updates')).toBeTruthy());
    expect((screen.getByText('Check for updates') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Update feed'), { target: { value: 'https://releases.example.com/feed' } });
    expect((screen.getByText('Check for updates') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText('Check for updates'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Version 1.4.0 is available'));
  });

  it('renders every control at the widths we use', async () => {
    const { bridge } = harness();
    for (const width of [1024, 1280, 1440]) {
      cleanup();
      render(
        <div style={{ width }}>
          <SettingsPanel bridge={bridge} />
        </div>,
      );
      expect(screen.getByTestId('settings-panel')).toBeTruthy();
      for (const label of ['Language', 'ffmpeg', 'Cache folder', 'Cache limit', 'Models folder', 'Encoder', 'Telemetry', 'Update feed']) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
      await waitFor(() => expect(screen.getByText('Save settings')).toBeTruthy());
    }
  });
});

describe('settings model', () => {
  it('reads the ceiling field the way a person types it', () => {
    expect(parseCacheLimit('')).toBe(0);
    expect(parseCacheLimit('2048')).toBe(2048);
    expect(parseCacheLimit(' 512 ')).toBe(512);
    expect(parseCacheLimit('lots')).toBe(0);
    expect(parseCacheLimit('-5')).toBe(0);
  });

  it('names the same problems the main process would', () => {
    expect(settingsProblems(DEFAULT_APP_SETTINGS)).toEqual([]);
    expect(settingsProblems({ ...DEFAULT_APP_SETTINGS, cacheDir: 'cache' })).toEqual(['cacheDir must be an absolute path']);
    expect(settingsProblems({ ...DEFAULT_APP_SETTINGS, ffmpegPath: '/usr/bin/ffmpeg' })).toEqual([]);
  });

  it('says what a save did', () => {
    expect(savedMessage({ settings: DEFAULT_APP_SETTINGS, issues: [] })).toBe('Saved.');
    expect(savedMessage({ settings: DEFAULT_APP_SETTINGS, issues: ['cacheLimitMb is not a number'] })).toBe(
      'Saved. cacheLimitMb is not a number',
    );
  });
});
