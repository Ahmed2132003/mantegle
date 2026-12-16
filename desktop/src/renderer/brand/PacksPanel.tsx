// Template packs in the editor (P52): install one into the project, add a style from it to the gallery, and export the
// styles you have saved as a pack of your own.
//
// Everything that decides anything happens in the engine: the panel only names files. An installed pack lives at
// <project>/packs/<name>/ and is read back from there, so the folder itself is the record.
import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { InstalledPack } from '../../shared/ipc';
import { joinPath, packExportPath, packFolder, packSlug } from './brandModel';

type Outcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

/** A saved style as `list_templates {include_saved: true}` reports it. */
export interface SavedStyle {
  id?: number | string;
  name: string;
  path?: string;
  saved?: boolean;
}

export interface PacksBridge {
  list(dir: string): Promise<Outcome<{ dir: string; packs: InstalledPack[] }>>;
  install(path: string, into: string): Promise<Outcome<{ name: string; license: string; files: string[] }>>;
  saveStyle(packDir: string, style: string): Promise<Outcome<{ path: string }>>;
  savedStyles(): Promise<Outcome<{ templates: SavedStyle[] }>>;
  exportPack(request: {
    path: string;
    name: string;
    styles: string[];
    license: string;
    version: number;
    notes: string;
  }): Promise<Outcome<{ path: string; document: Record<string, unknown> }>>;
  pick(kind: 'pack'): Promise<Outcome<string | null>>;
}

const notAvailable = { ok: false as const, error: { code: 'NO_BRIDGE', message: 'the app bridge is not available' } };

const defaultBridge: PacksBridge = {
  list: (dir) => window.mantegle?.rpc.invoke('packs_list', { dir }) ?? Promise.resolve(notAvailable),
  install: (path, into) => window.mantegle?.rpc.invoke('packs_install', { path, into }) ?? Promise.resolve(notAvailable),
  saveStyle: (packDir, style) =>
    window.mantegle?.rpc.invoke('packs_save_style', { pack_dir: packDir, style }) ?? Promise.resolve(notAvailable),
  savedStyles: () => window.mantegle?.rpc.invoke('list_templates', { include_saved: true }) ?? Promise.resolve(notAvailable),
  exportPack: (request) =>
    window.mantegle?.rpc.invoke('packs_export', request) ?? Promise.resolve(notAvailable),
  pick: (kind) => window.mantegleProject?.invoke('pickFile', { kind }) ?? Promise.resolve(notAvailable),
};

