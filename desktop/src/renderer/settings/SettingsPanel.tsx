// Settings (P53): the paths, the cache ceiling, the language, the encoder, and the two switches that decide whether this app
// ever talks to the network. Telemetry is off and the update feed is empty until a person fills them in here.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { DEFAULT_APP_SETTINGS } from '../../shared/ipc';
import type { AppSettings, SettingsResult } from '../../shared/ipc';
import { formatBytes, parseCacheLimit, savedMessage, settingsProblems } from './settingsModel';
import { FirstRunWizard } from './FirstRunWizard';

type Outcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

export interface SettingsBridge {
  get(): Promise<Outcome<SettingsResult>>;
  save(settings: AppSettings): Promise<Outcome<SettingsResult>>;
  pickFolder(): Promise<Outcome<string | null>>;
  /** '' asks for the folder the app uses when none is set. */
  cacheSize(dir: string): Promise<Outcome<{ bytes: number; files: number }>>;
  clearCache(dir: string): Promise<Outcome<{ cleared: boolean; reason?: string }>>;
  diagnostics(): Promise<Outcome<{ path: string | null }>>;
  updateCheck(): Promise<Outcome<{ enabled: boolean; available: string | null; error: string | null }>>;
}

const notAvailable = { ok: false as const, error: { code: 'NO_BRIDGE', message: 'the app bridge is not available' } };

const defaultBridge: SettingsBridge = {
  get: () => window.mantegleSettings?.invoke('get') ?? Promise.resolve(notAvailable),
  save: (settings) => window.mantegleSettings?.invoke('save', { settings }) ?? Promise.resolve(notAvailable),
  pickFolder: () => window.mantegleProject?.invoke('pickFile', { kind: 'folder' }) ?? Promise.resolve(notAvailable),
  cacheSize: (dir) => window.mantegleSettings?.invoke('cacheSize', { dir }) ?? Promise.resolve(notAvailable),
  clearCache: (dir) => window.mantegleSettings?.invoke('clearCache', { dir }) ?? Promise.resolve(notAvailable),
  diagnostics: () => window.mantegleSettings?.invoke('diagnostics') ?? Promise.resolve(notAvailable),
  updateCheck: () => window.mantegleSettings?.invoke('updateCheck') ?? Promise.resolve(notAvailable),
};

