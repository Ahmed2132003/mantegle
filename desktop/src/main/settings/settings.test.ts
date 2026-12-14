import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_VERSION, normaliseSettings, settingsProblems, updatesEnabled } from './schema';
import { SettingsStore } from './store';
import { buildDiagnosticBundle, redact, sanitiseSettings, sanitiseText } from './sanitise';
import { wizardChecks, wizardReady, wizardSummary } from './wizard';

describe('settings schema', () => {
  it('uses the defaults for an empty file, and keeps telemetry and updates off', () => {
    const { settings, issues } = normaliseSettings({});
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(settings.telemetry).toBe(false);
    expect(updatesEnabled(settings)).toBe(false);
    expect(issues).toEqual([]);
  });

  it('replaces a broken value instead of throwing, and says which', () => {
    const { settings, issues } = normaliseSettings({
      language: 'fr',
      cacheLimitMb: 'lots',
      telemetry: 'yes',
      ffmpegPath: 7,
      version: 99,
    });
    expect(settings.language).toBe('auto');
    expect(settings.cacheLimitMb).toBe(0);
    expect(settings.telemetry).toBe(false);
    expect(settings.ffmpegPath).toBe('');
    expect(settings.version).toBe(SETTINGS_VERSION);
    expect(issues).toHaveLength(5);
  });

  it('keeps a good file as it is, and reads numbers written as text', () => {
    const { settings } = normaliseSettings({ cacheLimitMb: '2048', language: 'ar', telemetry: true, firstRunDone: true });
    expect(settings.cacheLimitMb).toBe(2048);
    expect(settings.language).toBe('ar');
    expect(settings.telemetry).toBe(true);
    expect(settings.firstRunDone).toBe(true);
  });

  it('refuses a relative path and a feed that is not https', () => {
    const problems = settingsProblems({ ...DEFAULT_SETTINGS, cacheDir: 'cache', updateFeedUrl: 'http://example.com/feed' });
    expect(problems).toEqual(['cacheDir must be an absolute path', 'the update feed must be an https address (or empty to keep updates off)']);
    expect(updatesEnabled({ ...DEFAULT_SETTINGS, updateFeedUrl: 'http://example.com/feed' })).toBe(false);
    expect(updatesEnabled({ ...DEFAULT_SETTINGS, updateFeedUrl: 'https://example.com/feed' })).toBe(true);
  });
});

describe('settings persistence', () => {
  const io = (initial?: string) => {
    let text = initial;
    return {
      read: vi.fn(async () => {
        if (text === undefined) throw Object.assign(new Error('no file'), { code: 'ENOENT' });
        return text;
      }),
      write: vi.fn(async (_path: string, next: string) => {
        text = next;
      }),
      written: () => text,
    };
  };

  it('starts from the defaults when there is no file yet', async () => {
    const ops = io();
    const loaded = await new SettingsStore('/userData/settings.json', ops).load();
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS);
    expect(loaded.issues[0]).toContain('no settings file yet');
  });

  it('writes what it reads back', async () => {
    const ops = io();
    const store = new SettingsStore('/userData/settings.json', ops);
    const saved = await store.save({ ...DEFAULT_SETTINGS, language: 'en', cacheLimitMb: 512 });
    expect(saved.settings.language).toBe('en');
    expect(JSON.parse(ops.written() as string).cacheLimitMb).toBe(512);
    const loaded = await store.load();
    expect(loaded.settings).toEqual(saved.settings);
  });

  it('survives a file that is not JSON', async () => {
    const loaded = await new SettingsStore('/userData/settings.json', io('{oops')).load();
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS);
    expect(loaded.issues[0]).toContain('not valid JSON');
  });
});

describe('diagnostic sanitiser', () => {
  const context = { home: 'C:\\Users\\ahmed', appData: 'C:\\Users\\ahmed\\AppData\\Roaming', projectPaths: ['C:\\work\\my project'], userName: 'ahmed' };

  it('takes the home folder, the app data folder, project paths and the user name out', () => {
    const text = sanitiseText(
      'home C:\\Users\\ahmed\\Videos\\a.mp4 app C:\\Users\\ahmed\\AppData\\Roaming\\mantegle\\logs project C:\\work\\my project\\cache user ahmed',
      context,
    );
    expect(text).not.toContain('ahmed');
    expect(text).not.toContain('C:\\work\\my project');
    expect(text).toContain('<home>');
    expect(text).toContain('<path>');
    expect(text).toContain('<user>');
  });

  it('takes a path it was not told about out too', () => {
    const text = sanitiseText('failed to read /home/someone/else/file.mp4 and D:\\media\\clip.mov', context);
    expect(text).not.toContain('someone');
    expect(text).not.toContain('D:\\media');
  });

  it('keeps versions and flags, and redacts secrets', () => {
    const clean = sanitiseSettings(
      { encoder: 'h264_nvenc', cacheLimitMb: 2048, telemetry: false, apiKey: 'sk-live-123456', cacheDir: 'C:\\Users\\ahmed\\cache' },
      context,
    );
    expect(clean.encoder).toBe('h264_nvenc');
    expect(clean.cacheLimitMb).toBe(2048);
    expect(clean.telemetry).toBe(false);
    expect(clean.apiKey).toBe('<redacted 14 chars>');
    expect(clean.cacheDir).toBe('<home>\\cache');
    expect(redact('abc')).toBe('<redacted 3 chars>');
  });

  it('builds a bundle whose header keeps the versions and whose body has no paths', () => {
    const bundle = buildDiagnosticBundle({
      app: { name: 'Mantegle', version: '0.1.0', electron: '31.7.7', chrome: '126', node: '20', platform: 'win32', arch: 'x64' },
      engine: { ffmpeg: '7.1', schema_version: 1 },
      settings: { cacheDir: 'C:\\Users\\ahmed\\cache', token: 'abc' },
      logs: 'opening C:\\Users\\ahmed\\Videos\\a.mp4',
      context,
    });
    expect(bundle).toContain('version: 0.1.0');
    expect(bundle).toContain('engine.ffmpeg: 7.1');
    expect(bundle).not.toContain('ahmed');
    expect(bundle).not.toContain('abc');
    expect(bundle).toContain('<redacted 3 chars>');
  });
});

describe('first-run wizard', () => {
  const input = {
    ffmpeg: { ok: true, detail: 'ffmpeg 7.1' },
    fonts: { ok: true, detail: '12 fonts' },
    raqm: { ok: false, detail: 'Pillow was built without raqm' },
    models: { installed: 0, missing: ['base'], dir: 'C:\\models' },
  };

  it('is ready when ffmpeg and fonts are there, and says what is missing without blocking', () => {
    const checks = wizardChecks(input);
    expect(checks.map((check) => check.id)).toEqual(['ffmpeg', 'fonts', 'raqm', 'models']);
    expect(wizardReady(checks)).toBe(true);
    expect(wizardSummary(checks)).toBe('Ready. Worth knowing: Arabic text shaping (raqm), AI models not set up yet.');
  });

  it('is not ready without ffmpeg, and names it', () => {
    const checks = wizardChecks({ ...input, ffmpeg: { ok: false, detail: 'not found' } });
    expect(wizardReady(checks)).toBe(false);
    expect(wizardSummary(checks)).toBe('Not ready: ffmpeg need attention.');
  });

  it('says everything is here when nothing is missing', () => {
    const checks = wizardChecks({ ...input, raqm: { ok: true, detail: 'raqm 0.10' }, models: { installed: 2, missing: [], dir: 'C:\\models' } });
    expect(wizardSummary(checks)).toBe('Ready. Everything this app needs is here.');
  });
});
