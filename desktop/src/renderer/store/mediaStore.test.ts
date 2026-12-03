// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { createMediaStore } from './mediaStore';
import { PROBE, deferred, entry, setup } from './mediaTestkit';

const fail = (code: string, message: string) => ({ ok: false, error: { code, message } });

test('initial_state_is_empty_with_link_mode_and_grid_view', () => {
  const { media, cleanup } = setup();
  const s = media.getState();
  expect(s.items).toEqual({});
  expect([s.view, s.importMode, s.notices, s.lastError]).toEqual(['grid', 'link', [], null]);
  cleanup();
});

test('probe_success_moves_pending_to_ready_and_generates_assets_in_the_project_cache', async () => {
  const { media, rpcCalls, open, cleanup } = setup();
  const gate = deferred<unknown>();
  const slow = setup([entry('a')], { probe: () => gate.promise });
  await slow.open();
  expect(slow.media.getState().items['a']?.state).toBe('pending');
  gate.resolve({ ok: true, result: PROBE });
  await slow.media.getState().idle();
  expect(slow.media.getState().items['a']?.state).toBe('ready');
  slow.cleanup();

  await open();
  await media.getState().idle();
  const it = media.getState().items['a'];
  expect(it?.state).toBe('ready');
  expect(it?.info).toMatchObject({ w: 1920, h: 1080, duration: 10, audio: true });
  expect(it?.assets.thumbnails?.n).toBe(8);
  expect(it?.assets.waveform?.peaks).toEqual([0.1, 0.5]);
  expect(it?.assets.proxy?.h).toBe(540);
  expect(rpcCalls.map((c) => c.method)).toEqual(['probe', 'thumbnails', 'waveform', 'make_proxy']);
  for (const c of rpcCalls) expect(c.params['cache_dir']).toBe('/p.mtproj/cache');
  cleanup();
});

test('probe_failure_gives_error_state_with_the_rpc_error_and_no_assets', async () => {
  const { media, rpcCalls, open, cleanup } = setup([entry('a')], {
    probe: () => fail('PROBE_FAILED', 'ffprobe could not read this file'),
  });
  await open();
  await media.getState().idle();
  const it = media.getState().items['a'];
  expect(it?.state).toBe('error');
  expect(it?.error).toEqual({ code: 'PROBE_FAILED', message: 'ffprobe could not read this file' });
  expect(rpcCalls.map((c) => c.method)).toEqual(['probe']);
  cleanup();
});

test('a_rejected_rpc_call_is_reported_as_an_error_not_thrown', async () => {
  const { media, open, cleanup } = setup([entry('a')], {
    probe: () => Promise.reject(new Error('sidecar disconnected')),
  });
  await open();
  await media.getState().idle();
  expect(media.getState().items['a']?.error?.message).toBe('sidecar disconnected');
  cleanup();
});

test('missing_files_are_error_items_and_relinking_makes_them_ready', async () => {
  const { media, project, open, cleanup } = setup([entry('gone')]);
  await open();
  expect(media.getState().items['gone']).toMatchObject({ state: 'error', source: null });
  expect(media.getState().items['gone']?.error?.code).toBe('MEDIA_MISSING');
  expect(await media.getState().relink('gone', '/x/new.mp4')).toBe(true);
  await media.getState().idle();
  expect(project.getState().history?.present.media[0]?.originalPath).toBe('/x/new.mp4');
  expect(media.getState().items['gone']?.state).toBe('ready');
  cleanup();
});

test('asset_failure_keeps_the_item_ready_and_reports_progress', async () => {
  const gate = deferred<unknown>();
  const { media, open, cleanup } = setup([entry('a')], {
    thumbnails: () => gate.promise,
    waveform: () => fail('MEDIA_FFMPEG_FAILED', 'no audio'),
  });
  await open();
  await vi.waitFor(() =>
    expect(media.getState().items['a']?.tasks.thumbnails.status).toBe('running'),
  );
  media.getState().setProgress('a', 'thumbnails', 0.4);
  expect(media.getState().items['a']?.tasks.thumbnails.progress).toBe(0.4);
  gate.resolve({
    ok: true,
    result: { path: '/p.mtproj/cache/t.jpg', n: 8, thumb_w: 160, thumb_h: 90, width: 1280 },
  });
  await media.getState().idle();
  const it = media.getState().items['a'];
  expect(it?.state).toBe('ready');
  expect(it?.tasks.thumbnails).toMatchObject({ status: 'done', progress: 1 });
  expect(it?.tasks.waveform).toMatchObject({ status: 'error' });
  expect(it?.tasks.waveform.error?.code).toBe('MEDIA_FFMPEG_FAILED');
  expect(it?.tasks.proxy.status).toBe('done');
  cleanup();
});

