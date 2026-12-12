// Playback clock over a <video>. Per-frame time goes to onFrame listeners; the zustand store only
// changes on seeks, play/pause and timeupdate, so React does not re-render on every video frame.
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import {
  IDENTITY_MAPPING,
  clampSeek,
  frameIndex,
  frameTime,
  normalizeLoop,
  playableDuration,
  toMediaTime,
  toTimelineTime,
} from './timeMapping';
import type { LoopRange, TimeMapping } from './timeMapping';

/** The part of HTMLVideoElement the clock uses. */
export interface VideoLike {
  currentTime: number;
  readonly duration: number;
  readonly readyState: number;
  readonly seeking?: boolean;
  playbackRate: number;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  requestVideoFrameCallback?(cb: (now: number, meta: { mediaTime: number }) => void): number;
  cancelVideoFrameCallback?(handle: number): void;
}

export interface ClockSnapshot {
  /** Timeline seconds. */
  time: number;
  duration: number;
  fps: number;
  playing: boolean;
  seeking: boolean;
  ready: boolean;
  loop: LoopRange | null;
}

/** Piecewise timeline <-> source map (the EDL, P30). Present only when the project cuts something. */
export interface SourceMap {
  readonly duration: number;
  toSource(t: number): number | null;
  toTimeline(src: number): number | null;
  /** Source time to continue from, or null when nothing is kept after it. */
  nextRetained(src: number): number | null;
}

export interface ClockConfig {
  /** Timeline duration in seconds. */
  duration: number;
  fps?: number;
  mapping?: TimeMapping;
  /** Cut map: playback skips the removed ranges. Absent/null = play the whole source (unchanged behaviour). */
  sourceMap?: SourceMap | null;
}

export interface PlaybackClock {
  readonly store: StoreApi<ClockSnapshot>;
  /** Returns the detach function (removes listeners and pending callbacks). */
  attach(video: VideoLike): () => void;
  configure(config: ClockConfig): void;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(t: number): void;
  step(frames: number): void;
  setLoop(loop: LoopRange | null): void;
  /** Latest timeline time, updated on every presented frame. */
  time(): number;
  onFrame(listener: (t: number) => void): () => void;
}

export interface ClockDeps {
  /** Fallback scheduler used when requestVideoFrameCallback is missing. */
  raf?: (cb: () => void) => number;
  caf?: (handle: number) => void;
}

