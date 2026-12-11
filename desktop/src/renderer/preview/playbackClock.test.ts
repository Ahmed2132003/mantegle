import { describe, expect, it, vi } from 'vitest';
import { createPlaybackClock } from './playbackClock';
import type { VideoLike } from './playbackClock';

type FrameCb = (now: number, meta: { mediaTime: number }) => void;

class FakeVideo implements VideoLike {
  currentTime = 0;
  duration = 10;
  readyState = 1;
  seeking = false;
  playbackRate = 1;
  listeners = new Map<string, Set<() => void>>();
  frames = new Map<number, FrameCb>();
  requestVideoFrameCallback?: (cb: FrameCb) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
  private next = 0;

  constructor(withFrameCallback = true) {
    if (!withFrameCallback) return;
    this.requestVideoFrameCallback = (cb) => {
      this.frames.set(++this.next, cb);
      return this.next;
    };
    this.cancelVideoFrameCallback = (handle) => {
      this.frames.delete(handle);
    };
  }
  play() {
    this.fire('play');
    return Promise.resolve();
  }
  pause() {
    this.fire('pause');
  }
  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set<() => void>();
    this.listeners.set(type, set.add(listener));
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  present(mediaTime: number) {
    const pending = [...this.frames.values()];
    this.frames.clear();
    this.currentTime = mediaTime;
    for (const cb of pending) cb(0, { mediaTime });
  }
}

function setup(video = new FakeVideo(), deps = {}) {
  const clock = createPlaybackClock(deps);
  clock.configure({ duration: 4, fps: 10 });
  const detach = clock.attach(video);
  return { clock, video, detach };
}

describe('playback clock', () => {
  it('follows presented frames and play/pause state', () => {
    const { clock, video } = setup();
    const seen: number[] = [];
    clock.onFrame((t) => seen.push(t));
    clock.play();
    expect(clock.store.getState().playing).toBe(true);
    video.present(1.2);
    expect(clock.time()).toBe(1.2);
    expect(seen).toContain(1.2);
    clock.pause();
    expect(clock.store.getState()).toMatchObject({ playing: false, time: 1.2 });
  });

  it('updates immediately on seek and ignores stale frames until seeked', () => {
    const { clock, video } = setup();
    clock.play();
    clock.seek(2);
    expect(clock.store.getState()).toMatchObject({ time: 2, seeking: true });
    video.present(0.5);
    expect(clock.time()).toBe(2);
    video.currentTime = 2;
    video.fire('seeked');
    expect(clock.store.getState().seeking).toBe(false);
    clock.seek(-5);
    expect(clock.time()).toBe(0);
    clock.seek(100);
    expect(clock.time()).toBeCloseTo(3.9001, 6);
  });

  it('steps by one frame and stops at both ends', () => {
    const { clock } = setup();
    clock.step(-1);
    expect(clock.time()).toBe(0);
    clock.step(1);
    clock.step(1);
    expect(clock.time()).toBeCloseTo(0.2001, 6);
    clock.seek(100);
    clock.step(1);
    expect(clock.time()).toBeCloseTo(3.9001, 6);
  });

  it('wraps at the loop end', () => {
    const { clock, video } = setup();
    clock.setLoop({ start: 1, end: 2 });
    clock.seek(1.5);
    video.fire('seeked');
    clock.play();
    video.present(2);
    expect(clock.time()).toBe(1);
    expect(video.currentTime).toBe(1);
  });

  it('removes listeners and pending frame callbacks', () => {
    const { video, detach } = setup();
    detach();
    expect(video.frames.size).toBe(0);
    expect([...video.listeners.values()].every((s) => s.size === 0)).toBe(true);
  });

  it('polls currentTime when requestVideoFrameCallback is missing', () => {
    let tick: () => void = () => {};
    const raf = vi.fn((cb: () => void) => {
      tick = cb;
      return 5;
    });
    const caf = vi.fn();
    const { clock, video, detach } = setup(new FakeVideo(false), { raf, caf });
    video.currentTime = 1.5;
    tick();
    expect(clock.time()).toBe(1.5);
    detach();
    expect(caf).toHaveBeenCalledWith(5);
  });
});
