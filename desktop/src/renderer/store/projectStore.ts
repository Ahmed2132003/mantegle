// Zustand store for the open project: typed project IPC, undo/redo history, debounced autosave.
// Saves are serialised through one chain, so autosave and a manual save never overlap.
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Draft } from 'immer';
import { emptyProject } from '../../shared/ipc';
import type {
  MantegleProjectApi,
  MediaStatus,
  OpenResult,
  ProjectData,
  ProjectMethodName,
  ProjectMethods,
  RecentProject,
  RecoverySnapshot,
  RpcErrorInfo,
} from '../../shared/ipc';
import { applyEdit, canRedo, canUndo, createHistory, redo, undo } from './commandStack';
import type { EditOptions, History } from './commandStack';

export const AUTOSAVE_MS = 2000;
/** Delay before an edit is mirrored into the recovery snapshot (coalesces bursts such as drags). */
export const RECOVERY_MS = 250;

export interface StoreDeps {
  api: () => MantegleProjectApi | undefined;
  autosaveMs?: number;
  recoveryMs?: number;
  now?: () => number;
}

export interface ProjectState {
  folder: string | null;
  history: History<ProjectData> | null;
  media: MediaStatus[];
  warnings: string[];
  /** A snapshot newer than the saved project, found on open; accept or discard it. */
  recovery: RecoverySnapshot | null;
  recent: RecentProject[];
  dirty: boolean;
  error: RpcErrorInfo | null;
  /** Each async action resolves true on success, false on failure or a cancelled dialog (see `error`). */
  newProject(path?: string): Promise<boolean>;
  open(path?: string): Promise<boolean>;
  save(): Promise<boolean>;
  saveAs(path?: string): Promise<boolean>;
  edit(recipe: (draft: Draft<ProjectData>) => void, opts?: EditOptions): void;
  undo(): void;
  redo(): void;
  relink(id: string, path: string): Promise<boolean>;
  /** Re-checks which media files exist (also used by the Media Bin after imports and undo/redo). */
  refreshMedia(): Promise<void>;
  /** Make the recovery snapshot the project (and save it). */
  acceptRecovery(): Promise<boolean>;
  /** Drop the recovery snapshot and keep the saved project. */
  discardRecovery(): Promise<boolean>;
  loadRecent(): Promise<void>;
  /** Save now if anything is pending (use before closing / switching project). */
  flush(): Promise<void>;
  dispose(): void;
}

export const selectProject = (s: ProjectState): ProjectData | null => s.history?.present ?? null;
export const selectCanUndo = (s: ProjectState): boolean => s.history !== null && canUndo(s.history);
export const selectCanRedo = (s: ProjectState): boolean => s.history !== null && canRedo(s.history);

const pathParam = (path?: string): { path?: string } => (path === undefined ? {} : { path });

