// Single-frame preview compositor over the engine's export_timeline output.
// Layer order: background plate, items, foreground plate, caption groups.
import { animState, itemProgress, previewSource } from '../../engine-ts/anim';
import type { AnimTiming } from '../../engine-ts/anim';

export interface TimelineItem extends AnimTiming {
  id: string;
  sprite_png: string;
  cx: number;
  cy: number;
  opacity: number;
  rtl: boolean;
  w: number;
  h: number;
}

export interface CaptionGroup {
  start: number;
  end: number;
  words: [string, boolean][];
  text: string;
}

export interface CaptionStream {
  stream: number;
  ref: string;
  mode: string;
  groups: CaptionGroup[];
}

export interface Timeline {
  version: string;
  canvas: { w: number; h: number };
  duration: number;
  video_box: unknown;
  background: { type: string | null; value: unknown };
  background_png: string;
  foreground_png: string | null;
  items: TimelineItem[];
  caption_groups: CaptionStream[];
  cache_dir: string;
}

/** One textured quad in timeline canvas coordinates. */
export interface DrawParams {
  cx: number;
  cy: number;
  w: number;
  h: number;
  alpha: number;
  scale: number;
  /** Degrees, counterclockwise on screen. */
  rotation: number;
  /** Visible fraction of the width, or null for all of it. */
  reveal: number | null;
  revealFromRight: boolean;
}

/** What a backend (Canvas 2D now, WebGL later) has to provide. */
export interface RenderBackend<T> {
  clear(w: number, h: number): void;
  draw(texture: T, params: DrawParams): void;
}

export type TextureStatus = 'absent' | 'loading' | 'ready' | 'failed';

interface CacheEntry<T> {
  status: 'loading' | 'ready' | 'failed';
  texture?: T;
  promise: Promise<T | null>;
}

/**
 * Textures keyed by PNG path. Each path is loaded once; a failure stays cached until
 * delete(path) or clear(). Textures leaving the cache are passed to dispose.
 */
export class SpriteCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly loader: (path: string) => Promise<T>,
    private readonly dispose?: (texture: T) => void,
  ) {}

  /** Resolves to the texture, or null if it failed or was evicted while loading. Never rejects. */
  load(path: string): Promise<T | null> {
    const known = this.entries.get(path);
    if (known) return known.promise;
    const entry: CacheEntry<T> = { status: 'loading', promise: Promise.resolve(null) };
    this.entries.set(path, entry);
    entry.promise = Promise.resolve()
      .then(() => this.loader(path))
      .then(
        (texture) => {
          if (texture === null || texture === undefined) {
            entry.status = 'failed';
            return null;
          }
          if (this.entries.get(path) !== entry) {
            this.release(texture);
            return null;
          }
          entry.status = 'ready';
          entry.texture = texture;
          return texture;
        },
        () => {
          entry.status = 'failed';
          return null;
        },
      );
    return entry.promise;
  }

  /** Synchronous lookup used while drawing. */
  get(path: string): T | undefined {
    return this.entries.get(path)?.texture;
  }

  status(path: string): TextureStatus {
    return this.entries.get(path)?.status ?? 'absent';
  }

  delete(path: string): void {
    const entry = this.entries.get(path);
    if (!entry) return;
    this.entries.delete(path);
    if (entry.texture !== undefined) this.release(entry.texture);
  }

  clear(): void {
    for (const path of [...this.entries.keys()]) this.delete(path);
  }

  private release(texture: T): void {
    try {
      this.dispose?.(texture);
    } catch {
      // A failing disposer must not stop the remaining textures from being released.
    }
  }
}

/** Loads every plate and sprite of a timeline. Failures are recorded in the cache. */
export async function preloadTimeline<T>(cache: SpriteCache<T>, timeline: Timeline): Promise<void> {
  const paths = [timeline.background_png, ...timeline.items.map((i) => i.sprite_png)];
  if (timeline.foreground_png) paths.push(timeline.foreground_png);
  await Promise.all(paths.map((p) => cache.load(p)));
}

export interface LayerToggles {
  background?: boolean;
  items?: boolean;
  foreground?: boolean;
  captions?: boolean;
}

export interface ActiveCaption {
  stream: CaptionStream;
  group: CaptionGroup;
}

