// Template/form state. The engine manifest is the source of truth; cfg edits go through the P14 project store
// (project.job + command stack), so every edit is undoable and persisted by the existing autosave.
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { MantegleApi, RpcErrorInfo, RpcMethods, RpcOutcome } from '../../shared/ipc';
import { selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { TEMPLATE_NAMESPACES, fieldPath, getByPath, parseManifest, setByPath } from './model';
import type { Manifest, Obj } from './model';
import { EMPTY_MAPPED, mapIssues, toIssues } from './validation';
import type { Issue, MappedIssues } from './validation';

export const VALIDATE_DEBOUNCE_MS = 300;

/** One gallery card: a built-in template or a saved style (list_templates entry). */
export interface TemplateEntry {
  /** Template the entry opens with (get_manifest id). */
  id: number;
  name: string;
  desc: string;
  comingSoon: boolean;
  saved: boolean;
  path?: string | undefined;
  status?: string | undefined;
}

export const entryKey = (e: TemplateEntry): string => (e.saved ? `saved:${e.path ?? e.name}` : `t:${e.id}`);

export function toTemplateEntries(raw: readonly unknown[]): TemplateEntry[] {
  const out: TemplateEntry[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    const id = o['id'];
    if (typeof id !== 'number' || !Number.isInteger(id)) continue;
    out.push({
      id,
      name: typeof o['name'] === 'string' && o['name'] !== '' ? o['name'] : `Template ${id}`,
      desc: typeof o['desc'] === 'string' ? o['desc'] : '',
      comingSoon: o['coming_soon'] === true,
      saved: o['saved'] === true,
      path: typeof o['path'] === 'string' ? o['path'] : undefined,
      status: typeof o['status'] === 'string' ? o['status'] : undefined,
    });
  }
  return out;
}

type CallMethod = EngineMethod | 'get_saved_template' | 'save_template' | 'list_fonts';

/** One font of the project's fonts folder (list_fonts). */
export interface FontEntry {
  name: string;
  file: string;
  path: string;
}

const isRec = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const strOf = (o: Obj | null, k: string): string =>
  o !== null && typeof o[k] === 'string' ? (o[k] as string) : '';

export function toFontEntries(raw: readonly unknown[]): FontEntry[] {
  const out: FontEntry[] = [];
  for (const r of raw) {
    const o = isRec(r) ? r : null;
    const path = typeof r === 'string' ? r : strOf(o, 'path');
    if (path === '') continue;
    const file = strOf(o, 'file') || (path.split(/[\\/]/).pop() ?? path);
    const name = strOf(o, 'name') || file.replace(/\.[^.]+$/, '');
    out.push({ name, file, path });
  }
  return out;
}

export type SaveStyleResult = { ok: true; path: string } | { ok: false; error: RpcErrorInfo };

/** The job keys a saved template (templates/*.json) shares with a job, each with the shape it must have to be copied. */
const STYLE_KEYS: Record<'canvas' | 'video_box' | 'background' | 'layers', (v: unknown) => boolean> = {
  canvas: Array.isArray,
  video_box: isRec,
  background: isRec,
  layers: Array.isArray,
};
const STYLE_NAMES = Object.keys(STYLE_KEYS) as (keyof typeof STYLE_KEYS)[];

/** Job -> saved-template dict: template_id, canvas, video_box, background, layers and the template's own namespace. */
export function styleFromJob(job: Obj): Obj {
  const tpl: Obj = {};
  const tid = job['template_id'];
  if (typeof tid === 'number' && Number.isInteger(tid) && tid >= 1 && tid <= 5) tpl['template_id'] = tid;
  for (const k of STYLE_NAMES) {
    const v = job[k];
    if (v !== undefined && STYLE_KEYS[k](v)) tpl[k] = v;
  }
  const ns = typeof tid === 'number' ? TEMPLATE_NAMESPACES[tid] : undefined;
  const nsv = ns === undefined ? undefined : job[ns];
  if (ns !== undefined && isRec(nsv)) {
    tpl[ns] = nsv;
    if (tid === 3) tpl['t3_style'] = true; // saved-template schema: t3_style requires template_id 3 and t3
  }
  return tpl;
}

/** Copies a saved style into a job (call inside an edit recipe): only keys the style has, in the right shape. */
export function applyStyle(job: Obj, id: number, style: Obj): void {
  for (const k of STYLE_NAMES) {
    const v = style[k];
    if (v !== undefined && STYLE_KEYS[k](v)) job[k] = v;
  }
  const ns = TEMPLATE_NAMESPACES[id];
  const nsv = ns === undefined ? undefined : style[ns];
  if (ns !== undefined && isRec(nsv)) job[ns] = nsv;
}

/** A seeded array or object must not alias the manifest's own value. */
function copyDefault(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(copyDefault);
  return isRec(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyDefault(x)])) : v;
}

