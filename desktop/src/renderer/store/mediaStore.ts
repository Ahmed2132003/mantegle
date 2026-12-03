// Media Bin store. The project (P14) stays the single source of truth for WHICH media exist (project.media) and for
// display names (project.ui.mediaNames); this store only tracks per-file processing: probe -> thumbnails / waveform / proxy.
// Item states: pending (probing) | ready (probed; derived assets may still run, see `tasks`) | error (probe failed or file missing).
// Generated files live under <project folder>/cache (the engine writes there through the `cache_dir` RPC parameter).
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type {
  CacheCleanupItem,
  ImportMode,
  ImportResult,
  ImportSkip,
  MantegleApi,
  MantegleProjectApi,
  MediaEntry,
  ProjectData,
  RpcErrorInfo,
  RpcMethodName,
  RpcMethods,
  RpcOutcome,
  SidecarEvent,
} from '../../shared/ipc';
import type { ProjectState } from './projectStore';

type Obj = Record<string, unknown>;

export type MediaItemState = 'pending' | 'ready' | 'error';
export type AssetKind = 'thumbnails' | 'waveform' | 'proxy';
/** idle = not started yet (queued); progress is 0..1 or null when unknown. */
export type AssetStatus = 'idle' | 'running' | 'done' | 'error';
export type MediaView = 'grid' | 'list';

export interface AssetTask {
  status: AssetStatus;
  progress: number | null;
  error: RpcErrorInfo | null;
}
export interface MediaInfo {
  w: number;
  h: number;
  fps: number;
  duration: number;
  audio: boolean;
}
export interface ThumbStrip {
  path: string;
  n: number;
  thumbW: number;
  thumbH: number;
  width: number;
}
export interface MediaAssets {
  thumbnails: ThumbStrip | null;
  waveform: { peaks: number[]; duration: number } | null;
  proxy: { path: string; w: number; h: number; duration: number } | null;
}
export interface MediaItem {
  id: string;
  state: MediaItemState;
  /** Absolute file the engine reads (null = missing). */
  source: string | null;
  info: MediaInfo | null;
  error: RpcErrorInfo | null;
  tasks: Record<AssetKind, AssetTask>;
  assets: MediaAssets;
  /** Bumped whenever the item is (re)started; results of an older generation are discarded. */
  gen: number;
}

export const THUMB_COUNT = 8;
export const THUMB_HEIGHT = 90;
export const WAVE_BUCKETS = 200;
export const CACHE_DIR_NAME = 'cache';

export interface MediaDeps {
  project: StoreApi<ProjectState>;
  rpc: () => MantegleApi['rpc'] | undefined;
  api: () => MantegleProjectApi | undefined;
  /** window.mantegle.onEvent for sidecar progress events; absent or undefined = progress stays unknown (no-op). */
  events?: () => MantegleApi['onEvent'] | undefined;
}

export interface MediaBinState {
  items: Record<string, MediaItem>;
  view: MediaView;
  /** Copy puts files under <project>/media, link keeps them where they are. Default: link. */
  importMode: ImportMode;
  /** Files skipped by the last import (duplicates, missing files, ...). */
  notices: ImportSkip[];
  lastError: RpcErrorInfo | null;
  setView(view: MediaView): void;
  setImportMode(mode: ImportMode): void;
  /** No paths = native dialog. Resolves null when cancelled or failed (see `lastError`). */
  importFiles(paths?: readonly string[]): Promise<ImportResult | null>;
  /** Reconciles items with project.media (runs automatically on every project change). */
  sync(): void;
  retry(id: string): Promise<void>;
  rename(id: string, name: string): boolean;
  remove(id: string): boolean;
  /** No path = native dialog (first file). */
  relink(id: string, path?: string): Promise<boolean>;
  /** Hook for sidecar progress events. */
  setProgress(id: string, kind: AssetKind, fraction: number): void;
  /** Resolves when no probing or asset generation is running. */
  idle(): Promise<void>;
  dispose(): void;
}

/** <project folder>/cache, written with the separator style of the folder itself. */
export function cacheDirFor(folder: string): string {
  const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return folder.replace(/[\\/]+$/, '') + sep + CACHE_DIR_NAME;
}