export interface RenderOptions<T> {
  sprites: Pick<SpriteCache<T>, 'get'>;
  /** Every layer is visible unless set to false. */
  layers?: LayerToggles;
  /**
   * Draws one active caption group. The export carries no caption style or position, and
   * mt.render.build_items already emits caption sprites as items, so without a painter the
   * caption layer draws nothing.
   */
  captionPainter?: (ctx: RenderBackend<T>, caption: ActiveCaption, timeline: Timeline) => void;
}

export interface FrameResult {
  /** Ids of the items drawn, in draw order. */
  drawnItems: string[];
  /** Texture paths that were needed but unavailable or could not be drawn. */
  missing: string[];
  /** Active items with a preset the TS port lacks. They are not drawn: use an engine still. */
  engineStillItems: string[];
}

const isActive = (x: { start: number; end: number }, t: number) => x.start <= t && t < x.end;

/** Draws the frame at timeline time t (seconds). Synchronous: textures must already be cached. */
export function renderFrame<T>(
  ctx: RenderBackend<T>,
  timeline: Timeline,
  t: number,
  opts: RenderOptions<T>,
): FrameResult {
  const { w: W, h: H } = timeline.canvas;
  const layers = opts.layers ?? {};
  const result: FrameResult = { drawnItems: [], missing: [], engineStillItems: [] };

  const draw = (path: string, params: DrawParams): boolean => {
    const texture = opts.sprites.get(path);
    if (texture !== undefined) {
      try {
        ctx.draw(texture, params);
        return true;
      } catch {
        // Reported below; the rest of the frame is still drawn.
      }
    }
    result.missing.push(path);
    return false;
  };
  const plate: DrawParams = {
    cx: W / 2,
    cy: H / 2,
    w: W,
    h: H,
    alpha: 1,
    scale: 1,
    rotation: 0,
    reveal: null,
    revealFromRight: false,
  };

  ctx.clear(W, H);
  if (layers.background !== false) draw(timeline.background_png, plate);

  if (layers.items !== false) {
    for (const item of timeline.items) {
      if (!isActive(item, t)) continue;
      if (previewSource(item.anim) === 'engine-still') {
        result.engineStillItems.push(item.id);
        continue;
      }
      const s = animState(item.anim, itemProgress(item, t), W, H);
      const alpha = Math.max(0, Math.min(1, s.alpha * item.opacity));
      if (alpha <= 0 || s.scale <= 0 || (s.reveal !== null && s.reveal <= 0)) continue;
      const drawn = draw(item.sprite_png, {
        cx: item.cx + s.dx,
        cy: item.cy + s.dy,
        w: item.w,
        h: item.h,
        alpha,
        scale: s.scale,
        rotation: s.rotation,
        reveal: s.reveal,
        revealFromRight: item.rtl,
      });
      if (drawn) result.drawnItems.push(item.id);
    }
  }

  if (layers.foreground !== false && timeline.foreground_png) draw(timeline.foreground_png, plate);

  if (layers.captions !== false && opts.captionPainter) {
    for (const stream of timeline.caption_groups) {
      for (const group of stream.groups) {
        if (isActive(group, t)) opts.captionPainter(ctx, { stream, group }, timeline);
      }
    }
  }
  return result;
}

/** The subset of CanvasRenderingContext2D the 2D backend uses. */
export interface Canvas2DLike<T> {
  globalAlpha: number;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  drawImage(image: T, x: number, y: number, w: number, h: number): void;
}

/** The canvas must be sized to timeline.canvas. */
export function createCanvas2DBackend<T>(c: Canvas2DLike<T>): RenderBackend<T> {
  return {
    clear: (w, h) => c.clearRect(0, 0, w, h),
    draw: (texture, p) => {
      c.save();
      try {
        c.globalAlpha = p.alpha;
        c.translate(p.cx, p.cy);
        c.rotate((-p.rotation * Math.PI) / 180);
        c.scale(p.scale, p.scale);
        if (p.reveal !== null) {
          const visible = p.w * Math.min(1, p.reveal);
          c.beginPath();
          c.rect(p.revealFromRight ? p.w / 2 - visible : -p.w / 2, -p.h / 2, visible, p.h);
          c.clip();
        }
        c.drawImage(texture, -p.w / 2, -p.h / 2, p.w, p.h);
      } finally {
        c.restore();
      }
    },
  };
}
