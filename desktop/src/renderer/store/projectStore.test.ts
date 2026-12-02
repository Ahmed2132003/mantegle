// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import type { MantegleProjectApi, ProjectData } from '../../shared/ipc';
import { createProjectStore, selectCanRedo, selectCanUndo, selectProject } from './projectStore';

const MEDIA = [{ id: 'a', path: 'media/a.mp4', originalPath: '/orig/a.mp4' }];

function makeStore() {
  const calls: string[] = [];
  const invoke = vi.fn((method: string, params?: { project?: ProjectData }) => {
    calls.push(method);
    const ok = (result: unknown) => Promise.resolve({ ok: true, result });
    switch (method) {
      case 'open':
        return ok({
          folder: '/p.mtproj',
          project: { ...emptyProject(), media: MEDIA },
          media: [{ id: 'a', status: 'missing', resolved: null }],
          warnings: [],
          migrated: false,
        });
      case 'save':
        return ok({ folder: '/p.mtproj', project: params?.project });
      case 'relink':
        return ok({
          ...params?.project,
          media: [{ id: 'a', path: '../new/a.mp4', originalPath: '/new/a.mp4' }],
        });
      case 'checkMedia':
        return ok([{ id: 'a', status: 'ok', resolved: '/new/a.mp4' }]);
      default:
        return ok([]);
    }
  });
  const api = { invoke } as unknown as MantegleProjectApi;
  return { store: createProjectStore({ api: () => api, autosaveMs: 1000 }), calls };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('open_edit_undo_redo_through_the_store', async () => {
  const { store } = makeStore();
  expect(await store.getState().open('/p.mtproj')).toBe(true);
  store.getState().edit((d) => void (d.ui['zoom'] = 2), { label: 'zoom' });
  expect(selectProject(store.getState())?.ui['zoom']).toBe(2);
  expect(selectCanUndo(store.getState())).toBe(true);
  store.getState().undo();
  expect(selectProject(store.getState())?.ui['zoom']).toBeUndefined();
  expect(selectCanRedo(store.getState())).toBe(true);
  store.getState().redo();
  expect(selectProject(store.getState())?.ui['zoom']).toBe(2);
  store.getState().dispose();
});

test('debounced_autosave_saves_once_for_rapid_edits', async () => {
  const { store, calls } = makeStore();
  await store.getState().open('/p.mtproj');
  for (let i = 1; i <= 5; i += 1) {
    store.getState().edit((d) => void (d.ui['v'] = i), { mergeKey: 'v' });
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(calls.filter((c) => c === 'save')).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls.filter((c) => c === 'save')).toHaveLength(1);
  expect(store.getState().dirty).toBe(false);
});

test('flush_saves_pending_changes_immediately', async () => {
  const { store, calls } = makeStore();
  await store.getState().open('/p.mtproj');
  store.getState().edit((d) => void (d.ui['x'] = 1));
  await store.getState().flush();
  expect(calls.filter((c) => c === 'save')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls.filter((c) => c === 'save')).toHaveLength(1);
});

test('relink_updates_media_as_an_undoable_edit', async () => {
  const { store } = makeStore();
  await store.getState().open('/p.mtproj');
  expect(await store.getState().relink('a', '/new/a.mp4')).toBe(true);
  expect(selectProject(store.getState())?.media[0]?.originalPath).toBe('/new/a.mp4');
  expect(store.getState().media[0]?.status).toBe('ok');
  store.getState().undo();
  expect(selectProject(store.getState())?.media[0]?.originalPath).toBe('/orig/a.mp4');
  store.getState().dispose();
});
