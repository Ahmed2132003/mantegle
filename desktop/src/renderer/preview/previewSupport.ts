// Non-visual helpers of the preview panel: feature flag, paths, shortcuts, performance guard,
// and the accurate-frame (render_still) requester.
import type { MantegleApi, MediaEntry } from '../../shared/ipc';
import { fileUrl, mediaUrlFor } from '../../shared/mediaUrl';
import type { VideoBox } from './compositor';

export type PreviewRpc = MantegleApi['rpc'];

export const LIVE_PREVIEW_KEY = 'mantegle.livePreview';

/** The live preview is off unless the stored flag is '1'. */
export function isLivePreviewEnabled(): boolean {
  try {
    return window.localStorage.getItem(LIVE_PREVIEW_KEY) === '1';
  } catch {
    return false;
  }
}

export const toFileUrl = (path: string): string => fileUrl(path);

/**
 * The URL for a local media path on this page. A page served over http (the Vite dev server)
 * cannot load file:, so it gets a mantlegle-media: URL served by the main process.
 */
export function mediaUrl(path: string): string {
  const protocol = typeof window === 'undefined' ? 'file:' : window.location.protocol;
  return mediaUrlFor(path, protocol);
}

/** job.video may be a media id, an absolute path or a path relative to the project folder. */
export function resolveVideoSource(
  video: unknown,
  folder: string | null,
  media: readonly MediaEntry[] = [],
): string | null {
  if (typeof video !== 'string' || video === '') return null;
  const entry = media.find((m) => m.id === video);
  if (entry) return entry.path && folder ? `${folder}/${entry.path}` : entry.originalPath;
  if (/^([A-Za-z]:[\\/]|[\\/])/.test(video)) return video;
  return folder ? `${folder}/${video}` : video;
}

export const cacheParam = (dir: string | null): { cache_dir?: string } =>
  dir ? { cache_dir: dir } : {};

export function toVideoBox(value: unknown): VideoBox | null {
  const v = value as Partial<VideoBox> | null | undefined;
  if (!v || ![v.x, v.y, v.w, v.h].every((n) => typeof n === 'number')) return null;
  return v as VideoBox;
}

export type KeyAction =
  | 'toggle'
  | 'prevFrame'
  | 'nextFrame'
  | 'back'
  | 'forward'
  | 'home'
  | 'end'
  | 'loopIn'
  | 'loopOut'
  | 'loopClear'
  | 'accurate';

const KEY_ACTIONS: Record<string, KeyAction> = {
  Space: 'toggle',
  KeyK: 'toggle',
  ArrowLeft: 'prevFrame',
  ArrowRight: 'nextFrame',
  Home: 'home',
  End: 'end',
  KeyI: 'loopIn',
  KeyO: 'loopOut',
  KeyL: 'loopClear',
  KeyF: 'accurate',
};

/** Elements that own their keys. */
const KEY_OWNERS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), ' +
  '[role="separator"], [role="slider"], [role="dialog"], [role="menu"]';

/** Uses KeyboardEvent.code so the shortcuts also work with an Arabic keyboard layout. */
export function keyAction(e: KeyboardEvent): KeyAction | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return null;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(KEY_OWNERS)) return null;
  if (e.code === 'Space' && target?.closest('button, a')) return null;
  if (e.shiftKey && e.code === 'ArrowLeft') return 'back';
  if (e.shiftKey && e.code === 'ArrowRight') return 'forward';
  return KEY_ACTIONS[e.code] ?? null;
}

/** Canvas backing scale per detail level (0 = full). */
export const DETAIL_SCALES = [1, 0.75, 0.5] as const;

export interface PerfGuard {
  level(): number;
  /** Records one compositor frame time and returns the level for the next frame. */
  report(ms: number): number;
}

export function createPerfGuard(
  options: { budgetMs?: number; degradeAfter?: number; recoverAfter?: number } = {},
): PerfGuard {
  const { budgetMs = 12, degradeAfter = 3, recoverAfter = 60 } = options;
  let level = 0;
  let slow = 0;
  let fast = 0;
  return {
    level: () => level,
    report: (ms) => {
      if (ms > budgetMs) {
        fast = 0;
        if (++slow >= degradeAfter) {
          level = Math.min(level + 1, DETAIL_SCALES.length - 1);
          slow = 0;
        }
      } else {
        slow = 0;
        // Recovery needs real headroom, otherwise the level would oscillate.
        fast = ms <= budgetMs * 0.7 ? fast + 1 : 0;
        if (fast >= recoverAfter) {
          level = Math.max(0, level - 1);
          fast = 0;
        }
      }
      return level;
    },
  };
}

export type StillState =
  | { status: 'idle' }
  | { status: 'loading'; t: number }
  | { status: 'ready'; t: number; url: string }
  | { status: 'error'; t: number; message: string };

export interface StillRequester {
  state(): StillState;
  request(job: Record<string, unknown>, t: number, cacheDir: string): Promise<void>;
  /** Marks the current still unusable (for example the image failed to decode). */
  fail(message: string): void;
  /** Drops the still and any pending response. */
  clear(): void;
  /** Like clear, without notifying (unmount). */
  cancel(): void;
}

export function createStillRequester(deps: {
  rpc: () => PreviewRpc | undefined;
  onChange: (state: StillState) => void;
}): StillRequester {
  const session = Date.now().toString(36);
  let seq = 0;
  let current: StillState = { status: 'idle' };
  const set = (next: StillState): void => {
    current = next;
    deps.onChange(next);
  };
  return {
    state: () => current,
    request: async (job, t, cacheDir) => {
      const mine = ++seq;
      set({ status: 'loading', t });
      try {
        const rpc = deps.rpc();
        if (!rpc) throw new Error('the engine RPC is not available');
        const out_path = `${cacheDir}/mt_preview_still_${mine % 8}.png`;
        const out = await rpc.invoke('render_still', { job, t, out_path, cache_dir: cacheDir });
        if (mine !== seq) return;
        if (!out.ok) throw new Error(out.error.message);
        if (typeof out.result?.path !== 'string') throw new Error('render_still returned no path');
        const url = `${mediaUrl(out.result.path)}?v=${session}-${mine}`;
        set({ status: 'ready', t, url });
      } catch (e) {
        if (mine === seq) set({ status: 'error', t, message: (e as Error).message });
      }
    },
    fail: (message) => {
      if (current.status !== 'idle') set({ status: 'error', t: current.t, message });
    },
    clear: () => {
      seq++;
      if (current.status !== 'idle') set({ status: 'idle' });
    },
    cancel: () => {
      seq++;
      current = { status: 'idle' };
    },
  };
}
