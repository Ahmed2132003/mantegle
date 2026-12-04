import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import { useTranslation } from 'react-i18next';
import type { ProjectData } from '../../shared/ipc';
import { mediaStore as defaultMedia, projectStore as defaultProject } from '../store';
import { displayName } from '../store/mediaStore';
import type { MediaBinState, MediaItem } from '../store/mediaStore';
import { selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import type { FormState } from './formStore';
import { effectiveValue, fieldPath, isFieldVisible } from './model';
import type { ManifestField } from './model';

export interface FormRendererProps {
  store: StoreApi<FormState>;
  /** Override the app-wide stores (tests). */
  projectStore?: StoreApi<ProjectState>;
  mediaStore?: StoreApi<MediaBinState>;
}

interface ControlProps {
  id: string;
  field: ManifestField;
  value: unknown;
  onChange(value: unknown): void;
}

const pick = (lang: string, ar?: string, en?: string): string | undefined =>
  lang === 'ar' ? (ar ?? en) : (en ?? ar);

/** JSON editor for `advanced: raw-json` fields and unknown types. Invalid JSON is never committed. */
function RawJsonControl({ id, value, onChange }: ControlProps) {
  const { t } = useTranslation();
  const ser = value === undefined || value === null ? '' : JSON.stringify(value, null, 2);
  const [text, setText] = useState(ser);
  const [bad, setBad] = useState(false);
  const last = useRef(ser);
  useEffect(() => {
    if (ser !== last.current) {
      last.current = ser;
      setText(ser);
      setBad(false);
    }
  }, [ser]);
  return (
    <>
      <textarea
        id={`form-${id}`}
        data-testid={`input-${id}`}
        dir="ltr"
        rows={4}
        value={text}
        aria-invalid={bad}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (v.trim() === '') {
            setBad(false);
            last.current = '';
            onChange(undefined);
            return;
          }
          try {
            const parsed: unknown = JSON.parse(v);
            last.current = JSON.stringify(parsed, null, 2);
            setBad(false);
            onChange(parsed);
          } catch {
            setBad(true);
          }
        }}
      />
      {bad && (
        <div role="alert" data-testid={`input-${id}-invalid`}>
          {t('form.invalidJson')}
        </div>
      )}
    </>
  );
}

function ListControl(p: ControlProps) {
  const arr = Array.isArray(p.value) ? (p.value as unknown[]) : [];
  if (arr.length === 0 || !arr.every((n) => typeof n === 'number')) return <RawJsonControl {...p} />;
  return (
    <span>
      {arr.map((n, i) => (
        <input
          key={i}
          type="number"
          dir="ltr"
          step="any"
          data-testid={`input-${p.id}-${i}`}
          value={n as number}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (e.target.value !== '' && Number.isFinite(v)) {
              p.onChange(arr.map((x, j) => (j === i ? v : x)));
            }
          }}
        />
      ))}
    </span>
  );
}

