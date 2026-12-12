import { resolveProjectBroll } from '../../shared/projectBroll';
import { resolveProjectLuts } from '../../shared/projectLuts';
// Live preview: the proxy <video> is the clock and the texture of the compositor's video layer.
// The canvas on top draws every layer in engine order; an engine still can be shown over it.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { MediaEntry } from '../../shared/ipc';
import { mediaStore, selectProject, useProjectStore } from '../store';
import { SpriteCache, createCanvas2DBackend, preloadTimeline, renderFrame } from './compositor';
import type { Canvas2DLike, Timeline } from './compositor';
import { createPlaybackClock } from './playbackClock';
import type { PlaybackClock, VideoLike } from './playbackClock';
import {
  DETAIL_SCALES,
  cacheParam,
  createPerfGuard,
  createStillRequester,
  keyAction,
  resolveVideoSource,
  toFileUrl,
  toVideoBox,
} from './previewSupport';
import type { KeyAction, PreviewRpc, StillState } from './previewSupport';

export interface PreviewProject {
  job: Record<string, unknown>;
  folder: string | null;
  media: readonly MediaEntry[];
}

/** Every prop is optional; they replace the app's stores and browser facilities in tests. */
export interface PreviewPanelProps {
  project?: PreviewProject;
  rpc?: () => PreviewRpc | undefined;
  clock?: PlaybackClock;
  loadTexture?: (path: string) => Promise<CanvasImageSource>;
  /** Awaited before make_proxy so it does not run beside the Media Bin's own generation. */
  beforeProxy?: () => Promise<void>;
  stillDelayMs?: number;
}

interface Scene {
  timeline: Timeline;
  sprites: SpriteCache<CanvasImageSource>;
  job: Record<string, unknown>;
  sourceJob: Record<string, unknown>;
}

const NO_MEDIA: readonly MediaEntry[] = [];
const defaultRpc = (): PreviewRpc | undefined => window.mantegle?.rpc;
const defaultBeforeProxy = (): Promise<void> => mediaStore.getState().idle();
const loadImage = (path: string): Promise<CanvasImageSource> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(path));
    img.src = toFileUrl(path);
  });

const layer: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'contain',
};

