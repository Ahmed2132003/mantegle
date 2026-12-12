// B-roll panel (P36): suggestions from the engine, synced to the timeline's moments, with a preview, one-click insert
// (T4 b-roll module or a card), the attribution export, the API key setting and the offline message.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { MantegleApi, ProjectData } from '../../shared/ipc';
import { projectStore, selectProject, useProjectStore } from '../store';
import { captionsIo } from '../captions/captionsIo';
import {
  attributionCsv,
  attributionMarkdown,
  attributionOf,
  defaultInsert,
  formatTime,
  insertCandidate,
  offlineReason,
  parseSuggestions,
  providerFor,
  projectAttribution,
  readPexelsKey,
  writePexelsKey,
} from './brollModel';
import type { BrollCandidate, BrollSuggestion, ProviderSpec } from './brollModel';

export const BROLL_PANEL_KEY = 'mantegle.broll';

/** Off by default: localStorage 'mantegle.broll' = '1'. */
export function isBrollPanelEnabled(): boolean {
  try {
    return window.localStorage.getItem(BROLL_PANEL_KEY) === '1';
  } catch {
    return false;
  }
}

export interface BrollPanelProps {
  project?: { job: Record<string, unknown>; folder: string | null };
  edit?: (recipe: (draft: ProjectData) => void) => void;
  rpc?: () => MantegleApi['rpc'] | undefined;
  /** Jump the preview to a suggestion's moment. */
  onJump?: (sourceSeconds: number) => void;
  /** Hands the attribution file to the app (a save dialog); the panel only builds the text. */
  onExportAttribution?: (name: string, text: string) => void;
  io?: { readText?: (path: string) => Promise<string> };
  style?: CSSProperties;
}

const wordsPathOf = (job: Record<string, unknown> | null): string | null => {
  const caps = job?.['captions'];
  if (!Array.isArray(caps) || caps.length === 0) return null;
  const p = (caps[0] as Record<string, unknown> | null)?.['words_json'];
  return typeof p === 'string' && p !== '' ? p : null;
};