/**
 * Fills a job with the manifest's own defaults (call inside an edit recipe, after applyStyle): every field the job does
 * not carry yet, so a freshly picked template is a valid job without the user typing each key by hand. A value the job
 * already has is left alone, and so is a saved style's own value, because the style was applied first. Fields of list
 * items ("captions[].srt") belong to the list module and a null default means unset: both are skipped.
 */
export function seedDefaults(job: Obj, m: Manifest): void {
  for (const g of m.groups) {
    for (const f of g.fields) {
      if (f.default === undefined || f.default === null || f.path.includes('[]')) continue;
      const path = fieldPath(m, g, f.path);
      if (getByPath(job, path) !== undefined) continue;
      setByPath(job, path, copyDefault(f.default));
    }
  }
}

/**
 * A template's canvas when its own manifest carries no canvas field. The engine requires a canvas on every job
 * (mt/engine/schema.py REQUIRED_KEYS) and reads it in every render path, but Templates 2, 3 and 4 never ask for one:
 * mt/templates/t2_lime.py (t2_ask_config) and mt/templates/t3 (_base_tpl) fix 1080x1920, and Template 4 derives it from
 * t4_canvas, whose 'auto' fallback is 1080x1920. So a fresh job for them never validated until the canvas was typed by hand.
 */
const TEMPLATE_CANVAS: Readonly<Record<number, readonly [number, number]>> = {
  2: [1080, 1920],
  3: [1080, 1920],
  5: [1080, 1920],
};

/** Seeds the template's own canvas when neither the manifest nor the job already carries one (never overwrites). */
export function seedTemplateCanvas(job: Obj, templateId: number): void {
  const canvas = TEMPLATE_CANVAS[templateId];
  if (canvas === undefined || getByPath(job, 'canvas') !== undefined) return;
  setByPath(job, 'canvas', [...canvas]);
}

export interface FormDeps {
  project: StoreApi<ProjectState>;
  rpc: () => MantegleApi['rpc'] | undefined;
  debounceMs?: number;
}

export interface FormState {
  templates: TemplateEntry[];
  loading: boolean;
  templatesError: RpcErrorInfo | null;
  selected: TemplateEntry | null;
  manifest: Manifest | null;
  manifestError: RpcErrorInfo | null;
  issues: Issue[];
  mapped: MappedIssues;
  validating: boolean;
  validationError: RpcErrorInfo | null;
  /** Installed fonts from list_fonts (null until loaded); loaded lazily, once per store. */
  fonts: FontEntry[] | null;
  fontsError: RpcErrorInfo | null;
  savingStyle: boolean;
  /** Last failed saveCurrentAsStyle (e.g. TEMPLATE_EXISTS); cleared by the next attempt. */
  styleError: RpcErrorInfo | null;
  /** Reloads built-ins + saved styles; on failure the previous list stays (see `templatesError`). */
  loadTemplates(): Promise<void>;
  /** Loads the manifest and sets job.template_id (undoable). Resolves false when nothing was selected. */
  selectTemplate(entry: TemplateEntry): Promise<boolean>;
  /** Writes one field (full cfg path) as an undoable, mergeable command; undefined deletes the key. */
  setValue(path: string, value: unknown): void;
  validateNow(): Promise<void>;
  /** Lazy, cached list_fonts; a failure leaves `fonts` null so a later call retries. */
  loadFonts(): Promise<void>;
  /** Builds a saved-template dict from the current job and saves it (save_template), then reloads the gallery. */
  saveCurrentAsStyle(name: string, overwrite?: boolean): Promise<SaveStyleResult>;
  dispose(): void;
}

type EngineMethod = 'list_templates' | 'get_manifest' | 'validate';
const fail = (code: string, message: string): { ok: false; error: RpcErrorInfo } => ({
  ok: false,
  error: { code, message },
});

