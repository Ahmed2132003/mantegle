import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { validateFileTemplate } from '../../shared/ipc';
import type { MantegleApi, MantegleQueueApi, QueueJob } from '../../shared/ipc';
import { projectStore } from '../store';
import { selectProject } from '../store/projectStore';

/** The export workflow is OFF unless localStorage 'mantegle.export' is '1'. */
export const EXPORT_FLAG_KEY = 'mantegle.export';
export function isExportEnabled(): boolean {
  try {
    return window.localStorage.getItem(EXPORT_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export interface ExportForm {
  preset: string;
  encoder: string;
  bestQuality: boolean;
  outputDir: string;
  fileName: string;
  quickTest: boolean;
  start: string;
  end: string;
}

/** Error codes (i18n keys under export.err.*); an empty list means the form may be queued. */
export function validateExport(f: ExportForm, hasProject: boolean): string[] {
  const e: string[] = [];
  if (!hasProject) e.push('noProject');
  if (f.outputDir.trim() === '') e.push('noFolder');
  if (validateFileTemplate(f.fileName) !== null) e.push('template');
  if (f.quickTest) {
    const s = Number(f.start);
    const n = Number(f.end);
    const ok = f.start.trim() !== '' && f.end.trim() !== '' && Number.isFinite(s) && Number.isFinite(n);
    if (!ok || s < 0 || n <= s) e.push('range');
  }
  return e;
}

export interface ExportProject {
  key: string;
  name: string;
  job: Record<string, unknown>;
}
export interface ExportDialogProps {
  project: ExportProject | null;
  rpc?: MantegleApi['rpc'];
  queue?: MantegleQueueApi;
  onClose?: () => void;
}

const initialForm: ExportForm = {
  preset: 'youtube_1080p',
  encoder: 'cpu',
  bestQuality: false,
  outputDir: '',
  fileName: '{project}_{preset}',
  quickTest: false,
  start: '0',
  end: '10',
};
const upsert = (jobs: QueueJob[], job: QueueJob): QueueJob[] =>
  jobs.some((j) => j.id === job.id) ? jobs.map((j) => (j.id === job.id ? job : j)) : [...jobs, job];

const panel: CSSProperties = {
  position: 'fixed',
  top: 48,
  insetInlineEnd: 16,
  width: 420,
  maxHeight: 'calc(100vh - 72px)',
  overflow: 'auto',
  zIndex: 60,
  padding: 16,
  borderRadius: 8,
  background: 'var(--panel-bg, #1f1f23)',
  color: 'var(--text, #eee)',
  border: '1px solid var(--border, #444)',
};
const field: CSSProperties = { display: 'grid', gap: 4, marginBottom: 8 };
const bar: CSSProperties = { height: 6, background: '#444', borderRadius: 3, overflow: 'hidden' };

export function ExportDialog({ project, rpc: rpcProp, queue: queueProp, onClose }: ExportDialogProps) {
  const { t } = useTranslation();
  const rpc = rpcProp ?? window.mantegle?.rpc;
  const queue = queueProp ?? window.mantegleQueue;
  const key = project?.key ?? null;
  const [form, setForm] = useState(initialForm);
  const [presets, setPresets] = useState<string[]>([]);
  const [hw, setHw] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [jobs, setJobs] = useState<QueueJob[]>([]);
  const [paused, setPaused] = useState(false);
  const [note, setNote] = useState('');
  const patch = (p: Partial<ExportForm>) => setForm((f) => ({ ...f, ...p }));

  const refresh = useCallback(async () => {
    if (!queue || key === null) return;
    const o = await queue.invoke('list', { project: key });
    if (o.ok) {
      setJobs(o.result.jobs);
      setPaused(o.result.paused);
    }
  }, [queue, key]);

  useEffect(() => {
    if (!rpc) return;
    let live = true;
    void rpc.invoke('list_presets').then((o) => {
      if (!live || !o.ok) return;
      const names = o.result.presets.map((p) => p.name);
      setPresets(names);
      setForm((f) => (names.includes(f.preset) ? f : { ...f, preset: names[0] ?? f.preset }));
    });
    void rpc.invoke('probe_encoders').then((o) => {
      if (live && o.ok) setHw(o.result.usable);
    });
    return () => {
      live = false;
    };
  }, [rpc]);

  useEffect(() => {
    if (!queue || key === null) return;
    let live = true;
    void refresh();
    const off = queue.onChange((job) => {
      if (live && job.project === key) setJobs((prev) => upsert(prev, job));
    });
    return () => {
      live = false;
      off();
    };
  }, [queue, key, refresh]);

  const add = async () => {
    const errs = validateExport(form, project !== null);
    setErrors(errs);
    if (errs.length > 0 || !queue || !project) return;
    const o = await queue.invoke('enqueue', {
      project: project.key,
      projectName: project.name,
      job: project.job,
      preset: form.preset,
      encoder: form.encoder,
      bestQuality: form.bestQuality,
      outputDir: form.outputDir.trim(),
      fileName: form.fileName.trim(),
      ...(form.quickTest ? { quickTest: { start: Number(form.start), end: Number(form.end) } } : {}),
    });
    if (o.ok) {
      setNote('');
      setJobs((j) => upsert(j, o.result));
    } else setNote(o.error.message);
  };
  const browse = async () => {
    const o = await queue?.invoke('pickFolder');
    if (o?.ok && o.result !== null) patch({ outputDir: o.result });
  };
  const run = async (method: 'cancel' | 'retry' | 'openFolder', id: string) => {
    if (!queue) return;
    const o = await queue.invoke(method, { id });
    setNote(o.ok ? '' : o.error.message);
    void refresh();
  };
  const resume = async () => {
    await queue?.invoke('resume');
    void refresh();
  };
  const copyLog = async (id: string) => {
    const o = await queue?.invoke('log', { id });
    if (!o?.ok) return;
    try {
      await navigator.clipboard.writeText(o.result);
      setNote(t('export.copied'));
    } catch {
      setNote(o.result);
    }
  };

  return (
    <div role="dialog" aria-label={t('export.title')} style={panel} data-testid="export-dialog">
      <h2 style={{ marginTop: 0 }}>{t('export.title')}</h2>
      {project === null && <p>{t('export.needSave')}</p>}
      <div style={field}>
        <label htmlFor="exp-preset">{t('export.preset')}</label>
        <select id="exp-preset" value={form.preset} onChange={(e) => patch({ preset: e.target.value })}>
          {(presets.length > 0 ? presets : [form.preset]).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>
      <div style={field}>
        <label htmlFor="exp-encoder">{t('export.encoder')}</label>
        <select id="exp-encoder" value={form.encoder} onChange={(e) => patch({ encoder: e.target.value })}>
          <option value="cpu">{t('export.cpu')}</option>
          {hw.length > 0 && <option value="auto">{t('export.auto')}</option>}
          {hw.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <label style={field}>
        <span>
          <input
            type="checkbox"
            checked={form.bestQuality}
            onChange={(e) => patch({ bestQuality: e.target.checked })}
          />{' '}
          {t('export.bestQuality')}
        </span>
      </label>
      <div style={field}>
        <label htmlFor="exp-folder">{t('export.folder')}</label>
        <div style={{ display: 'flex', gap: 4 }}>
          <input
            id="exp-folder"
            style={{ flex: 1 }}
            value={form.outputDir}
            onChange={(e) => patch({ outputDir: e.target.value })}
          />
          <button type="button" onClick={() => void browse()}>
            {t('export.browse')}
          </button>
        </div>
      </div>
      <div style={field}>
        <label htmlFor="exp-name">{t('export.fileName')}</label>
        <input id="exp-name" value={form.fileName} onChange={(e) => patch({ fileName: e.target.value })} />
        <small>{t('export.fileHint')}</small>
      </div>
      <label style={field}>
        <span>
          <input
            type="checkbox"
            checked={form.quickTest}
            onChange={(e) => patch({ quickTest: e.target.checked })}
          />{' '}
          {t('export.quickTest')}
        </span>
      </label>
      {form.quickTest && (
        <div style={{ ...field, gridTemplateColumns: '1fr 1fr' }}>
          <input
            aria-label={t('export.start')}
            inputMode="decimal"
            value={form.start}
            onChange={(e) => patch({ start: e.target.value })}
          />
          <input
            aria-label={t('export.end')}
            inputMode="decimal"
            value={form.end}
            onChange={(e) => patch({ end: e.target.value })}
          />
          <small style={{ gridColumn: '1 / -1' }}>{t('export.quickHint')}</small>
        </div>
      )}
      {errors.length > 0 && (
        <ul role="alert">
          {errors.map((c) => (
            <li key={c}>{t(`export.err.${c}`)}</li>
          ))}
        </ul>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void add()}>
          {t('export.add')}
        </button>
        {onClose && (
          <button type="button" onClick={onClose}>
            {t('export.close')}
          </button>
        )}
      </div>
      <h3>{t('export.queue')}</h3>
      {paused && jobs.some((j) => j.state === 'pending') && (
        <button type="button" onClick={() => void resume()}>
          {t('export.resume')}
        </button>
      )}
      {jobs.length === 0 && <p>{t('export.empty')}</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {jobs.map((j) => (
          <li key={j.id} data-testid={`job-${j.id}`} style={{ marginBottom: 10 }}>
            <div>
              {j.title} · {t(`export.state.${j.state}`)}
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(j.progress)}
              style={bar}
            >
              <div style={{ height: '100%', background: '#4a9eff', width: `${j.progress}%` }} />
            </div>
            {j.error && (
              <p role="alert">
                {j.error.code}: {j.error.message}
              </p>
            )}
            {j.warnings.length > 0 && (
              <p>
                {t('export.warnings')}: {j.warnings.join(' · ')}
              </p>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              {(j.state === 'pending' || j.state === 'running') && (
                <button type="button" onClick={() => void run('cancel', j.id)}>
                  {t('export.cancel')}
                </button>
              )}
              {(j.state === 'failed' || j.state === 'cancelled') && (
                <button type="button" onClick={() => void run('retry', j.id)}>
                  {t('export.retry')}
                </button>
              )}
              {j.state === 'done' && (
                <button type="button" onClick={() => void run('openFolder', j.id)}>
                  {t('export.openFolder')}
                </button>
              )}
              {(j.state === 'failed' || j.warnings.length > 0) && (
                <button type="button" onClick={() => void copyLog(j.id)}>
                  {t('export.copyLog')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {note !== '' && <p role="status">{note}</p>}
    </div>
  );
}

const baseName = (folder: string): string =>
  folder
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
    ?.replace(/\.mtproj$/i, '') ?? 'project';

/** Button + dialog wired to the open project (the key of a project is its folder). */
export function ExportWorkflow() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const folder = useStore(projectStore, (s) => s.folder);
  const job = useStore(projectStore, (s) => selectProject(s)?.job ?? null);
  const project: ExportProject | null =
    folder !== null && job !== null ? { key: folder, name: baseName(folder), job } : null;
  return (
    <>
      <button
        type="button"
        data-testid="export-open"
        style={{ position: 'fixed', insetInlineEnd: 16, bottom: 16, zIndex: 50 }}
        onClick={() => setOpen(true)}
      >
        {t('export.open')}
      </button>
      {open && <ExportDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}
