// Template/form state. The engine manifest is the source of truth; cfg edits go through the P14 project store
// (project.job + command stack), so every edit is undoable and persisted by the existing autosave.
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { MantegleApi, RpcErrorInfo, RpcMethods, RpcOutcome } from '../../shared/ipc';
import { selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { parseManifest, setByPath } from './model';
import type { Manifest } from './model';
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
  /** Reloads built-ins + saved styles; on failure the previous list stays (see `templatesError`). */
  loadTemplates(): Promise<void>;
  /** Loads the manifest and sets job.template_id (undoable). Resolves false when nothing was selected. */
  selectTemplate(entry: TemplateEntry): Promise<boolean>;
  /** Writes one field (full cfg path) as an undoable, mergeable command; undefined deletes the key. */
  setValue(path: string, value: unknown): void;
  validateNow(): Promise<void>;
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

  return createStore<FormState>()((set, get) => {
    const call = async <M extends EngineMethod>(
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
        const out = await call('get_manifest', { template_id: entry.id });
        if (run !== selSeq) return false;
        if (!out.ok) {
          // e.g. MANIFEST_UNKNOWN_TEMPLATE (Template 4): shown, cfg untouched.
          set({ selected: entry, manifest: null, manifestError: out.error, mapped: EMPTY_MAPPED });
          return false;
        }
        const manifest = parseManifest(out.result);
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
          },
          { label: 'template' },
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