export function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const toError = (e: unknown): RpcErrorInfo => ({
  code: 'RPC_FAILED',
  message: e instanceof Error ? e.message : String(e),
});
const guard = <T>(p: Promise<RpcOutcome<T>>): Promise<RpcOutcome<T>> =>
  p.catch((e: unknown) => ({ ok: false as const, error: toError(e) }));

/** Display names live in project.ui.mediaNames (persisted by P14); the file name is the default. */
export function mediaNames(project: ProjectData | null): Record<string, string> {
  const raw = project?.ui['mediaNames'];
  return isObj(raw) ? (raw as Record<string, string>) : {};
}
export function displayName(project: ProjectData | null, entry: MediaEntry): string {
  const n = mediaNames(project)[entry.id];
  return typeof n === 'string' && n !== ''
    ? n
    : baseName(entry.path !== '' ? entry.path : entry.originalPath);
}

const idleTask = (): AssetTask => ({ status: 'idle', progress: null, error: null });
export const blankItem = (id: string, source: string | null, gen: number): MediaItem => ({
  id,
  state: 'pending',
  source,
  info: null,
  error: null,
  gen,
  tasks: { thumbnails: idleTask(), waveform: idleTask(), proxy: idleTask() },
  assets: { thumbnails: null, waveform: null, proxy: null },
});
const missingItem = (id: string, gen: number): MediaItem => ({
  ...blankItem(id, null, gen),
  state: 'error',
  error: { code: 'MEDIA_MISSING', message: 'the media file was not found' },
});