export function createProjectStore(deps: StoreDeps): StoreApi<ProjectState> {
  const delay = deps.autosaveMs ?? AUTOSAVE_MS;
  const recoveryDelay = deps.recoveryMs ?? RECOVERY_MS;
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  return createStore<ProjectState>()((set, get) => {
    const cancelTimer = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      // A pending snapshot would be older than the save that follows; the save also removes the file.
      if (recoveryTimer !== null) clearTimeout(recoveryTimer);
      recoveryTimer = null;
    };

    const run = async <M extends ProjectMethodName>(
      method: M,
      params?: ProjectMethods[M]['params'],
    ): Promise<{ result: ProjectMethods[M]['result'] } | null> => {
      const api = deps.api();
      if (!api) {
        set({ error: { code: 'NO_API', message: 'the project API is not available' } });
        return null;
      }
      const out = await api.invoke(method, params);
      if (!out.ok) {
        set({ error: out.error });
        return null;
      }
      set({ error: null });
      return { result: out.result };
    };

    const persist = (): Promise<boolean> => {
      const p = chain.then(async () => {
        const h = get().history;
        if (!h || get().folder === null) return false;
        const snap = h.present;
        const r = await run('save', { project: snap });
        if (!r) return false;
        set((s) => ({ dirty: s.history?.present !== snap, folder: r.result.folder }));
        return true;
      });
      chain = p.catch(() => false);
      return p;
    };

    const schedule = (): void => {
      cancelTimer();
      timer = setTimeout(() => {
        timer = null;
        void persist();
      }, delay);
      // Crash protection: mirror the unsaved state into the recovery snapshot long before the autosave tick.
      recoveryTimer = setTimeout(
        () => {
          recoveryTimer = null;
          const h = get().history;
          if (h && get().dirty && get().folder !== null)
            void run('writeRecovery', { project: h.present });
        },
        Math.min(recoveryDelay, delay),
      );
    };

    const refreshMedia = async (): Promise<void> => {
      const h = get().history;
      if (!h) return;
      const r = await run('checkMedia', { project: h.present });
      if (r) set({ media: r.result });
    };

    const load = (r: OpenResult): void => {
      cancelTimer();
      set({
        folder: r.folder,
        history: createHistory(r.project),
        media: r.media,
        warnings: r.warnings,
        recovery: r.recovery ?? null,
        dirty: r.migrated, // a migrated project is written back (old file is backed up) on the next save
      });
    };

    const step = (fn: (h: History<ProjectData>) => History<ProjectData>): void => {
      const h = get().history;
      if (!h) return;
      const next = fn(h);
      if (next === h) return;
      set({ history: next, dirty: true });
      schedule();
    };

    return {
      folder: null,
      history: null,
      media: [],
      warnings: [],
      recovery: null,
      recent: [],
      dirty: false,
      error: null,

      newProject: async (path) => {
        await get().flush();
        const r = await run('create', { ...pathParam(path), project: emptyProject() });
        if (!r || r.result === null) return false;
        load(r.result);
        return true;
      },
      open: async (path) => {
        await get().flush();
        const r = await run('open', pathParam(path));
        if (!r || r.result === null) return false;
        load(r.result);
        return true;
      },
      save: async () => {
        cancelTimer();
        if (get().folder === null) return get().saveAs();
        return persist();
      },
      saveAs: async (path) => {
        cancelTimer();
        const h = get().history;
        if (!h) return false;
        const r = await run('saveAs', { project: h.present, ...pathParam(path) });
        if (!r || r.result === null) return false;
        const snap = h.present;
        set((s) => ({
          folder: r.result?.folder ?? s.folder,
          history: s.history && { ...s.history, present: r.result?.project ?? s.history.present },
          dirty: s.history?.present !== snap,
        }));
        await refreshMedia();
        return true;
      },
      edit: (recipe, opts = {}) => step((h) => applyEdit(h, recipe, { now: now(), ...opts })),
      undo: () => step(undo),
      redo: () => step(redo),
      relink: async (id, path) => {
        const h = get().history;
        if (!h) return false;
        const r = await run('relink', { project: h.present, id, path });
        if (!r) return false;
        get().edit(
          (d) => {
            d.media = r.result.media;
          },
          { label: 'relink' },
        );
        await refreshMedia();
        return true;
      },
      refreshMedia,
      acceptRecovery: async () => {
        if (get().recovery === null) return false;
        cancelTimer();
        const r = await run('applyRecovery');
        if (!r) return false;
        set({
          folder: r.result.folder,
          history: createHistory(r.result.project),
          recovery: null,
          dirty: false,
        });
        await refreshMedia();
        return true;
      },
      discardRecovery: async () => {
        if (get().recovery === null) return false;
        const r = await run('discardRecovery');
        if (!r) return false;
        set({ recovery: null });
        return true;
      },
      loadRecent: async () => {
        if (!deps.api()) return;
        const r = await run('recent');
        if (r) set({ recent: r.result });
      },
      flush: async () => {
        cancelTimer();
        if (get().dirty && get().folder !== null) await persist();
        else await chain;
      },
      dispose: cancelTimer,
    };
  });
}
