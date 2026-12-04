// Captions panel: SRT import/export, cue table, keyword markup, manifest-driven caption style, RTL preview, validation.
// Changes reach the project through projectStore.edit (one history step per apply / style change).
// OFF unless enabled: see isCaptionsEnabled().
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { projectStore, selectProject, useProjectStore } from '../store';
import type { ProjectState } from '../store/projectStore';
import { toFileUrl } from '../preview/previewSupport';
import {
  applyKeywords,
  isRtlText,
  kwSequences,
  parseMarkup,
  splitKeywords,
  toggleHighlight,
} from './markup';
import {
  addCue,
  decodeSrtBytes,
  deleteCue,
  formatTimestamp,
  mergeCues,
  parseSrt,
  parseTimestamp,
  serializeSrt,
  splitCue,
  updateCue,
  validateCues,
} from './srt';
import type { Cue, EditResult, SrtIssue } from './srt';

export interface CaptionsIo {
  readText?: (path: string) => Promise<string>;
  /** Must create missing folders. */
  writeText?: (path: string, text: string) => Promise<void>;
}
export interface ManifestField {
  path: string;
  type: string;
  label_ar?: string;
  label_en?: string;
  default?: unknown;
  min?: number;
  max?: number;
  options?: string[];
}
export interface ManifestLike {
  groups?: { scope?: string; fields?: ManifestField[] }[];
}
export type StyleField = ManifestField & { key: string };

export interface CaptionsPanelProps {
  project?: { job: Record<string, unknown>; folder: string | null };
  edit?: ProjectState['edit'];
  io?: CaptionsIo;
  loadManifest?: (templateId: number) => Promise<ManifestLike | null>;
  confirm?: (message: string) => boolean;
  /** Called after captions were applied to the project (the preview refreshes from the job change). */
  onApplied?: () => void;
  style?: CSSProperties;
}

interface Status {
  kind: 'ok' | 'error';
  text: string;
}

export function isCaptionsEnabled(): boolean {
  try {
    return window.localStorage.getItem('mantegle.captions') === '1';
  } catch {
    return false;
  }
}

/** Style controls = job-scope manifest fields 'captions[].<key>' (the srt path itself excluded). Nothing else is invented. */
export function captionStyleFields(m: ManifestLike | null | undefined): StyleField[] {
  const out: StyleField[] = [];
  for (const g of m?.groups ?? []) {
    if (g.scope !== 'job') continue;
    for (const f of g.fields ?? []) {
      const key = /^captions\[\]\.([A-Za-z_]\w*)$/.exec(f.path)?.[1];
      if (key && key !== 'srt' && ['text', 'number', 'bool', 'enum', 'color'].includes(f.type)) {
        out.push({ ...f, key });
      }
    }
  }
  return out;
}

const readViaFetch = async (path: string): Promise<string> => {
  const res = await fetch(toFileUrl(path));
  return decodeSrtBytes(await res.arrayBuffer());
};

function setStreamKey(
  job: Record<string, unknown>,
  idx: number,
  key: string,
  value: unknown,
): void {
  if (!Array.isArray(job['captions'])) job['captions'] = [];
  const caps = job['captions'] as unknown[];
  while (caps.length <= idx) caps.push({});
  const s = caps[idx];
  if (s && typeof s === 'object') (s as Record<string, unknown>)[key] = value;
  else caps[idx] = { [key]: value };
}

let counter = 0;
function nextPath(folder: string, prev: string): string {
  const base =
    (prev.split(/[\\/]/).pop() ?? '').replace(/\.srt$/i, '').replace(/\.edit-[0-9a-z]+$/, '') ||
    'captions';
  const tag = `${Date.now().toString(36)}${(counter++).toString(36)}`;
  return `${folder.replace(/[\\/]+$/, '')}/captions/${base}.edit-${tag}.srt`;
}