export function createPlaybackClock(deps: ClockDeps = {}): PlaybackClock {
  const raf = deps.raf ?? ((cb: () => void) => window.requestAnimationFrame(cb));
  const caf = deps.caf ?? ((handle: number) => window.cancelAnimationFrame(handle));
  const store = createStore<ClockSnapshot>()(() => ({
    time: 0,
    duration: 0,
    fps: 30,
    playing: false,
    seeking: false,
    ready: false,
    loop: null,
  }));
  const listeners = new Set<(t: number) => void>();
  let video: VideoLike | null = null;
  let mapping = IDENTITY_MAPPING;
  let sourceMap: SourceMap | null = null;
  let timelineDuration = 0;
  let time = 0;

  const emit = (t: number): void => {
    time = t;
    for (const listener of listeners) listener(t);
  };
  const publish = (t: number): void => {
    time = t;
    store.setState({ time: t });
    emit(t);
  };
  const read = (): number =>
    video
      ? sourceMap
        ? (sourceMap.toTimeline(video.currentTime) ?? time)
        : toTimelineTime(video.currentTime, mapping)
      : time;
  const refreshDuration = (): void => {
    const { ready, fps, loop } = store.getState();
    const media = video && ready ? video.duration : Number.NaN;
    const duration = sourceMap ? sourceMap.duration : playableDuration(timelineDuration, media, mapping);
    store.setState({ duration, loop: normalizeLoop(loop, duration, fps) });
  };

  const seek = (t: number): void => {
    const { duration, fps, ready } = store.getState();
    const target = clampSeek(t, duration, fps);
    if (video && ready) {
      store.setState({ seeking: true });
      video.currentTime = sourceMap ? (sourceMap.toSource(target) ?? target) : toMediaTime(target, mapping);
    }
    publish(target);
  };
  const pause = (): void => video?.pause();
  const play = (): void => {
    const { ready, loop, duration, fps } = store.getState();
    if (!video || !ready) return;
    if (loop && (time < loop.start || time >= loop.end - 1 / fps)) seek(loop.start);
    else if (duration > 0 && time >= duration - 1.5 / fps) seek(0);
    void Promise.resolve(video.play()).catch(() => store.setState({ playing: false }));
  };

  /** One presented (or polled) media time. */
  const observe = (media: number): void => {
    const { ready, seeking, playing, loop, duration } = store.getState();
    if (!ready || seeking) return;
    if (sourceMap) {
      const next = sourceMap.nextRetained(media);
      if (next === null) {
        pause();
        seek(duration);
        return;
      }
      if (Math.abs(next - media) > 1e-4) {
        // Playback reached a removed range: jump over it instead of playing it.
        if (video) {
          store.setState({ seeking: true });
          video.currentTime = next;
        }
        return;
      }
    }
    const t = sourceMap ? (sourceMap.toTimeline(media) ?? time) : toTimelineTime(media, mapping);
    if (playing && loop && t >= loop.end - 1e-6) {
      seek(loop.start);
      return;
    }
    if (playing && duration > 0 && t >= duration - 1e-6) {
      pause();
      seek(duration);
      return;
    }
    emit(t);
  };

  const startPump = (v: VideoLike): (() => void) => {
    let stopped = false;
    let handle = 0;
    if (v.requestVideoFrameCallback) {
      const onVideoFrame = (_now: number, meta: { mediaTime: number }): void => {
        if (stopped) return;
        observe(meta.mediaTime);
        handle = v.requestVideoFrameCallback?.(onVideoFrame) ?? 0;
      };
      handle = v.requestVideoFrameCallback(onVideoFrame);
      return () => {
        stopped = true;
        v.cancelVideoFrameCallback?.(handle);
      };
    }
    // Fallback: poll currentTime. The video stays the only time source, so nothing can drift.
    let last = Number.NaN;
    const tick = (): void => {
      if (stopped) return;
      if (v.currentTime !== last) {
        last = v.currentTime;
        observe(last);
      }
      handle = raf(tick);
    };
    handle = raf(tick);
    return () => {
      stopped = true;
      caf(handle);
    };
  };

  const attach = (v: VideoLike): (() => void) => {
    video = v;
    const handlers: Record<string, () => void> = {
      loadedmetadata: () => {
        store.setState({ ready: true, seeking: false });
        v.playbackRate = mapping.rate;
        refreshDuration();
        if (time > 0) seek(time);
        else publish(0);
      },
      play: () => store.setState({ playing: true }),
      pause: () => {
        store.setState({ playing: false });
        if (!store.getState().seeking) publish(read());
      },
      seeked: () => {
        if (v.seeking) return;
        store.setState({ seeking: false });
        publish(read());
      },
      timeupdate: () => {
        if (store.getState().ready && !store.getState().seeking) store.setState({ time: read() });
      },
      ended: () => {
        const { loop } = store.getState();
        if (!loop) {
          store.setState({ playing: false });
          return;
        }
        seek(loop.start);
        void Promise.resolve(v.play()).catch(() => store.setState({ playing: false }));
      },
      emptied: () => store.setState({ ready: false, playing: false, seeking: false }),
      error: () => store.setState({ ready: false, playing: false, seeking: false }),
    };
    for (const [type, handler] of Object.entries(handlers)) v.addEventListener(type, handler);
    const stopPump = startPump(v);
    if (v.readyState >= 1) handlers['loadedmetadata']?.();
    return () => {
      stopPump();
      for (const [type, handler] of Object.entries(handlers)) v.removeEventListener(type, handler);
      if (video === v) {
        video = null;
        store.setState({ ready: false, playing: false, seeking: false });
      }
    };
  };

  return {
    store,
    attach,
    configure: (config) => {
      timelineDuration = config.duration;
      mapping = config.mapping ?? IDENTITY_MAPPING;
      sourceMap = config.sourceMap ?? null;
      if (config.fps !== undefined && config.fps > 0) store.setState({ fps: config.fps });
      if (video) video.playbackRate = sourceMap ? 1 : mapping.rate;
      refreshDuration();
    },
    play,
    pause,
    toggle: () => (store.getState().playing ? pause() : play()),
    seek,
    step: (frames) => {
      const { fps } = store.getState();
      pause();
      seek(frameTime(frameIndex(time, fps) + frames, fps));
    },
    setLoop: (loop) => {
      const { duration, fps } = store.getState();
      store.setState({ loop: normalizeLoop(loop, duration, fps) });
    },
    time: () => time,
    onFrame: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
