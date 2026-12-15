// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/i18n';
import { PreviewPanel } from './PreviewPanel';
import { createPlaybackClock } from './playbackClock';
import { createPerfGuard, createStillRequester, keyAction, toFileUrl } from './previewSupport';
import type { KeyAction, PreviewRpc } from './previewSupport';

type FrameCb = (now: number, meta: { mediaTime: number }) => void;

const item = {
  id: 'a',
  sprite_png: '/c/a.png',
  start: 1,
  end: 3,
  cx: 50,
  cy: 50,
  anim: null as string | null,
  anim_dur: 0,
  out: false,
  opacity: 1,
  rtl: false,
  w: 10,
  h: 10,
};
const timeline = (patch: Partial<typeof item> = {}) => ({
  version: '1',
  canvas: { w: 100, h: 100 },
  duration: 4,
  video_box: { x: 0, y: 0, w: 100, h: 100 },
  background: { type: 'color', value: '#000' },
  background_png: '/c/bg.png',
  foreground_png: null,
  items: [{ ...item, ...patch }],
  caption_groups: [],
  cache_dir: '/c',
});
const project = { job: { video: '/m/a.mp4' }, folder: '/p', media: [] };
const drawImage = vi.fn<(...args: unknown[]) => void>();
const drew = (path: string) =>
  drawImage.mock.calls.some((c) => (c[0] as { path?: string }).path === path);

function mount(data = timeline(), clock = createPlaybackClock(), input = project) {
  const invoke = vi.fn<(method: string, params?: unknown) => Promise<unknown>>(async (method) => {
    const results: Record<string, unknown> = {
      export_timeline: data,
      make_proxy: { path: '/c/p.mp4' },
      probe: { fps: 10 },
      render_still: { path: '/c/s.png' },
      render_timeline_proxy: { path: '/c/full-timeline.mp4', fps: 30, duration: 4 },
    };
    return { ok: true, result: results[method] };
  });
  const rpc = { invoke } as unknown as PreviewRpc;
  const view = render(
    <PreviewPanel
      project={input}
      rpc={() => rpc}
      clock={clock}
      loadTexture={async (path) => ({ path }) as unknown as CanvasImageSource}
      beforeProxy={async () => {}}
      stillDelayMs={0}
    />,
  );
  return { ...view, invoke, clock };
}

function ready(): HTMLVideoElement {
  const video = screen.getByTestId('preview-video') as HTMLVideoElement;
  Object.defineProperties(video, {
    readyState: { value: 2 },
    duration: { value: 10 },
    videoWidth: { value: 100 },
    videoHeight: { value: 100 },
    currentTime: { value: 0, writable: true },
    playbackRate: { value: 1, writable: true },
  });
  act(() => {
    video.dispatchEvent(new Event('loadedmetadata'));
  });
  return video;
}

// jsdom serves the page over http, so local media goes through the mantlegle-media: protocol.
const loaded = () =>
  waitFor(() => {
    expect(drew('/c/bg.png')).toBe(true);
    expect(screen.getByTestId('preview-video').getAttribute('src')).toBe(
      'mantlegle-media://media/c/p.mp4',
    );
  });