export function SettingsPanel({
  bridge = defaultBridge,
  style,
}: {
  bridge?: SettingsBridge;
  style?: CSSProperties;
}): JSX.Element {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_APP_SETTINGS });
  const [limit, setLimit] = useState('0');
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cache, setCache] = useState<{ bytes: number; files: number } | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const got = await bridge.get();
      if (!live) return;
      if (got.ok) {
        setSettings(got.result.settings);
        setLimit(String(got.result.settings.cacheLimitMb));
        setMessage(got.result.issues.length ? { kind: 'ok', text: got.result.issues.join('; ') } : null);
      } else {
        setMessage({ kind: 'error', text: `${got.error.code}: ${got.error.message}` });
      }
      setLoaded(true);
    })();
    return () => {
      live = false;
    };
  }, [bridge]);

  const problems = settingsProblems(settings);
  const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]): void =>
    setSettings((current) => ({ ...current, [key]: value }));

  const save = (): void => {
    void (async () => {
      setBusy(true);
      setMessage(null);
      try {
        const saved = await bridge.save({ ...settings, cacheLimitMb: parseCacheLimit(limit) });
        if (!saved.ok) {
          setMessage({ kind: 'error', text: `${saved.error.code}: ${saved.error.message}` });
          return;
        }
        setSettings(saved.result.settings);
        setLimit(String(saved.result.settings.cacheLimitMb));
        setMessage({ kind: 'ok', text: savedMessage(saved.result) });
      } finally {
        setBusy(false);
      }
    })();
  };

  const measure = (): void => {
    void (async () => {
      const size = await bridge.cacheSize(settings.cacheDir);
      if (!size.ok) {
        setMessage({ kind: 'error', text: `${size.error.code}: ${size.error.message}` });
        return;
      }
      setCache(size.result);
    })();
  };

  const clear = (): void => {
    void (async () => {
      const outcome = await bridge.clearCache(settings.cacheDir);
      if (!outcome.ok) {
        setMessage({ kind: 'error', text: `${outcome.error.code}: ${outcome.error.message}` });
        return;
      }
      if (!outcome.result.cleared) {
        setMessage({ kind: 'error', text: outcome.result.reason ?? 'the cache was not cleared' });
        return;
      }
      setCache({ bytes: 0, files: 0 });
      setMessage({ kind: 'ok', text: 'Cache cleared.' });
    })();
  };

  const diagnostics = (): void => {
    void (async () => {
      const outcome = await bridge.diagnostics();
      if (!outcome.ok) {
        setMessage({ kind: 'error', text: `${outcome.error.code}: ${outcome.error.message}` });
        return;
      }
      setMessage({ kind: 'ok', text: outcome.result.path ? `Diagnostics saved to ${outcome.result.path}` : 'Diagnostics not saved.' });
    })();
  };

  const checkUpdates = (): void => {
    void (async () => {
      const state = await bridge.updateCheck();
      if (!state.ok) {
        setMessage({ kind: 'error', text: `${state.error.code}: ${state.error.message}` });
        return;
      }
      if (!state.result.enabled) {
        setMessage({ kind: 'ok', text: 'Updates are off: no feed is set.' });
        return;
      }
      if (state.result.error) {
        setMessage({ kind: 'error', text: `The feed could not be reached: ${state.result.error}` });
        return;
      }
      setMessage({
        kind: 'ok',
        text: state.result.available ? `Version ${state.result.available} is available.` : 'This is the newest version.',
      });
    })();
  };

  const choose = (key: 'cacheDir' | 'modelsDir' | 'ffmpegPath'): void => {
    void (async () => {
      const picked = await bridge.pickFolder();
      if (!picked.ok) {
        setMessage({ kind: 'error', text: picked.error.message });
        return;
      }
      if (picked.result) set(key, picked.result);
    })();
  };

  const pathRow = (key: 'cacheDir' | 'modelsDir' | 'ffmpegPath', label: string, placeholder: string): JSX.Element => (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <span style={{ width: 96 }}>{label}</span>
      <input
        aria-label={label}
        value={settings[key]}
        placeholder={placeholder}
        onChange={(event) => set(key, event.target.value)}
        style={{ flex: 1, minWidth: 0 }}
      />
      <button type="button" onClick={() => choose(key)} disabled={busy}>
        Choose...
      </button>
    </div>
  );

  return (
    <section
      aria-label="settings"
      data-testid="settings-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, ...style }}
    >
      <strong>Settings</strong>
      {!loaded && <p role="status">Reading the settings...</p>}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 96 }}>Language</span>
        <select
          aria-label="Language"
          value={settings.language}
          onChange={(event) => set('language', event.target.value as AppSettings['language'])}
          style={{ flex: 1, minWidth: 0 }}
        >
          <option value="auto">Follow the system</option>
          <option value="ar">العربية</option>
          <option value="en">English</option>
        </select>
      </div>
      {pathRow('ffmpegPath', 'ffmpeg', 'empty = the one that comes with the app')}
      {pathRow('cacheDir', 'Cache folder', 'empty = the app folder')}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ width: 96 }}>Cache</span>
        <span data-testid="cache-size">{cache ? `${formatBytes(cache.bytes)} in ${cache.files} files` : 'not measured'}</span>
        <button type="button" onClick={measure} disabled={busy}>
          Measure
        </button>
        <button type="button" onClick={clear} disabled={busy}>
          Clear cache
        </button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 96 }}>Cache limit</span>
        <input aria-label="Cache limit" value={limit} onChange={(event) => setLimit(event.target.value)} style={{ width: 90 }} />
        <span>MB (0 = no ceiling)</span>
      </div>
      {pathRow('modelsDir', 'Models folder', 'empty = the app folder')}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 96 }}>Encoder</span>
        <input
          aria-label="Encoder"
          value={settings.encoder}
          placeholder="auto"
          onChange={(event) => set('encoder', event.target.value)}
          style={{ flex: 1, minWidth: 0 }}
        />
      </div>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="checkbox"
          aria-label="Telemetry"
          checked={settings.telemetry}
          onChange={(event) => set('telemetry', event.target.checked)}
        />
        <span>Send anonymous usage statistics (off by default; nothing is sent while it stays off)</span>
      </label>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 96 }}>Update feed</span>
        <input
          aria-label="Update feed"
          value={settings.updateFeedUrl}
          placeholder="empty = updates stay off"
          onChange={(event) => set('updateFeedUrl', event.target.value)}
          style={{ flex: 1, minWidth: 0 }}
        />
      </div>
      <p>No update request is made until an https feed is set here.</p>
      <div>
        <button
          type="button"
          onClick={checkUpdates}
          disabled={busy || !/^https:\/\//i.test(settings.updateFeedUrl)}
          title={/^https:\/\//i.test(settings.updateFeedUrl) ? undefined : 'set an https feed first'}
        >
          Check for updates
        </button>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" onClick={save} disabled={busy || problems.length > 0} title={problems.join('; ') || undefined}>
          Save settings
        </button>
        <button type="button" onClick={diagnostics} disabled={busy}>
          Save diagnostics...
        </button>
      </div>
      {loaded && !settings.firstRunDone && (
        <FirstRunWizard
          onDone={() => {
            void (async () => {
              const saved = await bridge.save({ ...settings, firstRunDone: true });
              if (saved.ok) {
                setSettings(saved.result.settings);
                setMessage({ kind: 'ok', text: savedMessage(saved.result) });
              }
            })();
          }}
        />
      )}
      {problems.length > 0 && <p role="status">{problems.join('; ')}</p>}
      {busy && <p role="status">Saving...</p>}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </section>
  );
}