export function PacksPanel({
  folder,
  bridge = defaultBridge,
  style,
}: {
  folder: string | null;
  bridge?: PacksBridge;
  style?: CSSProperties;
}): JSX.Element {
  const [packs, setPacks] = useState<InstalledPack[]>([]);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [saved, setSaved] = useState<SavedStyle[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [packName, setPackName] = useState('');
  const [version, setVersion] = useState('1');
  const [license, setLicense] = useState('');
  const [notes, setNotes] = useState('');

  const packsDir = folder ? joinPath(folder, 'packs') : null;

  const refresh = useCallback(async (): Promise<void> => {
    if (!packsDir) {
      setPacks([]);
      return;
    }
    const listed = await bridge.list(packsDir);
    if (listed.ok) setPacks(listed.result.packs);
    else setMessage({ kind: 'error', text: `${listed.error.code}: ${listed.error.message}` });
  }, [bridge, packsDir]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const install = (): void => {
    if (!folder) return;
    void run(async () => {
      const picked = await bridge.pick('pack');
      if (!picked.ok) return setMessage({ kind: 'error', text: picked.error.message });
      if (!picked.result) return;
      // The file's own name is the folder: installing the same pack again replaces it instead of piling up copies.
      const stem = picked.result.split(/[\\/]/).pop() ?? 'pack';
      const into = packFolder(folder, stem.replace(/\.mtpack$/i, ''));
      const installed = await bridge.install(picked.result, into);
      if (!installed.ok) return setMessage({ kind: 'error', text: `${installed.error.code}: ${installed.error.message}` });
      await refresh();
      setMessage({
        kind: 'ok',
        text: `Installed ${installed.result.name} (licence: ${installed.result.license}) into ${into}.`,
      });
    });
  };

  const useStyle = (pack: InstalledPack, member: string): void => {
    void run(async () => {
      const result = await bridge.saveStyle(pack.folder, member);
      if (!result.ok) return setMessage({ kind: 'error', text: `${result.error.code}: ${result.error.message}` });
      setMessage({ kind: 'ok', text: `Added to your styles: ${result.result.path}` });
    });
  };

  const openExport = (): void => {
    void run(async () => {
      const listed = await bridge.savedStyles();
      if (!listed.ok) return setMessage({ kind: 'error', text: `${listed.error.code}: ${listed.error.message}` });
      const withPaths = listed.result.templates.filter((entry): entry is SavedStyle & { path: string } =>
        Boolean(entry.saved && entry.path),
      );
      setSaved(withPaths);
      setChosen(withPaths.map((entry) => entry.path));
      setExporting(true);
      if (!withPaths.length) setMessage({ kind: 'error', text: 'save a style first: a pack needs at least one' });
    });
  };

  const writePack = (): void => {
    if (!folder) return;
    const numeric = Number.parseInt(version, 10);
    void run(async () => {
      const path = packExportPath(folder, packName, Number.isFinite(numeric) ? numeric : 1);
      const result = await bridge.exportPack({
        path,
        name: packName.trim(),
        styles: chosen,
        license: license.trim(),
        version: Number.isFinite(numeric) ? numeric : 1,
        notes,
      });
      if (!result.ok) return setMessage({ kind: 'error', text: `${result.error.code}: ${result.error.message}` });
      setExporting(false);
      await refresh();
      setMessage({ kind: 'ok', text: `Wrote ${result.result.path}` });
    });
  };

  const canWrite = Boolean(folder && packName.trim() && license.trim() && chosen.length) && !busy;

  return (
    <section
      aria-label="template packs"
      data-testid="packs-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, ...style }}
    >
      <strong>Template packs</strong>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={install}
          disabled={busy || !folder}
          title={folder ? undefined : 'open or save a project first'}
        >
          Install pack...
        </button>
        <button
          type="button"
          onClick={openExport}
          disabled={busy || !folder}
          title={folder ? undefined : 'open or save a project first'}
        >
          Export my styles as a pack...
        </button>
      </div>

      {packs.length === 0 && folder && <p>No packs installed in this project.</p>}
      {packs.map((pack) => (
        <div key={pack.folder} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>
            {pack.name}
            {pack.version ? ` v${String(pack.version)}` : ''} - licence: {pack.license || 'none'}
            {pack.fonts.length + pack.images.length > 0
              ? `, ${pack.fonts.length} font(s), ${pack.images.length} image(s)`
              : ''}
          </span>
          {pack.error && <span role="alert">{pack.error}</span>}
          {pack.styles.map((member) => (
            <span key={member.path} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span>{member.name}</span>
              <button type="button" disabled={busy} onClick={() => useStyle(pack, member.path)}>
                Add to my styles
              </button>
            </span>
          ))}
        </div>
      ))}

      {exporting && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid currentColor', paddingTop: 6 }}>
          <label style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 78 }}>Pack name</span>
            <input aria-label="Pack name" value={packName} onChange={(e) => setPackName(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          </label>
          <label style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 78 }}>Version</span>
            <input aria-label="Version" value={version} onChange={(e) => setVersion(e.target.value)} style={{ width: 60 }} />
          </label>
          <label style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 78 }}>Licence</span>
            <input
              aria-label="Licence"
              value={license}
              placeholder="CC-BY-4.0, or all rights reserved"
              onChange={(e) => setLicense(e.target.value)}
              style={{ flex: 1, minWidth: 0 }}
            />
          </label>
          <label style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 78 }}>Notes</span>
            <input aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          </label>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {saved.map((entry) => {
              const path = entry.path as string;
              return (
                <label key={path} style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="checkbox"
                    aria-label={`Include ${entry.name}`}
                    checked={chosen.includes(path)}
                    onChange={(e) =>
                      setChosen((current) => (e.target.checked ? [...current, path] : current.filter((p) => p !== path)))
                    }
                  />
                  <span>{entry.name}</span>
                </label>
              );
            })}
          </div>
          {!license.trim() && <p role="status">A pack needs a licence: write one, or "all rights reserved".</p>}
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={writePack} disabled={!canWrite} title={canWrite ? undefined : 'a name, a licence and one style at least'}>
              Write pack
            </button>
            <button type="button" onClick={() => setExporting(false)} disabled={busy}>
              Cancel
            </button>
          </div>
          {folder && <span>{packExportPath(folder, packName || packSlug('pack'), Number.parseInt(version, 10) || 1)}</span>}
        </div>
      )}

      {busy && <p role="status">Working...</p>}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </section>
  );
}