const camel = (code: string): string => code.replace(/-(\w)/g, (_m, c: string) => c.toUpperCase());
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function TimeField(props: {
  value: number;
  onCommit: (v: number) => void;
  testId: string;
  label: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft === null ? null : parseTimestamp(draft);
  const bad = draft !== null && parsed === null;
  const commit = (): void => {
    if (draft === null) return;
    if (parsed !== null) {
      props.onCommit(parsed);
      setDraft(null);
    }
  };
  return (
    <input
      dir="ltr"
      data-testid={props.testId}
      aria-label={props.label}
      aria-invalid={bad}
      value={draft ?? formatTimestamp(props.value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
      style={{ width: 112, outline: bad ? '2px solid #d33' : undefined }}
    />
  );
}

export function CaptionsPanel(props: CaptionsPanelProps = {}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const job = props.project ? props.project.job : (stored?.job ?? null);
  const folder = props.project ? props.project.folder : storedFolder;

  const deps = useRef(props);
  deps.current = props;
  const [streamIdx, setStreamIdx] = useState(0);
  const [cues, setCues] = useState<Cue[]>([]);
  const [parseIssues, setParseIssues] = useState<SrtIssue[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [fields, setFields] = useState<StyleField[]>([]);
  const appliedPath = useRef('');
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const fileRef = useRef<HTMLInputElement>(null);

  const rawCaps = job?.['captions'];
  const caps = Array.isArray(rawCaps) ? (rawCaps as unknown[]) : [];
  const legacy = rawCaps != null && !Array.isArray(rawCaps);
  const capAt = caps[streamIdx];
  const stream = capAt && typeof capAt === 'object' ? (capAt as Record<string, unknown>) : null;
  const srtPath = str(stream?.['srt']) ?? '';
  const tid = job?.['template_id'];
  const templateId = typeof tid === 'number' ? tid : null;

  const fail = (text: string): void => setStatus({ kind: 'error', text });
  const confirmFn = (m: string): boolean =>
    (deps.current.confirm ?? ((x: string) => window.confirm(x)))(m);

  useEffect(() => {
    let alive = true;
    if (srtPath !== appliedPath.current) {
      setCues([]);
      setParseIssues([]);
      setSel(null);
      setChecked(new Set());
      setDirty(false);
      if (srtPath) {
        const read = deps.current.io?.readText ?? readViaFetch;
        read(srtPath)
          .then((txt) => {
            if (!alive) return;
            const r = parseSrt(txt);
            setCues(r.cues);
            setParseIssues(r.issues.filter((i) => !i.cue));
          })
          .catch((e: unknown) => {
            if (alive) fail(e instanceof Error ? e.message : String(e));
          });
      }
    }
    return () => {
      alive = false;
    };
  }, [srtPath]);

  useEffect(() => {
    let alive = true;
    const load = deps.current.loadManifest;
    if (templateId === null || !load) setFields([]);
    else {
      void load(templateId)
        .then((m) => {
          if (alive) setFields(captionStyleFields(m));
        })
        .catch(() => {
          if (alive) setFields([]);
        });
    }
    return () => {
      alive = false;
    };
  }, [templateId]);

  const cueIssues = useMemo(() => validateCues(cues), [cues]);
  const issues: SrtIssue[] = [...parseIssues, ...cueIssues];
  const blocking = cueIssues.some((i) => i.severity === 'error');
  const selCue = cues.find((c) => c.id === sel) ?? cues[0];

  const run = (fn: (c: readonly Cue[]) => EditResult): void => {
    const res = fn(cues);
    if (res.error) {
      fail(t(`captions.err.${camel(res.error)}`, res.error));
      return;
    }
    setCues(res.cues);
    setDirty(true);
    setStatus(null);
    if (res.id) setSel(res.id);
  };
  const patch = (id: string, p: Partial<Pick<Cue, 'start' | 'end' | 'text'>>): void => {
    setCues((c) => updateCue(c, id, p));
    setDirty(true);
  };

  const doEdit = (recipe: (j: Record<string, unknown>) => void, label: string): void =>
    (deps.current.edit ?? projectStore.getState().edit)(
      (d) => recipe(d.job as Record<string, unknown>),
      { label },
    );

  const setStyle = (key: string, value: unknown): void => {
    if (legacy || !stream) return fail(t('captions.legacy', 'Unsupported captions format'));
    doEdit((j) => setStreamKey(j, streamIdx, key, value), 'caption style');
  };

  const apply = (): void => {
    if (legacy) return fail(t('captions.legacy', 'Unsupported captions format'));
    if (blocking) return fail(t('captions.blocked', 'Fix the validation errors before applying'));
    const writer = deps.current.io?.writeText;
    if (!writer) return fail(t('captions.noWriter', 'Saving caption files is not available'));
    if (!folder) return fail(t('captions.noProject', 'Open a project to apply captions'));
    const text = serializeSrt(cues);
    const idx = streamIdx;
    const prev = srtPath;
    setBusy(true);
    chain.current = chain.current.then(async () => {
      try {
        const path = nextPath(folder, prev);
        await writer(path, text);
        appliedPath.current = path;
        doEdit((j) => setStreamKey(j, idx, 'srt', path), 'captions');
        setDirty(false);
        setStatus({ kind: 'ok', text: t('captions.applied', 'Captions applied') });
        deps.current.onApplied?.();
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    });
  };

  const onImport = (e: ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (dirty && !confirmFn(t('captions.confirmImport', 'Replace the unsaved caption edits?')))
      return;
    void f
      .arrayBuffer()
      .then((buf) => {
        const r = parseSrt(decodeSrtBytes(buf));
        setCues(r.cues);
        setParseIssues(r.issues.filter((i) => !i.cue));
        setSel(r.cues[0]?.id ?? null);
        setChecked(new Set());
        setDirty(true);
        setStatus(null);
      })
      .catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
  };

  const onExport = (): void => {
    const url = URL.createObjectURL(
      new Blob([serializeSrt(cues)], { type: 'text/plain;charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'captions.srt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleCheck = (id: string): void =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const tokens = selCue
    ? applyKeywords(parseMarkup(selCue.text), kwSequences(splitKeywords(str(stream?.['keywords']))))
    : [];
  const rtl = isRtlText(tokens.map(([w]) => w).join(' '));
  const color = str(stream?.['color']) ?? '#ffffff';
  const hlColor = str(stream?.['hl_color']) ?? '#00b8ff';
  const size = typeof stream?.['size'] === 'number' ? Math.min(stream['size'], 40) : 28;

  const control = (f: StyleField): ReactNode => {
    const cur = stream?.[f.key] ?? f.default;
    const id = `captions-style-${f.key}`;
    if (f.type === 'bool') {
      return (
        <input
          type="checkbox"
          data-testid={id}
          checked={cur === true}
          onChange={(e) => setStyle(f.key, e.target.checked)}
        />
      );
    }
    if (f.type === 'enum') {
      return (
        <select
          data-testid={id}
          value={typeof cur === 'string' ? cur : ''}
          onChange={(e) => setStyle(f.key, e.target.value)}
        >
          {(f.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    if (f.type === 'number') {
      return (
        <input
          type="number"
          step="any"
          data-testid={id}
          min={f.min}
          max={f.max}
          value={typeof cur === 'number' ? cur : ''}
          onChange={(e) => {
            const v = e.target.value;
            const n = Number(v);
            if (v !== '' && Number.isFinite(n))
              setStyle(f.key, Math.min(f.max ?? n, Math.max(f.min ?? n, n)));
          }}
        />
      );
    }
    return (
      <input
        type="text"
        dir="auto"
        data-testid={id}
        value={typeof cur === 'string' ? cur : ''}
        onChange={(e) => setStyle(f.key, e.target.value)}
      />
    );
  };

  const grid: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'auto 112px 112px 1fr auto',
    gap: 4,
    alignItems: 'center',
  };

  return (
    <section
      className="panel panel--captions"
      data-testid="captions-panel"
      style={{ overflow: 'auto', ...props.style }}
    >
      <div
        className="panel__title"
        style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}
      >
        <span>{t('captions.title', 'Captions')}</span>
        {caps.length > 1 && (
          <select
            data-testid="captions-stream"
            aria-label={t('captions.stream', 'Caption track')}
            value={streamIdx}
            onChange={(e) => {
              if (
                dirty &&
                !confirmFn(t('captions.confirmSwitch', 'Discard the unsaved caption edits?'))
              )
                return;
              appliedPath.current = '';
              setStreamIdx(Number(e.target.value));
            }}
          >
            {caps.map((_c, i) => (
              <option key={i} value={i}>{`#${i + 1}`}</option>
            ))}
          </select>
        )}
        <button
          type="button"
          data-testid="captions-import"
          onClick={() => fileRef.current?.click()}
        >
          {t('captions.import', 'Import SRT')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".srt,text/plain"
          hidden
          data-testid="captions-import-input"
          onChange={onImport}
        />
        <button type="button" data-testid="captions-export" onClick={onExport}>
          {t('captions.export', 'Export SRT')}
        </button>
        <button
          type="button"
          data-testid="captions-add"
          onClick={() => run((c) => addCue(c, sel ?? undefined))}
        >
          {t('captions.add', 'Add cue')}
        </button>
        <button
          type="button"
          data-testid="captions-merge"
          disabled={checked.size !== 2}
          onClick={() => {
            const [a, b] = Array.from(checked);
            run((c) => mergeCues(c, a ?? '', b ?? ''));
            setChecked(new Set());
          }}
        >
          {t('captions.merge', 'Merge selected')}
        </button>
        <button type="button" data-testid="captions-apply" disabled={busy} onClick={apply}>
          {t('captions.apply', 'Apply')}
        </button>
        {status && (
          <span
            data-testid="captions-status"
            role="status"
            style={{ color: status.kind === 'error' ? '#d33' : undefined }}
          >
            {status.text}
          </span>
        )}
      </div>

      {legacy && (
        <div data-testid="captions-legacy">
          {t('captions.legacy', 'Unsupported captions format')}
        </div>
      )}
      {!stream && !legacy && (
        <div data-testid="captions-nostream">
          {t('captions.noStream', 'No caption track in this project yet')}
        </div>
      )}

      {fields.length > 0 && stream && (
        <div
          data-testid="captions-style"
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: 4 }}
        >
          {fields.map((f) => (
            <label key={f.key}>
              {(lang === 'ar' ? f.label_ar : f.label_en) ?? f.key} {control(f)}
            </label>
          ))}
        </div>
      )}

      <div
        data-testid="captions-preview"
        dir={rtl ? 'rtl' : 'ltr'}
        style={{
          padding: 8,
          textAlign: 'center',
          fontSize: size,
          background: '#000',
          color,
          minHeight: 40,
        }}
      >
        {tokens.map(([w, hl], i) => (
          <span
            key={i}
            data-hl={hl ? '1' : '0'}
            style={{ color: hl ? hlColor : color, fontWeight: hl ? 700 : 400 }}
          >
            {i > 0 ? ' ' : ''}
            {w}
          </span>
        ))}
      </div>
      {selCue && (
        <div
          data-testid="captions-chips"
          style={{ display: 'flex', gap: 4, flexWrap: 'wrap', padding: 4 }}
          title={t('captions.highlight', 'Highlight words')}
        >
          {parseMarkup(selCue.text).map(([w, hl], i) => (
            <button
              key={i}
              type="button"
              data-testid={`captions-chip-${i}`}
              aria-pressed={hl}
              onClick={() => patch(selCue.id, { text: toggleHighlight(selCue.text, i) })}
            >
              {w}
            </button>
          ))}
        </div>
      )}

      <div data-testid="captions-table" style={{ padding: 4 }}>
        {cues.map((c, i) => {
          const own = cueIssues.filter((x) => x.cue === c.id || x.other === c.id);
          return (
            <div
              key={c.id}
              data-testid={`captions-row-${i}`}
              data-id={c.id}
              style={{
                ...grid,
                background: c.id === selCue?.id ? 'var(--color-accent-soft)' : undefined,
              }}
            >
              <input
                type="checkbox"
                data-testid={`captions-check-${i}`}
                aria-label={t('captions.select', 'Select')}
                checked={checked.has(c.id)}
                onChange={() => toggleCheck(c.id)}
              />
              <TimeField
                testId={`captions-start-${i}`}
                label={t('captions.start', 'Start')}
                value={c.start}
                onCommit={(v) => patch(c.id, { start: v })}
              />
              <TimeField
                testId={`captions-end-${i}`}
                label={t('captions.end', 'End')}
                value={c.end}
                onCommit={(v) => patch(c.id, { end: v })}
              />
              <input
                dir="auto"
                data-testid={`captions-text-${i}`}
                aria-label={t('captions.text', 'Text')}
                aria-invalid={own.length > 0}
                title={own.map((x) => x.message).join('\n')}
                value={c.text}
                onFocus={() => setSel(c.id)}
                onChange={(e) => patch(c.id, { text: e.target.value })}
              />
              <span>
                <button
                  type="button"
                  data-testid={`captions-split-${i}`}
                  onClick={() => run((x) => splitCue(x, c.id))}
                >
                  {t('captions.split', 'Split')}
                </button>
                <button
                  type="button"
                  data-testid={`captions-delete-${i}`}
                  onClick={() => {
                    setCues((x) => deleteCue(x, c.id));
                    setDirty(true);
                  }}
                >
                  {t('captions.delete', 'Delete')}
                </button>
              </span>
            </div>
          );
        })}
      </div>

      {issues.length > 0 && (
        <ul data-testid="captions-issues" style={{ margin: 0, padding: '4px 20px' }}>
          {issues.map((i, k) => (
            <li key={k} data-testid={`captions-issue-${i.code}`} data-severity={i.severity}>
              <strong>{t(`captions.issue.${camel(i.code)}`, i.code)}</strong> — {i.message}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
