// Preview time mapping over the EDL (P30): the map itself, and the clock skipping a removed range.
import { describe, expect, it } from 'vitest';
import { createEdlMap, edlMapFor } from './edlMapping';
import { createPlaybackClock } from './playbackClock';
import type { VideoLike } from './playbackClock';

const EDL = {
  segments: [
    { src_in: 0, src_out: 2 },
    { src_in: 4, src_out: 6 },
  ],
};

function fakeVideo(duration = 10): VideoLike & {
  emit(type: string): void;
  frame(mediaTime: number): void;
} {
  const listeners: Record<string, (() => void)[]> = {};
  let frameCb: ((now: number, meta: { mediaTime: number }) => void) | null = null;
  const v = {
    currentTime: 0,
    duration,
    readyState: 1,
    seeking: false,
    playbackRate: 1,
    play: () => undefined,
    pause: () => undefined,
    addEventListener: (type: string, listener: () => void) => {
      (listeners[type] ??= []).push(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners[type] = (listeners[type] ?? []).filter((l) => l !== listener);
    },
    requestVideoFrameCallback: (cb: (now: number, meta: { mediaTime: number }) => void) => {
      frameCb = cb;
      return 1;
    },
    cancelVideoFrameCallback: () => {
      frameCb = null;
    },
    emit: (type: string) => {
      for (const l of listeners[type] ?? []) l();
    },
    frame: (mediaTime: number) => {
      const cb = frameCb;
      if (cb) cb(0, { mediaTime });
    },
  };
  return v;
}

describe('createEdlMap', () => {
  it('is null when the job keeps everything', () => {
    expect(createEdlMap(null)).toBeNull();
    expect(createEdlMap({ on: false, segments: EDL.segments })).toBeNull();
    expect(createEdlMap({ segments: [] })).toBeNull();
    expect(createEdlMap({ segments: [{ src_in: 3, src_out: 1 }] })).toBeNull();
    expect(edlMapFor({})).toBeNull();
  });

  it('maps timeline to source across a cut, and reports the output duration', () => {
    const map = createEdlMap(EDL)!;
    expect(map.duration).toBe(4);
    expect(map.toSource(0)).toBe(0);
    expect(map.toSource(2)).toBe(4);
    expect(map.toSource(3)).toBe(5);
    expect(map.toSource(4)).toBeNull();
    expect(map.toTimeline(1)).toBe(1);
    expect(map.toTimeline(3)).toBeNull();
  });

  it('says where playback continues from a removed source time', () => {
    const map = createEdlMap(EDL)!;
    expect(map.nextRetained(1)).toBe(1); // kept
    expect(map.nextRetained(3)).toBe(4); // inside the removed range
    expect(map.nextRetained(2)).toBe(2); // on a cut: the next range starts here
    expect(map.nextRetained(7)).toBeNull(); // past the end
  });
});

describe('playback clock with a cut map', () => {
  it('jumps over a removed range instead of playing it', () => {
    const clock = createPlaybackClock();
    const video = fakeVideo();
    const map = createEdlMap(EDL)!;
    clock.configure({ duration: 0, fps: 30, sourceMap: map });
    clock.attach(video);

    // Kept source time maps straight through.
    video.frame(1);
    expect(clock.time()).toBe(1);

    // Removed source time: the clock seeks the video to the next kept range and publishes nothing.
    video.frame(3);
    expect(video.currentTime).toBe(4);
    expect(clock.time()).toBe(1);

    // The seek lands: output time 2 is the start of the second kept range.
    video.currentTime = 4;
    video.emit('seeked');
    expect(clock.time()).toBe(2);
  });

  it('seeks through the map, so a timeline time inside the second range hits the right source time', () => {
    const clock = createPlaybackClock();
    const video = fakeVideo();
    clock.configure({ duration: 0, fps: 30, sourceMap: createEdlMap(EDL)! });
    clock.attach(video);
    clock.seek(3);
    expect(video.currentTime).toBe(5);
  });

  it('keeps the unchanged behaviour when there is no map', () => {
    const clock = createPlaybackClock();
    const video = fakeVideo();
    clock.configure({ duration: 4, fps: 30 });
    clock.attach(video);
    video.frame(2.5);
    expect(clock.time()).toBe(2.5);
    clock.seek(1);
    expect(video.currentTime).toBe(1);
  });
});