export function BrollPanel(props: BrollPanelProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const storedEdit = useProjectStore((s) => s.edit);
  const project = props.project ?? (stored ? { job: stored.job, folder: storedFolder } : null);
  const edit = props.edit ?? storedEdit;
  const io = props.io ?? captionsIo;
  const job = project?.job ?? null;

  const [key, setKey] = useState(() => readPexelsKey());
  const [localRoot, setLocalRoot] = useState('');
  const [rows, setRows] = useState<BrollSuggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ row: number; cand: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const inserted = projectAttribution(job);
  useEffect(() => {
    setRows(null);
    setSelected(null);
    setSavedPath(null);
  }, [project?.folder]);

  const rpc = useMemo(() => (props.rpc ? props.rpc() : window.mantegle?.rpc), [props]);
  const spec: ProviderSpec | null = providerFor(key, localRoot.trim() === '' ? null : localRoot.trim());
  const offline = offlineReason(spec, rpc !== undefined);

  const words = wordsPathOf(job);
  const kind = job ? defaultInsert(job) : 'card';
  const canInsert = [2, 3, 5].includes(Number(job?.template_id));

  useEffect(() => {
    writePexelsKey(key);
  }, [key]);

  const suggest = useCallback(async (): Promise<void> => {
    setError(null);
    if (!rpc) {
      setError(t('broll.offline.engineDown'));
      return;
    }
    if (!words || !io.readText) {
      setError(t('broll.needsTranscript'));
      return;
    }
    if (!spec) {
      setError(t('broll.offline.noProvider'));
      return;
    }
    setBusy(true);
    try {
      const text = await io.readText(words);
      const out = await rpc.invoke('suggest_broll', { words: JSON.parse(text) as never, provider: spec as never, per_cue: 3 });
      if (!out.ok) {
        setError(out.error.code === 'NO_API_KEY' ? t('broll.offline.noKey') : out.error.message);
        return;
      }
      if (!props.project && projectStore.getState().folder !== project?.folder) return;
      setSelected(null);
      setRows(parseSuggestions(out.result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [io, project?.folder, props.project, rpc, spec, t, words]);

  const insert = async (row: BrollSuggestion, cand: BrollCandidate): Promise<void> => {
    const folder = project?.folder;
    const api = window.mantegleProject;
    if (busy || !canInsert || !folder || !api || !rpc || !edit) return;
    setError(null);
    setBusy(true);
    try {
      const downloaded = await rpc.invoke('download_broll', { candidate: { ...cand }, cache_dir: `${folder}/cache` });
      if (!downloaded.ok) throw new Error(downloaded.error.message);
      const copied = await api.invoke('importBroll', { folder, path: downloaded.result.file });
      if (!copied.ok) throw new Error(copied.error.message);
      if (!props.project && projectStore.getState().folder !== folder) return;
      const path = copied.result.path;
      const hold = Math.min(3, Math.max(1, row.end - row.start));
      edit((draft) => {
        const next = insertCandidate(draft.job, { ...cand, preview_url: path }, { start: row.start, hold, slot: 1 }, kind);
        next.broll_attribution = [...projectAttribution(next), attributionOf(cand, path)];
        // Reapply the active assets filter after appending the current record.
        draft.job = { ...next, broll_attribution: projectAttribution(next) };
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportAttribution = async (format: 'csv' | 'md'): Promise<void> => {
    const text = format === 'csv' ? attributionCsv(inserted) : attributionMarkdown(inserted);
    if (props.onExportAttribution) {
      props.onExportAttribution(`broll-attribution.${format}`, text);
      return;
    }
    if (!project?.folder || !window.mantegleProject) return;
    setSaving(true);
    setSavedPath(null);
    setError(null);
    try {
      const out = await window.mantegleProject.invoke('saveBrollAttribution', { folder: project.folder, format, text });
      if (!out.ok) throw new Error(out.error.message);
      if (out.result) setSavedPath(out.result.path);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  return (
    <section data-testid="broll-panel" style={{ padding: 8, ...props.style }}>
      <header style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <strong>{t('broll.title')}</strong>
        <span style={{ flex: 1 }} />
        <button type="button" data-testid="broll-suggest" onClick={() => void suggest()} disabled={busy || offline !== null}>
          {busy ? t('broll.running') : t('broll.suggest')}
        </button>
        <button type="button" data-testid="broll-export-csv" onClick={() => void exportAttribution('csv')} disabled={saving || inserted.length === 0}>
          {t('broll.exportCsv')}
        </button>
        <button type="button" data-testid="broll-export-md" onClick={() => void exportAttribution('md')} disabled={saving || inserted.length === 0}>
          {t('broll.exportMd')}
        </button>
      </header>

      <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
        <input
          type="password"
          data-testid="broll-key"
          placeholder={t('broll.keyPlaceholder')}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          style={{ flex: 1 }}
        />
        <input
          type="text"
          data-testid="broll-local-root"
          placeholder={t('broll.localRoot')}
          value={localRoot}
          onChange={(e) => setLocalRoot(e.target.value)}
          style={{ flex: 1 }}
        />
      </div>

      {offline !== null && (
        <p data-testid="broll-offline" role="status" style={{ fontSize: 12, opacity: 0.85 }}>
          {t(`broll.offline.${offline}`)}
        </p>
      )}
      {error !== null && (
        <p data-testid="broll-error" role="alert" style={{ fontSize: 12 }}>
          {error}
        </p>
      )}

      {rows && rows.length > 0 && !canInsert && <p role="status">{t('broll.unsupportedTemplate')}</p>}

      {rows !== null && rows.length === 0 && <p style={{ fontSize: 12 }}>{t('broll.empty')}</p>}

      {rows !== null && rows.length > 0 && (
        <ul data-testid="broll-rows" style={{ margin: 0, paddingInlineStart: 16, maxHeight: 260, overflowY: 'auto' }}>
          {rows.map((row, i) => (
            <li key={`${row.start}-${row.query}-${i}`} data-testid={`broll-row-${i}`} style={{ marginBottom: 6 }}>
              <button type="button" onClick={() => props.onJump?.(row.start)} data-testid={`broll-jump-${i}`}>
                {formatTime(row.start)} → {formatTime(row.end)}
              </button>{' '}
              <span style={{ fontSize: 12, opacity: 0.85 }}>{row.query}</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                {row.candidates.map((cand, j) => (
                  <span key={`${cand.id}-${j}`} style={{ fontSize: 11 }}>
                    <button
                      type="button"
                      data-testid={`broll-pick-${i}-${j}`}
                      onClick={() => setSelected({ row: i, cand: j })}
                      aria-pressed={selected?.row === i && selected?.cand === j}
                    >
                      {cand.credit || cand.id}
                    </button>{' '}
                    <span data-testid={`broll-license-${i}-${j}`}>{cand.license}</span>{' '}
                    <button type="button" data-testid={`broll-insert-${i}-${j}`} onClick={() => void insert(row, cand)} disabled={busy || !canInsert || !project?.folder || !window.mantegleProject}>
                      {t(kind === 'broll' ? 'broll.insertBroll' : 'broll.insertCard')}
                    </button>
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}

      {selected !== null && rows !== null && (
        <div data-testid="broll-preview" style={{ marginTop: 6 }}>
          <img
            src={rows[selected.row].candidates[selected.cand].thumb || rows[selected.row].candidates[selected.cand].preview_url}
            alt=""
            style={{ maxWidth: 240, maxHeight: 135, objectFit: 'cover' }}
          />
        </div>
      )}

      {savedPath && <p role="status">{t('broll.savedAttribution', { path: savedPath })}</p>}

      {inserted.length > 0 && (
        <p data-testid="broll-inserted" style={{ fontSize: 11, opacity: 0.85 }}>
          {t('broll.insertedCount', { count: inserted.length })}
        </p>
      )}
    </section>
  );
}

/** The store the panel uses when mounted without props. */
export const brollPanelStore = projectStore;
