// Shared test helpers for the Media Bin: a real project store and media store over mock project IPC and mock sidecar RPC.
import { vi } from 'vitest';
import { emptyProject, matchesEventFilter } from '../../shared/ipc';
import type {
  MantegleApi,
  MantegleProjectApi,
  MediaEntry,
  MediaStatus,
  SidecarEvent,
} from '../../shared/ipc';
import { createMediaStore } from './mediaStore';
import { createProjectStore } from './projectStore';

export const FOLDER = '/p.mtproj';
export type Handler = (p: Record<string, unknown>) => unknown;
const ok = (result: unknown) => ({ ok: true as const, result });

export const entry = (id: string, original = `/m/${id}.mp4`): MediaEntry => ({
  id,
  path: '',
  originalPath: original,
});
/** Entries whose original path contains "gone" are reported missing. */
const statusOf = (e: MediaEntry): MediaStatus =>
  e.originalPath.includes('gone')
    ? { id: e.id, status: 'missing', resolved: null }
    : { id: e.id, status: 'ok', resolved: e.originalPath };

export function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export const PROBE = {
  w: 1920,
  h: 1080,
  fps: 30,
  fps_num: 30,
  fps_den: 1,
  duration: 10,
  audio: true,
};

const RPC_DEFAULTS: Record<string, Handler> = {
  probe: () => ok(PROBE),
  thumbnails: () =>
    ok({
      path: `${FOLDER}/cache/thumbs_x.jpg`,
      n: 8,
      thumb_w: 160,
      thumb_h: 90,
      width: 1280,
      cached: false,
    }),
  waveform: () => ok({ peaks: [0.1, 0.5], duration: 10, has_audio: true, cached: false }),
  make_proxy: () =>
    ok({
      path: `${FOLDER}/cache/proxy_x.mp4`,
      height: 540,
      w: 960,
      h: 540,
      duration: 10,
      cached: false,
    }),
};

export function setup(entries: MediaEntry[] = [entry('a')], rpcOver: Record<string, Handler> = {}) {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const projectCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpcInvoke = vi.fn((method: string, params: Record<string, unknown> = {}) => {
    rpcCalls.push({ method, params });
    const h = rpcOver[method] ?? RPC_DEFAULTS[method];
    return Promise.resolve(h ? h(params) : ok({}));
  });
  const projectInvoke = vi.fn((method: string, params: Record<string, unknown> = {}) => {
    projectCalls.push({ method, params });
    const project = params['project'] as { media: MediaEntry[] } | undefined;
    switch (method) {
      case 'open':
        return Promise.resolve(
          ok({
            folder: FOLDER,
            project: { ...emptyProject(), media: entries },
            media: entries.map(statusOf),
            warnings: [],
            migrated: false,
          }),
        );
      case 'save':
        return Promise.resolve(ok({ folder: FOLDER, project }));
      case 'checkMedia':
        return Promise.resolve(ok((project?.media ?? []).map(statusOf)));
      case 'relink':
        return Promise.resolve(
          ok({
            ...project,
            media: (project?.media ?? []).map((e) =>
              e.id === params['id'] ? { ...e, originalPath: String(params['path']) } : e,
            ),
          }),
        );
      case 'pickMedia':
        return Promise.resolve(ok(['/x/new.mp4']));
      case 'importMedia': {
        const media = [...(project?.media ?? [])];
        const imported: string[] = [];
        const skipped: unknown[] = [];
        for (const p of params['paths'] as string[]) {
          const dup = media.find((e) => e.originalPath === p);
          if (dup) {
            skipped.push({ path: p, code: 'DUPLICATE', message: 'dup', id: dup.id });
            continue;
          }
          const id = `m_${p.split('/').pop() ?? p}`;
          media.push({ id, path: params['mode'] === 'copy' ? `media/${id}` : '', originalPath: p });
          imported.push(id);
        }
        return Promise.resolve(ok({ project: { ...project, media }, imported, skipped }));
      }
      default:
        return Promise.resolve(ok([]));
    }
  });
  const projectApi = { invoke: projectInvoke } as unknown as MantegleProjectApi;
  const rpc = { invoke: rpcInvoke } as unknown as MantegleApi['rpc'];
  const project = createProjectStore({ api: () => projectApi, autosaveMs: 60_000 });
  // Fake window.mantegle.onEvent: `emit` plays a sidecar event to every subscriber whose filter matches.
  const listeners = new Set<(e: SidecarEvent) => void>();
  const onEvent: MantegleApi['onEvent'] = (listener, filter) => {
    const wrapped = (e: SidecarEvent): void => {
      if (matchesEventFilter(e, filter)) listener(e);
    };
    listeners.add(wrapped);
    return () => {
      listeners.delete(wrapped);
    };
  };
  const emit = (e: SidecarEvent): void => {
    for (const l of [...listeners]) l(e);
  };
  const media = createMediaStore({
    project,
    rpc: () => rpc,
    api: () => projectApi,
    events: () => onEvent,
  });
  return {
    project,
    media,
    rpcCalls,
    projectCalls,
    emit,
    open: () => project.getState().open(FOLDER),
    cleanup: () => {
      media.getState().dispose();
      project.getState().dispose();
    },
  };
}