test('audio_only_media_gets_a_waveform_but_no_thumbnails_or_proxy', async () => {
  const { media, rpcCalls, open, cleanup } = setup([entry('a')], {
    probe: () => ({ ok: true, result: { ...PROBE, w: 0, h: 0, fps: 0 } }),
  });
  await open();
  await media.getState().idle();
  expect(rpcCalls.map((c) => c.method)).toEqual(['probe', 'waveform']);
  cleanup();
});

test('import_adds_entries_and_duplicates_are_skipped_deterministically', async () => {
  const { media, project, projectCalls, open, cleanup } = setup();
  await open();
  const first = await media.getState().importFiles(['/x/b.mp4']);
  expect(first?.imported).toEqual(['m_b.mp4']);
  expect(project.getState().history?.present.media.map((e) => e.id)).toEqual(['a', 'm_b.mp4']);
  await media.getState().idle();
  expect(media.getState().items['m_b.mp4']?.state).toBe('ready');
  const again = await media.getState().importFiles(['/x/b.mp4', '/m/a.mp4']);
  expect(again?.imported).toEqual([]);
  expect(media.getState().notices.map((n) => [n.code, n.id])).toEqual([
    ['DUPLICATE', 'm_b.mp4'],
    ['DUPLICATE', 'a'],
  ]);
  expect(project.getState().history?.present.media).toHaveLength(2);
  expect(projectCalls.filter((c) => c.method === 'importMedia')).toHaveLength(2);
  cleanup();
});

test('import_without_paths_uses_the_dialog_and_needs_an_open_project', async () => {
  const { media, project, open, cleanup } = setup();
  expect(await media.getState().importFiles()).toBeNull();
  expect(media.getState().lastError?.code).toBe('NO_PROJECT');
  await open();
  const r = await media.getState().importFiles();
  expect(r?.imported).toEqual(['m_new.mp4']);
  expect(project.getState().history?.present.media).toHaveLength(2);
  cleanup();
});

test('copy_and_link_modes_are_passed_through_and_paths_stay_project_relative_for_copies', async () => {
  const { media, project, projectCalls, open, cleanup } = setup();
  await open();
  await media.getState().importFiles(['/x/l.mp4']);
  media.getState().setImportMode('copy');
  await media.getState().importFiles(['/x/c.mp4']);
  const modes = projectCalls.filter((c) => c.method === 'importMedia').map((c) => c.params['mode']);
  expect(modes).toEqual(['link', 'copy']);
  const byId = Object.fromEntries(
    (project.getState().history?.present.media ?? []).map((e) => [e.id, e]),
  );
  expect(byId['m_l.mp4']?.path).toBe('');
  expect(byId['m_c.mp4']?.path).toBe('media/m_c.mp4');
  cleanup();
});

test('rename_changes_only_the_display_name_and_is_undoable', async () => {
  const { media, project, open, cleanup } = setup();
  await open();
  expect(media.getState().rename('a', '  فيلم  ')).toBe(true);
  const p = project.getState().history?.present;
  expect(p?.ui['mediaNames']).toEqual({ a: 'فيلم' });
  expect(p?.media[0]).toEqual(entry('a'));
  expect(media.getState().rename('nope', 'x')).toBe(false);
  project.getState().undo();
  expect(project.getState().history?.present.ui['mediaNames']).toBeUndefined();
  cleanup();
});

test('remove_drops_the_entry_and_a_late_result_does_not_bring_it_back', async () => {
  const gate = deferred<unknown>();
  const { media, project, open, cleanup } = setup([entry('a')], { probe: () => gate.promise });
  await open();
  expect(media.getState().remove('a')).toBe(true);
  expect(project.getState().history?.present.media).toEqual([]);
  expect(media.getState().items['a']).toBeUndefined();
  gate.resolve({ ok: true, result: PROBE });
  await media.getState().idle();
  expect(media.getState().items['a']).toBeUndefined();
  project.getState().undo();
  expect(project.getState().history?.present.media).toHaveLength(1);
  cleanup();
});

const THUMBS = { path: '/p.mtproj/cache/t.jpg', n: 8, thumb_w: 160, thumb_h: 90, width: 1280 };
const lastProgressId = (
  calls: Array<{ method: string; params: Record<string, unknown> }>,
  method: string,
): string => {
  const mine = calls.filter((c) => c.method === method);
  return String(mine[mine.length - 1]?.params['progressId']);
};