export function createMediaStore(deps: MediaDeps): StoreApi<MediaBinState> {
  let genCounter = 0;
  let builtFor: string | null = null;
  let refreshing = false;
  let assetChain: Promise<unknown> = Promise.resolve();
  let importChain: Promise<unknown> = Promise.resolve();
  const running = new Set<Promise<unknown>>();
  /** Latest probe/asset run per item id, so a cache cleanup can wait for a removed item's running call. */
  const inflight = new Map<string, Promise<unknown>>();
  /** Removed items whose generated cache is deleted once that removal has been saved (see flushCleanup). */
  const pending = new Map<string, CacheCleanupItem>();
  /** progressId -> the item asset call it belongs to; an entry lives only while that call is in flight. */
  const routes = new Map<string, { id: string; gen: number; kind: AssetKind }>();
  let progressCounter = 0;

  return createStore<MediaBinState>()((set, get) => {
    const track = <T>(p: Promise<T>): Promise<T> => {
      running.add(p);
      const done = (): void => {
        running.delete(p);
      };
      p.then(done, done);
      return p;
    };

    const call = async <M extends RpcMethodName>(
      method: M,
      params: RpcMethods[M]['params'],
    ): Promise<RpcOutcome<RpcMethods[M]['result']>> => {
      const rpc = deps.rpc();
      if (!rpc) {
        return { ok: false, error: { code: 'NO_API', message: 'the engine RPC is not available' } };
      }
      return guard(rpc.invoke(method, params));
    };

    /** Applies `fn` to the item only while it still exists in the same generation (removed/restarted items are ignored). */
    const patch = (id: string, gen: number, fn: (it: MediaItem) => MediaItem): void => {
      set((s) => {
        const it = s.items[id];
        if (!it || it.gen !== gen) return s;
        return { items: { ...s.items, [id]: fn(it) } };
      });
    };
    const withTask = (it: MediaItem, kind: AssetKind, t: AssetTask): MediaItem => ({
      ...it,
      tasks: { ...it.tasks, [kind]: t },
    });
    const alive = (id: string, gen: number): boolean => get().items[id]?.gen === gen;

    const asset = async (
      id: string,
      gen: number,
      kind: AssetKind,
      fetch: (progressId: string) => Promise<RpcOutcome<Obj>>,
      pick: (r: Obj) => Partial<MediaAssets>,
    ): Promise<void> => {
      patch(id, gen, (it) => withTask(it, kind, { status: 'running', progress: 0, error: null }));
      // The sidecar echoes this id in its progress events (docs/RPC.md), which is how events find their item.
      const progressId = `pg${++progressCounter}`;
      routes.set(progressId, { id, gen, kind });
      const out = await fetch(progressId).finally(() => {
        routes.delete(progressId);
      });
      patch(id, gen, (it) =>
        out.ok
          ? {
              ...withTask(it, kind, { status: 'done', progress: 1, error: null }),
              assets: { ...it.assets, ...pick(out.result) },
            }
          : withTask(it, kind, { status: 'error', progress: null, error: out.error }),
      );
    };

    const process = async (id: string): Promise<void> => {
      const it = get().items[id];
      const folder = deps.project.getState().folder;
      if (!it || it.source === null || folder === null) return;
      const { gen, source } = it;
      const cache = cacheDirFor(folder);
      const probed = await call('probe', { path: source, cache_dir: cache });
      if (!probed.ok) {
        patch(id, gen, (x) => ({ ...x, state: 'error', error: probed.error }));
        return;
      }
      const r = probed.result;
      const info: MediaInfo = {
        w: num(r.w),
        h: num(r.h),
        fps: num(r.fps),
        duration: num(r.duration),
        audio: Boolean(r.audio),
      };
      patch(id, gen, (x) => ({ ...x, state: 'ready', info, error: null }));
      const video = info.w > 0 && info.h > 0;
      const jobs: Array<() => Promise<void>> = [];
      if (video) {
        jobs.push(() =>
          asset(
            id,
            gen,
            'thumbnails',
            (progressId) =>
              call('thumbnails', {
                src: source,
                n: THUMB_COUNT,
                height: THUMB_HEIGHT,
                cache_dir: cache,
                progressId,
              }),
            (t) => ({
              thumbnails: {
                path: str(t['path']),
                n: num(t['n']),
                thumbW: num(t['thumb_w']),
                thumbH: num(t['thumb_h']),
                width: num(t['width']),
              },
            }),
          ),
        );
      }
      if (info.audio) {
        jobs.push(() =>
          asset(
            id,
            gen,
            'waveform',
            (progressId) =>
              call('waveform', {
                src: source,
                buckets: WAVE_BUCKETS,
                cache_dir: cache,
                progressId,
              }),
            (w) => ({
              waveform: {
                peaks: Array.isArray(w['peaks'])
                  ? w['peaks'].filter((v): v is number => typeof v === 'number')
                  : [],
                duration: num(w['duration']),
              },
            }),
          ),
        );
      }
      if (video) {
        jobs.push(() =>
          asset(
            id,
            gen,
            'proxy',
            (progressId) => call('make_proxy', { src: source, cache_dir: cache, progressId }),
            (p) => ({
              proxy: {
                path: str(p['path']),
                w: num(p['w']),
                h: num(p['h']),
                duration: num(p['duration']),
              },
            }),
          ),
        );
      }
      // Probing runs at once for every item; generation is queued so the sidecar handles one file at a time.
      const queued = assetChain.then(async () => {
        for (const job of jobs) {
          if (!alive(id, gen)) return;
          await job();
        }
      });
      assetChain = queued.catch(() => undefined);
      await queued;
    };

    /** Runs process(id) and remembers it, so a cache cleanup can wait for it. */
    const start = (id: string): Promise<void> => {
      const p = track(process(id));
      inflight.set(id, p);
      const clear = (): void => {
        if (inflight.get(id) === p) inflight.delete(id);
      };
      p.then(clear, clear);
      return p;
    };

    const refresh = async (): Promise<void> => {
      if (refreshing) return;
      refreshing = true;
      try {
        await deps.project.getState().refreshMedia();
      } finally {
        refreshing = false;
      }
    };

    const sync = (): void => {
      const ps = deps.project.getState();
      const entries = ps.history?.present.media ?? [];
      const statuses = new Map(ps.media.map((m) => [m.id, m]));
      if (entries.some((e) => !statuses.has(e.id))) void refresh();
      // A different project folder means a different cache: everything is rebuilt there.
      const reset = ps.folder !== builtFor;
      builtFor = ps.folder;
      const prev = get().items;
      const next: Record<string, MediaItem> = {};
      const todo: string[] = [];
      for (const e of entries) {
        const old = reset ? undefined : prev[e.id];
        const st = statuses.get(e.id);
        if (!st) {
          next[e.id] = old ?? blankItem(e.id, null, ++genCounter);
          continue;
        }
        const source = st.status === 'ok' ? st.resolved : null;
        if (source === null) {
          next[e.id] =
            old && old.source === null && old.error?.code === 'MEDIA_MISSING'
              ? old
              : missingItem(e.id, ++genCounter);
        } else if (old && old.source === source) {
          next[e.id] = old;
        } else {
          next[e.id] = blankItem(e.id, source, ++genCounter);
          todo.push(e.id);
        }
      }
      const same =
        Object.keys(next).length === Object.keys(prev).length &&
        Object.entries(next).every(([k, v]) => prev[k] === v);
      if (!same) set({ items: next });
      for (const id of todo) void start(id);
    };

    const unsubscribe = deps.project.subscribe((s, prev) => {
      if (
        s.folder !== prev.folder ||
        s.media !== prev.media ||
        s.history?.present.media !== prev.history?.present.media
      ) {
        sync();
      }
    });

    /**
     * Cache cleanup rule: the generated files of a removed item are deleted when the project save that persists the removal
     * completes (autosave, manual save or flush). A removal that was undone before that is skipped. Files of removals that are
     * never saved (project closed first) stay in <project>/cache: they are regenerable and a later save of that project does not
     * know them. Best effort: a failed call keeps the item pending for the next save.
     */
    const flushCleanup = async (): Promise<void> => {
      const api = deps.api();
      const ps = deps.project.getState();
      if (!api || ps.folder === null || pending.size === 0) return;
      const mediaIds = (): Set<string> =>
        new Set((deps.project.getState().history?.present.media ?? []).map((e) => e.id));
      const present = mediaIds();
      const ids: string[] = [];
      for (const id of [...pending.keys()]) {
        if (present.has(id)) pending.delete(id);
        else ids.push(id);
      }
      if (ids.length === 0) return;
      // a still-running probe or asset call of a removed item may yet write cache files: let it finish first
      await Promise.all(ids.map((id) => inflight.get(id)?.catch(() => undefined)));
      if (deps.project.getState().folder !== ps.folder) return;
      const back = mediaIds();
      const gone = ids.filter((id) => pending.has(id) && !back.has(id));
      const items = gone.flatMap((id) => {
        const it = pending.get(id);
        return it === undefined ? [] : [it];
      });
      if (items.length === 0) return;
      const out = await guard(api.invoke('cleanupCache', { items }));
      if (out.ok) for (const id of gone) pending.delete(id);
    };

    const unsubscribeSave = deps.project.subscribe((s, prev) => {
      if (s.folder !== prev.folder) pending.clear();
      else if (prev.dirty && !s.dirty) void track(flushCleanup());
    });

    // Sidecar progress events (docs/RPC.md) -> setProgress. Only events whose progressId belongs to a call that is still in
    // flight for the SAME generation of an item are applied, so stale or foreign events are ignored.
    const onEvent = deps.events?.();
    const unsubscribeEvents = onEvent
      ? onEvent(
          (e: SidecarEvent) => {
            const pid = e['progressId'];
            const pct = e['pct'];
            const route = typeof pid === 'string' ? routes.get(pid) : undefined;
            if (!route || typeof pct !== 'number' || !Number.isFinite(pct)) return;
            const cur = get().items[route.id];
            if (!cur || cur.gen !== route.gen || cur.tasks[route.kind].status !== 'running') return;
            get().setProgress(route.id, route.kind, pct / 100);
          },
          { events: ['progress'] },
        )
      : undefined;

    const importNow = async (
      paths: readonly string[] | undefined,
    ): Promise<ImportResult | null> => {
      const ps = deps.project.getState();
      const api = deps.api();
      if (!api) {
        set({ lastError: { code: 'NO_API', message: 'the project API is not available' } });
        return null;
      }
      if (!ps.history || ps.folder === null) {
        set({ lastError: { code: 'NO_PROJECT', message: 'open or create a project first' } });
        return null;
      }
      let list: string[];
      if (paths === undefined) {
        const pick = await guard(api.invoke('pickMedia'));
        if (!pick.ok) {
          set({ lastError: pick.error });
          return null;
        }
        list = pick.result ?? [];
      } else {
        list = [...paths];
      }
      if (list.length === 0) return null;
      const current = deps.project.getState().history ?? ps.history;
      const out = await guard(
        api.invoke('importMedia', {
          project: current.present,
          paths: list,
          mode: get().importMode,
        }),
      );
      if (!out.ok) {
        set({ lastError: out.error });
        return null;
      }
      const added = out.result.project.media.filter((e) => out.result.imported.includes(e.id));
      if (added.length > 0) {
        deps.project.getState().edit(
          (d) => {
            for (const e of added) if (!d.media.some((m) => m.id === e.id)) d.media.push(e);
          },
          { label: 'import media' },
        );
      }
      set({ notices: out.result.skipped, lastError: null });
      return out.result;
    };

    return {
      items: {},
      view: 'grid',
      importMode: 'link',
      notices: [],
      lastError: null,

      setView: (view) => set({ view }),
      setImportMode: (importMode) => set({ importMode }),
      importFiles: (paths) => {
        const p = importChain.then(() => importNow(paths));
        importChain = p.catch(() => null);
        return p;
      },
      sync,
      retry: (id) => {
        const it = get().items[id];
        if (!it || it.source === null) return Promise.resolve();
        set((s) => ({ items: { ...s.items, [id]: blankItem(id, it.source, ++genCounter) } }));
        return start(id);
      },
      rename: (id, name) => {
        const ps = deps.project.getState();
        if (!ps.history?.present.media.some((e) => e.id === id)) return false;
        // eslint-disable-next-line no-control-regex
        const clean = name
          .replace(/[\u0000-\u001f]/g, '')
          .trim()
          .slice(0, 255);
        ps.edit(
          (d) => {
            const cur = d.ui['mediaNames'];
            const names: Record<string, string> = isObj(cur) ? (cur as Record<string, string>) : {};
            if (clean === '') delete names[id];
            else names[id] = clean;
            d.ui['mediaNames'] = names;
          },
          { label: 'rename media' },
        );
        return true;
      },
      remove: (id) => {
        const ps = deps.project.getState();
        const entry = ps.history?.present.media.find((e) => e.id === id);
        if (!entry) return false;
        // Undoable now; its generated cache is deleted when this removal is saved (flushCleanup).
        const it = get().items[id];
        pending.set(id, {
          source: it?.source ?? entry.originalPath,
          files: [it?.assets.thumbnails?.path, it?.assets.proxy?.path].filter(
            (f): f is string => typeof f === 'string' && f !== '',
          ),
        });
        ps.edit(
          (d) => {
            d.media = d.media.filter((e) => e.id !== id);
            const names = d.ui['mediaNames'];
            if (isObj(names)) delete names[id];
          },
          { label: 'remove media' },
        );
        return true;
      },
      relink: async (id, path) => {
        let target = path;
        if (target === undefined) {
          const api = deps.api();
          if (!api) return false;
          const pick = await guard(api.invoke('pickMedia'));
          if (!pick.ok) {
            set({ lastError: pick.error });
            return false;
          }
          target = pick.result?.[0];
        }
        if (target === undefined || target === '') return false;
        return deps.project.getState().relink(id, target);
      },
      setProgress: (id, kind, fraction) => {
        const it = get().items[id];
        if (!it) return;
        const progress = Math.min(1, Math.max(0, fraction));
        patch(id, it.gen, (x) =>
          withTask(x, kind, { ...x.tasks[kind], status: 'running', progress }),
        );
      },
      idle: async () => {
        while (running.size > 0) await Promise.all([...running]);
      },
      dispose: () => {
        unsubscribe();
        unsubscribeSave();
        unsubscribeEvents?.();
      },
    };
  });
}
