// Helpers shared by the P16 form tests (not a test file itself): a scripted RPC client and an opened project store.
import type { StoreApi } from 'zustand/vanilla';
import { emptyProject } from '../../shared/ipc';
import type { MantegleApi, MantegleProjectApi, MediaEntry } from '../../shared/ipc';
import { createProjectStore, selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { createFormStore } from './formStore';
import type { Obj } from './model';

export type Handler = (params: unknown) => unknown;

const disposers: (() => void)[] = [];
/** Call from afterEach: stops autosave timers and validation subscriptions of everything created below. */
export const disposeAll = (): void => {
  disposers.splice(0).forEach((d) => d());
};

export const ok = (result: unknown) => ({ ok: true, result });
export const rpcErr = (code: string, message = code) => ({ ok: false, error: { code, message } });

/** Scripted rpc.invoke: `handlers` may be changed by the test after creation; unknown methods fail with NOPE. */
export function rpcWith(handlers: Record<string, Handler>) {
  const calls: { method: string; params: unknown }[] = [];
  const rpc = {
    invoke: async (method: string, params?: unknown) => {
      calls.push({ method, params });
      const h = handlers[method];
      return h ? h(params) : rpcErr('NOPE', method);
    },
  } as unknown as MantegleApi['rpc'];
  return { rpc, calls };
}

export async function openProject(
  job: Obj = { schema_version: 1 },
  media: MediaEntry[] = [],
): Promise<StoreApi<ProjectState>> {
  const api = {
    invoke: async (m: string) =>
      m === 'create'
        ? ok({
            folder: '/p.mtproj',
            project: { ...emptyProject(), job, media },
            media: [],
            warnings: [],
            migrated: false,
          })
        : ok([]),
  } as unknown as MantegleProjectApi;
  const project = createProjectStore({ api: () => api, autosaveMs: 3_600_000 });
  disposers.push(() => project.getState().dispose());
  await project.getState().newProject('/p.mtproj');
  return project;
}

export const jobOf = (p: StoreApi<ProjectState>): Obj => selectProject(p.getState())?.job ?? {};

export function makeForm(project: StoreApi<ProjectState>, rpc?: MantegleApi['rpc'], debounceMs?: number) {
  const form = createFormStore({
    project,
    rpc: () => rpc,
    ...(debounceMs === undefined ? {} : { debounceMs }),
  });
  disposers.push(() => form.getState().dispose());
  return form;
}