test('progress_events_move_the_percentage_of_the_running_asset_until_it_completes', async () => {
  const gate = deferred<unknown>();
  const { media, rpcCalls, emit, open, cleanup } = setup([entry('a')], {
    thumbnails: () => gate.promise,
  });
  await open();
  await vi.waitFor(() =>
    expect(media.getState().items['a']?.tasks.thumbnails.status).toBe('running'),
  );
  const pid = lastProgressId(rpcCalls, 'thumbnails');
  expect(pid).toMatch(/^pg\d+$/);
  emit({ event: 'progress', requestId: 7, method: 'thumbnails', pct: 40, progressId: pid });
  expect(media.getState().items['a']?.tasks.thumbnails.progress).toBe(0.4);
  emit({ event: 'progress', requestId: 7, method: 'thumbnails', pct: 85, progressId: pid });
  expect(media.getState().items['a']?.tasks.thumbnails.progress).toBe(0.85);
  gate.resolve({ ok: true, result: THUMBS });
  await media.getState().idle();
  expect(media.getState().items['a']?.tasks.thumbnails).toMatchObject({
    status: 'done',
    progress: 1,
  });
  emit({ event: 'progress', requestId: 7, method: 'thumbnails', pct: 10, progressId: pid });
  expect(media.getState().items['a']?.tasks.thumbnails.progress).toBe(1);
  cleanup();
});

test('progress_events_of_other_items_unknown_ids_and_other_event_kinds_are_ignored', async () => {
  const gate = deferred<unknown>();
  const { media, rpcCalls, emit, open, cleanup } = setup([entry('a'), entry('b')], {
    thumbnails: () => gate.promise,
  });
  await open();
  await vi.waitFor(() =>
    expect(
      Object.values(media.getState().items).some((i) => i.tasks.thumbnails.status === 'running'),
    ).toBe(true),
  );
  const items = Object.values(media.getState().items);
  const running = items.find((i) => i.tasks.thumbnails.status === 'running');
  const other = items.find((i) => i !== running);
  const pid = lastProgressId(rpcCalls, 'thumbnails');
  emit({ event: 'progress', pct: 90, progressId: 'pg999' });
  emit({ event: 'progress', pct: 90 });
  emit({ event: 'progress', pct: 90, progressId: 42 });
  emit({ event: 'log', pct: 90, progressId: pid });
  expect(media.getState().items[running?.id ?? '']?.tasks.thumbnails.progress).toBe(0);
  emit({ event: 'progress', pct: 30, progressId: pid });
  expect(media.getState().items[running?.id ?? '']?.tasks.thumbnails.progress).toBe(0.3);
  expect(media.getState().items[other?.id ?? '']?.tasks.thumbnails).toMatchObject({
    status: 'idle',
    progress: null,
  });
  gate.resolve({ ok: true, result: THUMBS });
  await media.getState().idle();
  cleanup();
});

test('progress_events_of_an_older_generation_are_ignored_after_a_retry', async () => {
  const gate = deferred<unknown>();
  const { media, rpcCalls, emit, open, cleanup } = setup([entry('a')], {
    thumbnails: () => gate.promise,
  });
  await open();
  await vi.waitFor(() =>
    expect(media.getState().items['a']?.tasks.thumbnails.status).toBe('running'),
  );
  const oldPid = lastProgressId(rpcCalls, 'thumbnails');
  const oldGen = media.getState().items['a']?.gen;
  void media.getState().retry('a');
  expect(media.getState().items['a']?.gen).not.toBe(oldGen);
  emit({ event: 'progress', pct: 70, progressId: oldPid });
  expect(media.getState().items['a']?.tasks.thumbnails.progress).toBeNull();
  gate.resolve({ ok: true, result: THUMBS });
  await media.getState().idle();
  expect(media.getState().items['a']).toMatchObject({ state: 'ready' });
  expect(media.getState().items['a']?.tasks.thumbnails.status).toBe('done');
  cleanup();
});

test('a_store_without_onEvent_works_and_disposes_cleanly', () => {
  const kit = setup();
  const bare = createMediaStore({
    project: kit.project,
    rpc: () => undefined,
    api: () => undefined,
  });
  expect(() => bare.getState().dispose()).not.toThrow();
  kit.cleanup();
});

test('removing_media_deletes_its_cache_when_the_removal_is_saved', async () => {
  const { media, project, projectCalls, open, cleanup } = setup();
  await open();
  await media.getState().idle();
  media.getState().remove('a');
  await media.getState().idle();
  expect(projectCalls.filter((c) => c.method === 'cleanupCache')).toHaveLength(0);
  await project.getState().flush();
  await media.getState().idle();
  const calls = projectCalls.filter((c) => c.method === 'cleanupCache');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.params['items']).toEqual([
    { source: '/m/a.mp4', files: ['/p.mtproj/cache/thumbs_x.jpg', '/p.mtproj/cache/proxy_x.mp4'] },
  ]);
  cleanup();
});

test('an_undone_removal_never_deletes_the_cache', async () => {
  const { media, project, projectCalls, open, cleanup } = setup();
  await open();
  await media.getState().idle();
  media.getState().remove('a');
  project.getState().undo();
  await project.getState().flush();
  await media.getState().idle();
  expect(projectCalls.filter((c) => c.method === 'cleanupCache')).toHaveLength(0);
  cleanup();
});