export function createFormStore(deps: FormDeps): StoreApi<FormState> {
  const delay = deps.debounceMs ?? VALIDATE_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let valSeq = 0;
  let selSeq = 0;
  let unsub: () => void = () => undefined;
  let fontsP: Promise<void> | null = null;

  return createStore<FormState>()((set, get) => {
    const call = async <M extends CallMethod>(
      method: M,
      params: RpcMethods[M]['params'],
    ): Promise<RpcOutcome<RpcMethods[M]['result']>> => {
      const rpc = deps.rpc();
      if (!rpc) return fail('NO_API', 'the engine API is not available');
      try {
        return await rpc.invoke(method, params);
      } catch (e) {
        return fail('RPC_FAILED', e instanceof Error ? e.message : String(e));
      }
    };
    const clearTimer = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };

    const validateNow = async (): Promise<void> => {
      clearTimer();
      const run = ++valSeq; // a response of an older run is discarded below
      const job = selectProject(deps.project.getState())?.job;
      if (!job) {
        set({ issues: [], mapped: EMPTY_MAPPED, validating: false, validationError: null });
        return;
      }
      set({ validating: true });
      const out = await call('validate', { job });
      if (run !== valSeq) return;
      if (!out.ok) {
        set({ validating: false, validationError: out.error }); // keep the last known issues
        return;
      }
      const issues = toIssues(out.result.issues);
      set({
        validating: false,
        validationError: null,
        issues,
        mapped: mapIssues(issues, get().manifest),
      });
    };

    const schedule = (): void => {
      clearTimer();
      valSeq++; // anything still in flight belongs to an older job
      timer = setTimeout(() => {
        timer = null;
        void validateNow();
      }, delay);
    };

    // Any cfg change (form edit, undo/redo, open/new project) re-validates, debounced.
    let lastJob = selectProject(deps.project.getState())?.job;
    unsub = deps.project.subscribe((s) => {
      const job = selectProject(s)?.job;
      if (job === lastJob) return;
      lastJob = job;
      schedule();
    });

    return {
      templates: [],
      loading: false,
      templatesError: null,
      selected: null,
      manifest: null,
      manifestError: null,
      issues: [],
      mapped: EMPTY_MAPPED,
      validating: false,
      validationError: null,
      fonts: null,
      fontsError: null,
      savingStyle: false,
      styleError: null,

      loadTemplates: async () => {
        set({ loading: true });
        const out = await call('list_templates', { include_saved: true });
        if (!out.ok) {
          set({ loading: false, templatesError: out.error });
          return;
        }
        set({ loading: false, templatesError: null, templates: toTemplateEntries(out.result.templates) });
      },

      selectTemplate: async (entry) => {
        if (entry.comingSoon) return false;
        const run = ++selSeq;
        const saved = entry.saved && entry.path !== undefined;
        const out = saved
          ? await call('get_saved_template', { path: entry.path as string })
          : await call('get_manifest', { template_id: entry.id });
        if (run !== selSeq) return false;
        if (!out.ok) {
          // e.g. MANIFEST_UNKNOWN_TEMPLATE (Template 4): shown, cfg untouched.
          set({ selected: entry, manifest: null, manifestError: out.error, mapped: EMPTY_MAPPED });
          return false;
        }
        const result = out.result as Obj;
        const manifest = parseManifest(saved ? result['manifest'] : result);
        const style = saved && isRec(result['template']) ? result['template'] : null;
        if (manifest === null) {
          set({
            selected: entry,
            manifest: null,
            manifestError: { code: 'MANIFEST_INVALID', message: 'the manifest has no usable groups' },
            mapped: EMPTY_MAPPED,
          });
          return false;
        }
        set({
          selected: entry,
          manifest,
          manifestError: null,
          mapped: mapIssues(get().issues, manifest),
        });
        deps.project.getState().edit(
          (d) => {
            if (entry.id === 1) delete d.job['template_id']; // Template 1 jobs carry no template_id
            else d.job['template_id'] = entry.id;
            if (style !== null) applyStyle(d.job, entry.id, style);
            seedDefaults(d.job, manifest); // after the style, so a saved style's own values win
            seedTemplateCanvas(d.job, entry.id); // Templates 2/3/4 carry no canvas field of their own
          },
          { label: saved ? 'style' : 'template' },
        );
        schedule();
        return true;
      },

      setValue: (path, value) => {
        deps.project.getState().edit(
          (d) => {
            setByPath(d.job, path, value);
          },
          { label: `form:${path}`, mergeKey: `form:${path}` },
        );
      },

      loadFonts: () => {
        if (get().fonts !== null) return Promise.resolve();
        if (fontsP === null) {
          fontsP = (async () => {
            const out = await call('list_fonts', undefined);
            fontsP = null; // a failure stays retryable; a success is cached in `fonts`
            if (out.ok) set({ fonts: toFontEntries(out.result.fonts), fontsError: null });
            else set({ fontsError: out.error });
          })();
        }
        return fontsP;
      },

      saveCurrentAsStyle: async (name, overwrite = false) => {
        if (get().savingStyle) {
          return { ok: false, error: { code: 'BUSY', message: 'a style is already being saved' } };
        }
        const failWith = (error: RpcErrorInfo): SaveStyleResult => {
          set({ savingStyle: false, styleError: error });
          return { ok: false, error };
        };
        const trimmed = name.trim();
        if (trimmed === '') return failWith({ code: 'NAME_REQUIRED', message: 'a style name is required' });
        const job = selectProject(deps.project.getState())?.job;
        if (!job) return failWith({ code: 'NO_PROJECT', message: 'open a project first' });
        set({ savingStyle: true, styleError: null });
        const template = styleFromJob(job);
        const out = await call(
          'save_template',
          overwrite ? { name: trimmed, template, overwrite: true } : { name: trimmed, template },
        );
        if (!out.ok) return failWith(out.error);
        set({ savingStyle: false });
        await get().loadTemplates();
        return { ok: true, path: out.result.path };
      },

      validateNow,
      dispose: () => {
        clearTimer();
        valSeq++;
        selSeq++;
        unsub();
      },
    };
  });
}
