// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { setLanguage } from '../src/i18n';
import { PROBE, deferred, entry, setup } from '../store/mediaTestkit';
import { MEDIA_DRAG_MIME, readMediaDragPayload } from './dragPayload';
import { MediaBin } from './MediaBin';
import { downsamplePeaks } from './Waveform';

afterEach(cleanup);

type Kit = ReturnType<typeof setup>;
async function show(kit: Kit) {
  render(<MediaBin projectStore={kit.project} mediaStore={kit.media} />);
  await act(async () => {
    await kit.open();
  });
}
const settle = (kit: Kit) =>
  act(async () => {
    await kit.media.getState().idle();
  });
const badge = (id: string) => screen.getByTestId(`media-badge-${id}`).getAttribute('data-badge');

test('shows_a_hint_until_a_project_is_open', () => {
  const kit = setup();
  render(<MediaBin projectStore={kit.project} mediaStore={kit.media} />);
  expect(screen.getByTestId('media-no-project')).toBeTruthy();
  expect((screen.getByTestId('media-import') as HTMLButtonElement).disabled).toBe(true);
  kit.cleanup();
});

test('pending_item_shows_the_pending_badge_then_ready', async () => {
  const gate = deferred<unknown>();
  const kit = setup([entry('a')], { probe: () => gate.promise });
  await show(kit);
  expect(badge('a')).toBe('pending');
  expect(screen.getByTestId('media-item-a').getAttribute('data-state')).toBe('pending');
  gate.resolve({ ok: true, result: PROBE });
  await settle(kit);
  expect(badge('a')).toBe('ready');
  kit.cleanup();
});

test('ready_item_renders_name_thumbnail_and_metadata_in_grid_and_list_views', async () => {
  const kit = setup();
  await show(kit);
  await settle(kit);
  expect(screen.getByTestId('media-name-a').textContent).toBe('a.mp4');
  expect(screen.getByTestId('media-thumb-a')).toBeTruthy();
  expect(screen.getByTestId('media-bin').getAttribute('data-view')).toBe('grid');
  expect(screen.getByTestId('media-meta-a').textContent).toContain('1920×1080');
  fireEvent.click(screen.getByTestId('media-view-list'));
  expect(screen.getByTestId('media-bin').getAttribute('data-view')).toBe('list');
  expect(screen.getByTestId('media-meta-a').textContent).toContain('0:10');
  kit.cleanup();
});

test('error_item_shows_the_message_and_retry_recovers', async () => {
  let failing = true;
  const kit = setup([entry('a')], {
    probe: () =>
      failing
        ? { ok: false, error: { code: 'PROBE_FAILED', message: 'corrupt file' } }
        : { ok: true, result: PROBE },
  });
  await show(kit);
  await settle(kit);
  expect(badge('a')).toBe('error');
  expect(screen.getByTestId('media-error-a').textContent).toBe('corrupt file');
  failing = false;
  fireEvent.click(screen.getByTestId('media-retry-a'));
  await settle(kit);
  expect(badge('a')).toBe('ready');
  kit.cleanup();
});

test('missing_item_offers_relink', async () => {
  const kit = setup([entry('gone')]);
  await show(kit);
  expect(screen.getByTestId('media-error-gone')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByTestId('media-relink-gone'));
    await kit.media.getState().idle();
  });
  await settle(kit);
  expect(badge('gone')).toBe('ready');
  kit.cleanup();
});

