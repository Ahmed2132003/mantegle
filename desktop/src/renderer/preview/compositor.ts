// Single-frame preview compositor over the engine's export_timeline output.
// Layer order (as mt.render.render_still): background plate, video frame, foreground plate, items.
// Optional painter-drawn captions come last.
import { animState, itemProgress, previewSource } from '../../engine-ts/anim';
import type { AnimTiming } from '../../engine-ts/anim';
import { stateWithTracks } from '../inspector/keyframes';
import type { KeyTracks } from '../inspector/keyframes';

export interface TimelineItem extends AnimTiming {
  id: string;
  sprite_png: string;
  cx: number;
  cy: number;
  opacity: number;
  rtl: boolean;
  keyframes?: KeyTracks;
  keyframe_start?: number;
  tile_progress?: boolean;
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
  video_overlays?: (TimelineItem & { under_fg: boolean; fade: number })[];
  caption_groups: CaptionStream[];
  cache_dir: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One textured quad in timeline canvas coordinates. */
export interface DrawParams {
  /** Source rectangle in texture pixels, or null for the whole texture. */
  src: Rect | null;
  /** Destination before rotation. */
  dest: Rect;
  alpha: number;
  /** Degrees, counterclockwise on screen, about the centre of dest. */
  rotation: number;
}

/** What a backend (Canvas 2D now, WebGL later) has to provide. */
export interface RenderBackend<T> {
  clear(w: number, h: number): void;
  fill(rect: Rect, color: string): void;
  draw(texture: T, params: DrawParams): void;
}

export interface VideoBox extends Rect {
  mode?: string;
}

export interface VideoLayer<T> {
  box: VideoBox;
  /** First video frame. Without it (or without size) the grey placeholder is drawn. */
  texture?: T;
  /** Pixel size of texture. */
  size?: { w: number; h: number };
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
  const paths = [timeline.background_png, ...timeline.items.map((i) => i.sprite_png), ...(timeline.video_overlays ?? []).map((i) => i.sprite_png)];
  if (timeline.foreground_png) paths.push(timeline.foreground_png);
  await Promise.all(paths.map((p) => cache.load(p)));
}

export interface LayerToggles {
  background?: boolean;
  video?: boolean;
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
  /** The video layer is drawn only when this is given. */
  video?: VideoLayer<T>;
  /**
   * Optional custom caption drawing. The engine's captions are already baked into items, so the
   * captions toggle affects only what this painter draws, never those item sprites.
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

/** The grey frame render_still uses when there is no readable video. */
const PLACEHOLDER_COLOR = 'rgb(128, 128, 128)';

/** Python's round(): halves go to the even neighbour. */
function pyRound(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Placement of a fw x fh frame in the video box, as in mt.render.render_still. */
function placeVideo(box: VideoBox, fw: number, fh: number): { src: Rect; dest: Rect } {
  const { x, y, w: bw, h: bh } = box;
  if (box.mode === 'fill') {
    const s = Math.max(bw / fw, bh / fh);
    const rw = Math.max(bw, pyRound(fw * s));
    const rh = Math.max(bh, pyRound(fh * s));
    const left = Math.floor((rw - bw) / 2);
    const top = Math.floor((rh - bh) / 2);
    return {
      src: { x: (left * fw) / rw, y: (top * fh) / rh, w: (bw * fw) / rw, h: (bh * fh) / rh },
      dest: { x, y, w: bw, h: bh },
    };
  }
  const s = Math.min(bw / fw, bh / fh);
  const w = Math.max(2, Math.trunc(fw * s));
  const h = Math.max(2, Math.trunc(fh * s));
  return {
    src: { x: 0, y: 0, w: fw, h: fh },
    dest: { x: x + Math.floor((bw - w) / 2), y: y + Math.floor((bh - h) / 2), w, h },
  };
}

/** Size of PIL's Image.rotate(degrees, expand=True) result for a w x h image. */
function rotatedSize(w: number, h: number, degrees: number): { w: number; h: number } {
  const angle = ((degrees % 360) + 360) % 360;
  if (angle === 0 || angle === 180) return { w, h };
  if (angle === 90 || angle === 270) return { w: h, h: w };
  const rad = -((angle * Math.PI) / 180);
  const round15 = (v: number) => Math.round(v * 1e15) / 1e15;
  const a = round15(Math.cos(rad));
  const b = round15(Math.sin(rad));
  const d = round15(-Math.sin(rad));
  const c = a * (-w / 2) + b * (-h / 2) + w / 2;
  const f = d * (-w / 2) + a * (-h / 2) + h / 2;
  const corners: [number, number][] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  const xs = corners.map(([x, y]) => a * x + b * y + c);
  const ys = corners.map(([x, y]) => d * x + a * y + f);
  return {
    w: Math.ceil(Math.max(...xs)) - Math.floor(Math.min(...xs)),
    h: Math.ceil(Math.max(...ys)) - Math.floor(Math.min(...ys)),
  };
}

/** Geometry of mt.draw.draw_item for one item at time t; null when nothing is drawn. */
function placeItem(item: TimelineItem, t: number, W: number, H: number, fade = 0): DrawParams | null {
  const progress = itemProgress(item, t);
  const out = Math.min(item.anim_dur, (item.end - item.start) / 2);
  const p = item.tile_progress && out > 1e-6 && (item.end - t) / out < 1 && t - item.start >= item.end - t
    ? -Math.max(0, (item.end - t) / out) : progress;
  const base = animState(item.anim, p, W, H);
  const s = item.keyframes ? { ...base, ...stateWithTracks(base, item.keyframes, t - (item.keyframe_start ?? item.start)) } : base;
  const layerFade = fade > 0
    ? Math.min(1, Math.max(0, (t - item.start) / fade)) * (1 - Math.min(1, Math.max(0, (t - Math.max(item.start, item.end - fade)) / fade))) : 1;
  const alpha = s.alpha * item.opacity * layerFade;
  if (alpha < 0.004) return null;

  const src: Rect = { x: 0, y: 0, w: item.w, h: item.h };
  let ox = 0;
  if (s.reveal !== null && s.reveal < 1) {
    const cw = Math.max(1, Math.trunc(item.w * s.reveal));
    if (item.rtl) {
      src.x = item.w - cw;
      ox = item.w - cw;
    }
    src.w = cw;
  }

  let w = src.w;
  let h = src.h;
  let baseW = item.w;
  let baseH = item.h;
  if (Math.abs(s.scale - 1) > 1e-3) {
    w = Math.max(1, Math.trunc(w * s.scale));
    h = Math.max(1, Math.trunc(h * s.scale));
    ox = Math.trunc(ox * s.scale);
    baseW *= s.scale;
    baseH *= s.scale;
  }

  const cx = item.cx + s.dx;
  const cy = item.cy + s.dy;
  let dest: Rect;
  let rotation = 0;
  if (Math.abs(s.rotation) > 0.05) {
    rotation = s.rotation;
    const r = rotatedSize(w, h, rotation);
    // The expanded image is pasted at an integer corner; the sprite sits at its centre.
    const midX = Math.trunc(cx - r.w / 2) + r.w / 2;
    const midY = Math.trunc(cy - r.h / 2) + r.h / 2;
    dest = { x: midX - w / 2, y: midY - h / 2, w, h };
  } else {
    dest = { x: Math.trunc(cx - baseW / 2 + ox), y: Math.trunc(cy - baseH / 2), w, h };
  }
  // draw_item leaves the alpha channel untouched from 0.996 upwards.
  return { src, dest, alpha: alpha < 0.996 ? alpha : 1, rotation };
}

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

  /** Reports a failure under label; the rest of the frame is still drawn. */
  const attempt = (label: string, action: () => void): boolean => {
    try {
      action();
      return true;
    } catch {
      result.missing.push(label);
      return false;
    }
  };
  const draw = (path: string, params: DrawParams): boolean => {
    const texture = opts.sprites.get(path);
    if (texture === undefined) {
      result.missing.push(path);
      return false;
    }
    return attempt(path, () => ctx.draw(texture, params));
  };
  const plate = (): DrawParams => ({
    src: null,
    dest: { x: 0, y: 0, w: W, h: H },
    alpha: 1,
    rotation: 0,
  });

  ctx.clear(W, H);
  if (layers.background !== false) draw(timeline.background_png, plate());

  const video = opts.video;
  if (layers.video !== false && video) {
    const { box, texture, size } = video;
    if (texture !== undefined && size && size.w > 0 && size.h > 0) {
      const placed = placeVideo(box, size.w, size.h);
      attempt('video', () => ctx.draw(texture, { ...placed, alpha: 1, rotation: 0 }));
    } else {
      const { dest } = placeVideo(box, Math.max(2, box.w), Math.max(2, box.h));
      attempt('video', () => ctx.fill(dest, PLACEHOLDER_COLOR));
    }
  }

  const videoOverlays = (under: boolean) => {
    if (layers.items === false) return;
    for (const overlay of timeline.video_overlays ?? []) {
      if (overlay.under_fg !== under || !isActive(overlay, t)) continue;
      const params = placeItem(overlay, t, W, H, overlay.fade);
      if (params && draw(overlay.sprite_png, params)) result.drawnItems.push(overlay.id);
    }
  };
  videoOverlays(true);
  if (layers.foreground !== false && timeline.foreground_png) {
    draw(timeline.foreground_png, plate());
  }

  videoOverlays(false);

  if (layers.items !== false) {
    for (const item of timeline.items) {
      if (!isActive(item, t)) continue;
      if (previewSource(item.anim) === 'engine-still') {
        result.engineStillItems.push(item.id);
        continue;
      }
      const params = placeItem(item, t, W, H);
      if (params && draw(item.sprite_png, params)) result.drawnItems.push(item.id);
    }
  }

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
  fillStyle: unknown;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  drawImage(image: T, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: T,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

/** The canvas must be sized to timeline.canvas. */
export function createCanvas2DBackend<T>(c: Canvas2DLike<T>): RenderBackend<T> {
  const isolated = (action: () => void) => {
    c.save();
    try {
      action();
    } finally {
      c.restore();
    }
  };
  return {
    clear: (w, h) => c.clearRect(0, 0, w, h),
    fill: (r, color) =>
      isolated(() => {
        c.fillStyle = color;
        c.fillRect(r.x, r.y, r.w, r.h);
      }),
    draw: (texture, p) =>
      isolated(() => {
        c.globalAlpha = Math.max(0, Math.min(1, p.alpha));
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        let { x, y } = p.dest;
        const { w, h } = p.dest;
        if (p.rotation !== 0) {
          c.translate(x + w / 2, y + h / 2);
          c.rotate((-p.rotation * Math.PI) / 180);
          x = -w / 2;
          y = -h / 2;
        }
        if (p.src) c.drawImage(texture, p.src.x, p.src.y, p.src.w, p.src.h, x, y, w, h);
        else c.drawImage(texture, x, y, w, h);
      }),
  };
}