function MediaControl({
  id,
  value,
  onChange,
  project,
  items,
}: ControlProps & { project: ProjectData | null; items: Record<string, MediaItem> }) {
  const { t } = useTranslation();
  const entries = project?.media ?? [];
  const current = typeof value === 'string' ? value : '';
  const match = current === '' ? undefined : entries.find((e) => items[e.id]?.source === current);
  const selectValue = match ? match.id : current === '' ? '' : '__current__';
  return (
    <>
      <select
        id={`form-${id}`}
        data-testid={`input-${id}`}
        value={selectValue}
        onChange={(e) => {
          const v = e.target.value;
          if (v === '') {
            onChange('');
            return;
          }
          const it = items[v];
          if (it !== undefined && it.state === 'ready' && it.source !== null) onChange(it.source);
        }}
      >
        <option value="">{t('form.mediaNone')}</option>
        {current !== '' && !match && <option value="__current__">{current}</option>}
        {entries.map((e) => {
          const it = items[e.id];
          const ready = it !== undefined && it.state === 'ready' && it.source !== null;
          const note = ready
            ? ''
            : it?.state === 'pending'
              ? ` (${t('form.mediaPending')})`
              : ` (${t('form.mediaMissing')})`;
          return (
            <option key={e.id} value={e.id} disabled={!ready}>
              {displayName(project, e)}
              {note}
            </option>
          );
        })}
      </select>
      <input
        type="text"
        dir="ltr"
        aria-label={t('form.mediaPath')}
        data-testid={`input-${id}-path`}
        value={current}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}

/** Font picker: the project's fonts (list_fonts, loaded once per store), a manual name/path input and the chosen name. */
function FontControl({ id, value, onChange, store }: ControlProps & { store: StoreApi<FormState> }) {
  const { t } = useTranslation();
  const fonts = useStore(store, (s) => s.fonts);
  useEffect(() => {
    void store.getState().loadFonts();
  }, [store]);
  const current = typeof value === 'string' ? value : '';
  const match = current === '' ? undefined : fonts?.find((f) => f.path === current);
  const shown = match?.name ?? (current.split(/[\\/]/).pop() ?? current).replace(/\.[^.]+$/, '');
  const commit = (v: string): void => onChange(v === '' ? undefined : v); // unset = the engine's default font
  return (
    <>
      <select
        id={`form-${id}`}
        data-testid={`input-${id}`}
        value={match ? match.path : current === '' ? '' : '__current__'}
        onChange={(e) => {
          if (e.target.value !== '__current__') commit(e.target.value);
        }}
      >
        <option value="">{t('form.fontDefault')}</option>
        {current !== '' && !match && <option value="__current__">{current}</option>}
        {(fonts ?? []).map((f) => (
          <option key={f.path} value={f.path}>
            {f.name}
          </option>
        ))}
      </select>
      <input
        type="text"
        dir="ltr"
        aria-label={t('form.fontPath')}
        data-testid={`input-${id}-path`}
        value={current}
        onChange={(e) => commit(e.target.value)}
      />
      {current !== '' && (
        <span data-testid={`input-${id}-preview`} dir="auto">
          {shown}
        </span>
      )}
    </>
  );
}

function FieldControl(
  p: ControlProps & {
    project: ProjectData | null;
    items: Record<string, MediaItem>;
    store: StoreApi<FormState>;
  },
): ReactNode {
  const { id, field, value, onChange } = p;
  const common = { id: `form-${id}`, 'data-testid': `input-${id}` };
  if (field.advanced === 'raw-json') return <RawJsonControl {...p} />;
  switch (field.type) {
    case 'text':
      return (
        <input
          {...common}
          type="text"
          dir="auto"
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'number':
    case 'time': // seconds, same control with a finer step
      return (
        <input
          {...common}
          type="number"
          dir="ltr"
          step={field.type === 'time' ? '0.1' : 'any'}
          min={field.min}
          max={field.max}
          value={typeof value === 'number' ? value : ''}
          onChange={(e) => {
            if (e.target.value === '') onChange(undefined);
            else if (Number.isFinite(Number(e.target.value))) onChange(Number(e.target.value));
          }}
        />
      );
    case 'bool':
      return (
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case 'enum': {
      const options = (field.options ?? []).map(String);
      const cur = value === undefined || value === null ? '' : String(value);
      return (
        <select {...common} value={cur} onChange={(e) => onChange(e.target.value)}>
          {!options.includes(cur) && <option value={cur}>{cur}</option>}
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    case 'color': {
      const text = typeof value === 'string' ? value : '';
      return (
        <>
          <input
            type="color"
            data-testid={`input-${id}-swatch`}
            value={/^#[0-9a-fA-F]{6}$/.test(text) ? text : '#000000'}
            onChange={(e) => onChange(e.target.value)}
          />
          <input
            {...common}
            type="text"
            dir="ltr"
            value={text}
            onChange={(e) => onChange(e.target.value)}
          />
        </>
      );
    }
    case 'trigger':
      // Seen in manifests/t3.json: default "" and the label "Trigger phrase" = a string. Any other value stays editable as JSON.
      return value === undefined || value === null || typeof value === 'string' ? (
        <input
          {...common}
          type="text"
          dir="auto"
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <RawJsonControl {...p} />
      );
    case 'font':
      return <FontControl {...p} />;
    case 'media':
      return <MediaControl {...p} />;
    case 'list':
      return <ListControl {...p} />;
    default:
      return <RawJsonControl {...p} />; // unknown type: never guess a widget
  }
}

export function FormRenderer({
  store,
  projectStore = defaultProject,
  mediaStore = defaultMedia,
}: FormRendererProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const manifest = useStore(store, (s) => s.manifest);
  const manifestError = useStore(store, (s) => s.manifestError);
  const selected = useStore(store, (s) => s.selected);
  const mapped = useStore(store, (s) => s.mapped);
  const validating = useStore(store, (s) => s.validating);
  const project = useStore(projectStore, selectProject);
  const items = useStore(mediaStore, (s) => s.items);

  if (project === null) return <div data-testid="form-no-project">{t('form.noProject')}</div>;
  if (selected === null) return <div data-testid="form-no-template">{t('form.noTemplate')}</div>;
  if (manifestError !== null || manifest === null) {
    return (
      <div data-testid="form-manifest-error" role="alert" dir="auto">
        {t('form.unsupported')}
        {manifestError ? ` (${manifestError.code})` : ''}
      </div>
    );
  }

  return (
    <form
      data-testid="form-renderer"
      data-template={manifest.templateId ?? ''}
      onSubmit={(e) => e.preventDefault()}
      style={{ padding: '4px 8px' }}
    >
      {validating && <div data-testid="form-validating">{t('form.validating')}</div>}
      {manifest.groups.map((g) => {
        const visible = g.fields.filter((f) => isFieldVisible(manifest, project.job, g, f));
        if (visible.length === 0) return null;
        return (
          <fieldset key={g.id} data-testid={`form-group-${g.id}`}>
            <legend dir="auto">{pick(lang, g.label_ar, g.label_en) ?? g.id}</legend>
            {visible.map((f) => {
              const path = fieldPath(manifest, g, f.path);
              const errors = mapped.byField[path] ?? [];
              return (
                <div key={path} data-testid={`field-${path}`} data-field-type={f.type}>
                  <label htmlFor={`form-${path}`} dir="auto">
                    {pick(lang, f.label_ar, f.label_en) ?? f.path}
                  </label>
                  <FieldControl
                    id={path}
                    field={f}
                    value={effectiveValue(manifest, project.job, g, f.path)}
                    project={project}
                    items={items}
                    store={store}
                    onChange={(v) => store.getState().setValue(path, v)}
                  />
                  {errors.length > 0 && (
                    <ul data-testid={`field-errors-${path}`} role="alert">
                      {errors.map((i, n) => (
                        <li key={n} dir="auto" data-severity={i.severity} data-code={i.code}>
                          {i.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </fieldset>
        );
      })}
      {mapped.unmapped.length > 0 && (
        <div data-testid="form-unmapped">
          <div>{t('form.otherIssues')}</div>
          <ul>
            {mapped.unmapped.map((i, n) => (
              <li key={n} dir="auto" data-severity={i.severity}>
                {i.path === '' ? '' : `${i.path}: `}
                {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}