test('rename_and_remove_buttons_update_the_project', async () => {
  const kit = setup();
  await show(kit);
  await settle(kit);
  fireEvent.click(screen.getByTestId('media-rename-a'));
  const input = screen.getByTestId('media-rename-input-a');
  fireEvent.change(input, { target: { value: 'Intro' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByTestId('media-name-a').textContent).toBe('Intro');
  fireEvent.click(screen.getByTestId('media-remove-a'));
  expect(screen.getByTestId('media-empty')).toBeTruthy();
  kit.cleanup();
});

test('ready_item_drag_writes_a_payload_with_the_media_reference', async () => {
  const kit = setup();
  await show(kit);
  await settle(kit);
  const data: Record<string, string> = {};
  const dataTransfer = {
    setData: vi.fn((k: string, v: string) => void (data[k] = v)),
    getData: (k: string) => data[k] ?? '',
    effectAllowed: '',
  };
  fireEvent.dragStart(screen.getByTestId('media-item-a'), { dataTransfer });
  const payload = readMediaDragPayload(dataTransfer);
  expect(dataTransfer.setData).toHaveBeenCalledWith(MEDIA_DRAG_MIME, expect.any(String));
  expect(payload).toMatchObject({
    id: 'a',
    kind: 'video',
    source: '/m/a.mp4',
    proxy: '/p.mtproj/cache/proxy_x.mp4',
    duration: 10,
  });
  kit.cleanup();
});

test('duplicate_import_shows_a_notice', async () => {
  const kit = setup();
  await show(kit);
  await settle(kit);
  await act(async () => {
    await kit.media.getState().importFiles(['/m/a.mp4']);
  });
  expect(screen.getByTestId('media-notices').textContent).toContain('Already in the project');
  kit.cleanup();
});

test('list_view_shows_resolution_fps_and_duration', async () => {
  const kit = setup([entry('a')], {
    probe: () => ({ ok: true, result: { ...PROBE, fps: 29.97, duration: 75 } }),
  });
  await show(kit);
  await settle(kit);
  fireEvent.click(screen.getByTestId('media-view-list'));
  const meta = screen.getByTestId('media-meta-a').textContent ?? '';
  expect(meta).toContain('1920×1080');
  expect(meta).toContain('29.97 fps');
  expect(meta).toContain('1:15');
  kit.cleanup();
});

test('ready_item_with_audio_shows_waveform_bars_and_audio_only_media_shows_the_audio_label', async () => {
  const kit = setup([entry('a'), entry('s')], {
    probe: (p) =>
      String(p['path']).endsWith('s.mp4')
        ? { ok: true, result: { ...PROBE, w: 0, h: 0, fps: 0 } }
        : { ok: true, result: PROBE },
    waveform: () => ({ ok: true, result: { peaks: [0.1, 0.9, 0.4], duration: 10 } }),
  });
  await show(kit);
  await settle(kit);
  expect(screen.getByTestId('media-wave-a').getAttribute('data-bars')).toBe('3');
  expect(screen.getByTestId('media-wave-s')).toBeTruthy();
  expect(screen.getByTestId('media-meta-s').textContent).toContain('Audio');
  expect(screen.queryByTestId('media-thumb-s')).toBeNull();
  kit.cleanup();
});

test('downsample_keeps_the_loudest_peak_of_each_group_and_short_input_is_unchanged', () => {
  expect(downsamplePeaks([0.2, 0.4])).toEqual([0.2, 0.4]);
  const peaks = Array.from({ length: 200 }, (_, i) => (i === 7 ? 1 : 0.1));
  const bars = downsamplePeaks(peaks);
  expect(bars).toHaveLength(32);
  expect(bars[1]).toBe(1);
  expect(bars.filter((b) => b === 1)).toHaveLength(1);
});

test('badge_shows_the_processing_percentage_from_progress_events', async () => {
  const gate = deferred<unknown>();
  const kit = setup([entry('a')], { thumbnails: () => gate.promise });
  await show(kit);
  await vi.waitFor(() =>
    expect(kit.media.getState().items['a']?.tasks.thumbnails.status).toBe('running'),
  );
  const calls = kit.rpcCalls.filter((c) => c.method === 'thumbnails');
  act(() =>
    kit.emit({ event: 'progress', pct: 55, progressId: String(calls[0]?.params['progressId']) }),
  );
  expect(screen.getByTestId('media-badge-a').textContent).toContain('55%');
  expect(badge('a')).toBe('processing');
  gate.resolve({
    ok: true,
    result: { path: '/p.mtproj/cache/t.jpg', n: 8, thumb_w: 160, thumb_h: 90, width: 1280 },
  });
  await settle(kit);
  kit.cleanup();
});

test('media_texts_follow_the_app_language', async () => {
  const kit = setup();
  render(<MediaBin projectStore={kit.project} mediaStore={kit.media} />);
  try {
    await act(async () => {
      await setLanguage('ar');
    });
    expect(screen.getByTestId('media-import').textContent).toBe('استيراد');
    expect(screen.getByTestId('media-no-project').textContent).toContain('افتح مشروعًا');
  } finally {
    await act(async () => {
      await setLanguage('en');
    });
  }
  expect(screen.getByTestId('media-import').textContent).toBe('Import');
  kit.cleanup();
});