beforeEach(() => {
  const ctx = {
    drawImage,
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
});

afterEach(() => {
  cleanup();
  drawImage.mockClear();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
});

describe('PreviewPanel', () => {
  it('draws the exported timeline at the video frame time and cancels on unmount', async () => {
    const frames: FrameCb[] = [];
    const cancel = vi.fn();
    Object.assign(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: (cb: FrameCb) => frames.push(cb),
      cancelVideoFrameCallback: cancel,
    });
    const view = mount();
    await loaded();
    const video = ready();
    expect(drew('/c/a.png')).toBe(false);
    act(() => frames[frames.length - 1]?.(0, { mediaTime: 2 }));
    expect(view.clock.time()).toBe(2);
    expect(drew('/c/a.png')).toBe(true);
    expect(drawImage.mock.calls.some((c) => c[0] === video)).toBe(true);
    view.unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it('falls back to animation frames', async () => {
    let tick: () => void = () => {};
    const caf = vi.fn();
    const clock = createPlaybackClock({
      raf: (cb) => {
        tick = cb;
        return 9;
      },
      caf,
    });
    const view = mount(timeline(), clock);
    await loaded();
    const video = ready();
    video.currentTime = 2;
    act(() => tick());
    expect(drew('/c/a.png')).toBe(true);
    view.unmount();
    expect(caf).toHaveBeenCalledWith(9);
  });

  it('requests and shows an accurate frame', async () => {
    const { invoke } = mount();
    await loaded();
    fireEvent.click(screen.getByTestId('preview-accurate'));
    const img = await screen.findByTestId('preview-still');
    expect(img.getAttribute('src')).toContain('mantlegle-media://media/c/s.png?v=');
    expect(invoke).toHaveBeenCalledWith(
      'render_still',
      expect.objectContaining({ t: 0, cache_dir: '/c', job: { video: '/m/a.mp4' } }),
    );
  });

  it('uses an engine still for an unsupported preset', async () => {
    const { invoke } = mount(timeline({ start: 0, anim: 'not_ported' }));
    await screen.findByTestId('preview-still');
    expect(invoke.mock.calls.some((c) => c[0] === 'render_still')).toBe(true);
  });
});

describe('preview support', () => {
  it('reduces and gradually restores detail', () => {
    const guard = createPerfGuard({ budgetMs: 10, degradeAfter: 2, recoverAfter: 3 });
    for (let i = 0; i < 6; i++) guard.report(20);
    expect(guard.level()).toBe(2);
    for (let i = 0; i < 3; i++) guard.report(1);
    expect(guard.level()).toBe(1);
    for (let i = 0; i < 3; i++) guard.report(1);
    expect(guard.level()).toBe(0);
  });

  it('ignores stale and failed still responses correctly', async () => {
    const pending: ((v: unknown) => void)[] = [];
    const rpc = {
      invoke: () => new Promise((resolve) => pending.push(resolve)),
    } as unknown as PreviewRpc;
    const requester = createStillRequester({ rpc: () => rpc, onChange: () => {} });
    const first = requester.request({}, 1, '/c');
    const second = requester.request({}, 2, '/c');
    pending[1]?.({ ok: true, result: { path: '/c/new.png' } });
    pending[0]?.({ ok: true, result: { path: '/c/old.png' } });
    await Promise.all([first, second]);
    expect(requester.state()).toMatchObject({ status: 'ready', t: 2 });
    const third = requester.request({}, 3, '/c');
    pending[2]?.({ ok: false, error: { code: 'X', message: 'boom' } });
    await third;
    expect(requester.state()).toMatchObject({ status: 'error', message: 'boom' });
  });

  it('does not take keys from text inputs and builds file URLs', () => {
    const seen: (KeyAction | null)[] = [];
    const listener = (e: KeyboardEvent) => seen.push(keyAction(e));
    window.addEventListener('keydown', listener);
    const input = document.body.appendChild(document.createElement('input'));
    fireEvent.keyDown(input, { code: 'Space' });
    fireEvent.keyDown(document.body, { code: 'Space' });
    fireEvent.keyDown(document.body, { code: 'KeyF', ctrlKey: true });
    window.removeEventListener('keydown', listener);
    input.remove();
    expect(seen).toEqual([null, 'toggle', null]);
    expect(toFileUrl('C:\\a b\\x.mp4')).toBe('file:///C:/a%20b/x.mp4');
  });
});


it('requests the paused multitrack frame at the shared clock position', async () => {
  const clock = createPlaybackClock();
  const input = { ...project, job: { ...project.job, timeline: { tracks: [] } } };
  const view = mount(timeline(), clock, input);
  await waitFor(() => expect((screen.getByTestId('preview-toggle') as HTMLButtonElement).disabled).toBe(false));
  act(() => clock.seek(2.3));
  await waitFor(() => expect(view.invoke).toHaveBeenCalledWith('render_still', expect.objectContaining({ t: 2.3 })));
});

it('plays the rendered timeline instead of a source proxy', async () => {
  const clock = createPlaybackClock();
  const input = { ...project, job: { ...project.job, timeline: { tracks: [] } } };
  const view = mount(timeline(), clock, input);
  await waitFor(() => expect((screen.getByTestId('preview-toggle') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId('preview-toggle'));
  await waitFor(() =>
    expect(screen.getByTestId('preview-video').getAttribute('src')).toBe(
      'mantlegle-media://media/c/full-timeline.mp4',
    ),
  );
  expect(view.invoke.mock.calls.map(([method]) => method)).not.toContain('make_proxy');
  const video = ready();
  const play = vi.spyOn(video, 'play').mockResolvedValue();
  fireEvent.loadedData(video);
  expect(play).toHaveBeenCalledOnce();
});