export function PreviewPanel(props: PreviewPanelProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const job = props.project ? props.project.job : (stored?.job ?? null);
  const multiTrack = Array.isArray((job?.timeline as { tracks?: unknown[] } | undefined)?.tracks);
  const folder = props.project ? props.project.folder : storedFolder;
  const media = (props.project ? props.project.media : stored?.media) ?? NO_MEDIA;
  const videoSource = job ? resolveVideoSource(job['video'], folder, media) : null;
  const cacheDir = folder ? `${folder}/cache` : null;

  const deps = useRef(props);
  deps.current = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene | null>(null);

  const [clock] = useState(() => props.clock ?? createPlaybackClock());
  const [guard] = useState(() => createPerfGuard());
  const [still, setStill] = useState<StillState>({ status: 'idle' });
  const [requester] = useState(() =>
    createStillRequester({
      rpc: () => (deps.current.rpc ?? defaultRpc)(),
      onChange: setStill,
    }),
  );
  const [scene, setScene] = useState<Scene | null>(null);
  const [proxy, setProxy] = useState<{ url: string; fps: number } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [proxyProgress, setProxyProgress] = useState<number | null>(null);
  const [requestedJob, setRequestedJob] = useState<typeof job>(null);
  const autoPlay = useRef(false);
  const sceneForJob = scene?.sourceJob === job ? scene : null;
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [needsStill, setNeedsStill] = useState(false);
  const [missing, setMissing] = useState(0);
  const snap = useStore(clock.store);

  const draw = useCallback(
    (time: number): void => {
      const canvas = canvasRef.current;
      const current = sceneRef.current;
      if (!canvas || !current || multiTrack) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { timeline, sprites } = current;
      const { w: W, h: H } = timeline.canvas;
      // Detail is only reduced during playback; a paused frame is always drawn at full size.
      const playing = clock.store.getState().playing;
      const scale = DETAIL_SCALES[playing ? guard.level() : 0] ?? 1;
      const width = Math.max(1, Math.round(W * scale));
      const height = Math.max(1, Math.round(H * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;

      const started = performance.now();
      ctx.setTransform(width / W, 0, 0, height / H, 0, 0);
      const video = videoRef.current;
      const box = toVideoBox(timeline.video_box);
      const hasFrame = !!video && video.readyState >= 2 && video.videoWidth > 0;
      const result = renderFrame<CanvasImageSource>(
        createCanvas2DBackend(ctx as unknown as Canvas2DLike<CanvasImageSource>),
        timeline,
        time,
        {
          sprites,
          video: box
            ? {
                box,
                ...(hasFrame
                  ? { texture: video, size: { w: video.videoWidth, h: video.videoHeight } }
                  : {}),
              }
            : undefined,
        },
      );
      if (playing) guard.report(performance.now() - started);
      setNeedsStill(result.engineStillItems.length > 0);
      setMissing(result.missing.length);
    },
    [clock, guard, multiTrack],
  );

  const redraw = (): void => { if (!multiTrack) draw(clock.time()); };

  useEffect(() => {
    const video = videoRef.current;
    const offFrame = clock.onFrame(draw);
    const detach = video ? clock.attach(video as unknown as VideoLike) : undefined;
    // A still belongs to one position: drop it as soon as the playhead leaves it.
    const offStore = clock.store.subscribe((s, prev) => {
      const current = requester.state();
      if (current.status === 'idle') return;
      const moved = !s.playing && Math.abs(s.time - current.t) > 1 / s.fps + 0.001;
      if ((s.playing && !prev.playing) || (s.seeking && !prev.seeking) || moved) requester.clear();
    });
    return () => {
      offStore();
      offFrame();
      detach?.();
      requester.cancel();
    };
  }, [clock, draw, requester]);

  // export_timeline -> sprite textures -> compositor.
  useEffect(() => {
    let alive = true;
    requester.clear();
    setTimelineError(null);
    if (!job) {
      setScene(null);
      return;
    }
    const load = async (): Promise<void> => {
      const rpc = (deps.current.rpc ?? defaultRpc)();
      if (!rpc) throw new Error('the engine RPC is not available');
      const engineJob = resolveProjectBroll(resolveProjectLuts(videoSource ? { ...job, video: videoSource } : job, folder), folder);
      const out = await rpc.invoke('export_timeline', { job: engineJob, ...cacheParam(cacheDir) });
      if (!alive) return;
      if (!out.ok) throw new Error(out.error.message);
      const timeline = out.result as unknown as Timeline;
      if (!timeline?.canvas || !Array.isArray(timeline.items)) {
        throw new Error('export_timeline returned no timeline');
      }
      const sprites = new SpriteCache(deps.current.loadTexture ?? loadImage);
      await preloadTimeline(sprites, timeline);
      if (alive) setScene({ timeline, sprites, job: engineJob, sourceJob: job });
    };
    load().catch((e: Error) => {
      if (!alive) return;
      setScene(null);
      setTimelineError(e.message);
    });
    return () => {
      alive = false;
    };
  }, [job, videoSource, folder, cacheDir, requester]);

  // Proxy (cached by the engine, so an existing one returns at once) and its frame rate.
  useEffect(() => {
    let alive = true;
    setProxy(null);
    setProxyError(null);
    setPreparing(!multiTrack && videoSource !== null);
    if (multiTrack || videoSource === null) return;
    const load = async (): Promise<void> => {
      await (deps.current.beforeProxy ?? defaultBeforeProxy)();
      const rpc = (deps.current.rpc ?? defaultRpc)();
      if (!rpc) throw new Error('the engine RPC is not available');
      if (!alive) return;
      const out = await rpc.invoke('make_proxy', { src: videoSource, ...cacheParam(cacheDir) });
      if (!out.ok) throw new Error(out.error.message);
      const path = out.result['path'];
      if (typeof path !== 'string') throw new Error('make_proxy returned no path');
      const info = await rpc.invoke('probe', { path, ...cacheParam(cacheDir) });
      if (!alive) return;
      const fps = info.ok && info.result.fps > 0 ? info.result.fps : 30;
      setProxy({ url: toFileUrl(path), fps });
      setPreparing(false);
    };
    load().catch((e: Error) => {
      if (!alive) return;
      setProxyError(e.message);
      setPreparing(false);
    });
    return () => {
      alive = false;
    };
  }, [multiTrack, videoSource, cacheDir]);

  // A timeline uses the full export graph, never the first source as a surrogate. Prepare only when requested.
  useEffect(() => {
    if (!multiTrack || !sceneForJob || requestedJob !== job) return;
    const rpc = (deps.current.rpc ?? defaultRpc)();
    if (!rpc) return;
    let active = true;
    let pending = true;
    const id = globalThis.crypto.randomUUID();
    setProxyError(null);
    setProxyProgress(null);
    setPreparing(true);
    const off = window.mantegle?.onEvent((ev) => {
      if (ev.progressId === id && typeof ev.pct === 'number' && active) setProxyProgress(ev.pct);
    }, { events: ['progress'] });
    void rpc.invoke('render_timeline_proxy', {
      job: sceneForJob.job, previewId: id, progressId: id, ...cacheParam(cacheDir),
    }).then((res) => {
      if (!active) return;
      if (!res.ok) throw new Error(res.error.message);
      if (!res.result.path || !res.result.fps) throw new Error('the engine returned no timeline playback file');
      autoPlay.current = true;
      setProxy({ url: toFileUrl(res.result.path), fps: res.result.fps });
    }).catch((err: Error) => {
      if (!active) return;
      void rpc.invoke('cancel', { jobId: `preview-${id}` }).catch(() => {});
      setProxyError(err.message);
      setRequestedJob(null);
    }).finally(() => {
      pending = false;
      if (active) setPreparing(false);
    });
    return () => {
      active = false;
      off?.();
      if (pending) void rpc.invoke('cancel', { jobId: `preview-${id}` }).catch(() => {});
      autoPlay.current = false;
      clock.pause();
      setPreparing(false);
      setProxy(null);
    };
  }, [multiTrack, sceneForJob, job, requestedJob, cacheDir, clock]);

  useEffect(() => {
    sceneRef.current = scene;
    clock.configure({ duration: scene?.timeline.duration ?? 0, fps: proxy?.fps });
    if (scene) draw(clock.time());
    else {
      setNeedsStill(false);
      setMissing(0);
    }
  }, [scene, proxy, clock, draw]);

  const accurate = useCallback((): void => {
    const current = sceneRef.current;
    if (!current) return;
    if (clock.store.getState().playing) {
      clock.pause();
      clock.seek(clock.time());
    }
    void requester.request(current.job, clock.time(), current.timeline.cache_dir);
  }, [clock, requester]);

  // Presets the TS port lacks need an engine still (P17); requested once the playhead rests.
  useEffect(() => {
    if ((!needsStill && !multiTrack) || !sceneForJob || (multiTrack && proxy) || snap.playing || snap.seeking) return;
    const id = setTimeout(() => {
      const current = requester.state();
      if (current.status !== 'idle' && Math.abs(current.t - clock.time()) <= 1 / snap.fps) return;
      accurate();
    }, props.stillDelayMs ?? 250);
    return () => clearTimeout(id);
  }, [
    needsStill,
    multiTrack,
    proxy,
    sceneForJob,
    snap.playing,
    snap.seeking,
    snap.time,
    snap.fps,
    props.stillDelayMs,
    accurate,
    clock,
    requester,
  ]);

  const run = useCallback(
    (action: KeyAction): void => {
      const { loop, duration, fps } = clock.store.getState();
      const now = clock.time();
      const actions: Record<KeyAction, () => void> = {
        toggle: () => {
          if (multiTrack && !snap.ready) {
            if (preparing) setRequestedJob(null);
            else if (sceneForJob) setRequestedJob(job);
            return;
          }
          clock.toggle();
        },
        prevFrame: () => clock.step(-1),
        nextFrame: () => clock.step(1),
        back: () => clock.seek(now - 1),
        forward: () => clock.seek(now + 1),
        home: () => clock.seek(0),
        end: () => clock.seek(duration),
        loopIn: () => clock.setLoop({ start: now, end: loop && loop.end > now ? loop.end : duration }),
        loopOut: () =>
          clock.setLoop({
            start: loop && loop.start < now ? loop.start : 0,
            end: now + 1 / fps,
          }),
        loopClear: () => clock.setLoop(null),
        accurate,
      };
      actions[action]();
    },
    [clock, accurate, multiTrack, snap.ready, preparing, sceneForJob, job],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const action = keyAction(e);
      if (!action) return;
      e.preventDefault();
      run(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run]);

  const button = (action: KeyAction, label: string, disabled = false) => (
    <button
      type="button"
      data-testid={`preview-${action}`}
      disabled={disabled}
      onClick={() => run(action)}
    >
      {label}
    </button>
  );

  const error = timelineError ?? proxyError ?? (still.status === 'error' ? still.message : null);

  return (
    <section
      className="panel panel--center"
      data-testid="preview-panel"
      style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}
    >
      <h2>{t('panel.preview', 'Preview')}</h2>
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <video
          ref={videoRef}
          data-testid="preview-video"
          src={proxy?.url}
          preload="auto"
          playsInline
          onLoadedData={() => {
            redraw();
            if (multiTrack && autoPlay.current) {
              autoPlay.current = false;
              clock.play();
            }
          }}
          onSeeked={redraw}
          onError={() => setProxyError(t('preview.videoError', 'The proxy video cannot be played'))}
          style={{ ...layer, opacity: !multiTrack && scene ? 0 : 1 }}
        />
        <canvas
          ref={canvasRef}
          data-testid="preview-canvas"
          style={{ ...layer, visibility: !multiTrack && scene ? 'visible' : 'hidden' }}
        />
        {still.status === 'ready' && (
          <img
            data-testid="preview-still"
            src={still.url}
            alt={t('preview.still', 'Engine frame')}
            onError={() => requester.fail(t('preview.stillError', 'The engine frame is invalid'))}
            style={layer}
          />
        )}
      </div>
      <div role="status" data-testid="preview-status">
        {preparing && <span>{multiTrack
          ? t('preview.timelinePreparing', 'Preparing timeline playback…')
          : t('preview.proxy', 'Preparing proxy video…')}{multiTrack && proxyProgress !== null ? ` ${Math.round(proxyProgress)}%` : ''} </span>}
        {still.status === 'loading' && <span>{t('preview.rendering', 'Rendering frame…')} </span>}
        {still.status === 'ready' && (
          <span>{t('preview.stillNote', 'Engine frame')} </span>
        )}
        {multiTrack && snap.playing && (
          <span>{t('preview.timelineProxy', 'Playing the rendered timeline preview')} </span>
        )}
        {needsStill && snap.playing && (
          <span>{t('preview.unsupported', 'Some animations show only when paused')} </span>
        )}
        {missing > 0 && <span>{t('preview.missing', 'Some layers could not be drawn')} </span>}
        {error && <span data-testid="preview-error">{error}</span>}
      </div>
      <div dir="ltr" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
        <input
          type="range"
          data-testid="preview-seek"
          aria-label={t('preview.seek', 'Seek')}
          min={0}
          max={snap.duration}
          step="any"
          value={Math.min(snap.time, snap.duration)}
          onChange={(e) => clock.seek(Number(e.target.value))}
          style={{ width: '100%' }}
        />
        {button('prevFrame', t('preview.prevFrame', 'Previous frame'))}
        {button(
          'toggle',
          multiTrack && preparing ? t('preview.cancelPreparation', 'Cancel preparation')
            : snap.playing ? t('preview.pause', 'Pause') : t('preview.play', 'Play'),
          multiTrack ? !sceneForJob : !snap.ready,
        )}
        {button('nextFrame', t('preview.nextFrame', 'Next frame'))}
        {button('loopIn', t('preview.loopIn', 'Loop in'))}
        {button('loopOut', t('preview.loopOut', 'Loop out'))}
        {button('loopClear', t('preview.loopClear', 'Clear loop'), !snap.loop)}
        {button('accurate', t('preview.accurate', 'Accurate frame'), !scene)}
        <span data-testid="preview-time">
          {snap.time.toFixed(2)} / {snap.duration.toFixed(2)}
          {snap.loop && ` [${snap.loop.start.toFixed(2)}-${snap.loop.end.toFixed(2)}]`}
        </span>
      </div>
    </section>
  );
}
