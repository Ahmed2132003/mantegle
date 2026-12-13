// Multi-track timeline UI (P43B): lanes for the video/audio/overlay tracks, drag and trim handles, a playhead, markers, zoom and
// per-track mute/lock. Every edit goes through the P43A commands (trackEdit.ts builds them), so each gesture is one undo step.
// The component is deliberately thin: the rules live in trackEdit.ts and are tested there.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import * as TL from '../../engine-ts/timeline';
import type { Clip, Timeline } from '../../engine-ts/timeline';
import type { TimelineCommand } from '../store/timelineCommands';
import { LANE_HEIGHT, RULER_HEIGHT, TRIM_HANDLE_PX } from './trackEdit';
import type { DragMode, Marker, TrackFlagMap } from './trackEdit';
import {
  applyCommand,
  dragCommand,
  hitTest,
  laneAt,
  rippleDeleteCommands,
  splitAtPlayheadCommands,
  toggleFlag,
  toggleSelection,
  zoomBy,
  zoomToFit,
} from './trackEdit';
import { isMediaDrag, readMediaDragPayload } from '../media/dragPayload';
import type { MediaDragPayload } from '../media/dragPayload';
import { formatTime, itemBox, pixelToTime, rulerStep, rulerTicks, timeToPixel, visibleRange } from './timelineGeometry';
import type { TimeView } from './timelineGeometry';

export const TIMELINE_V2_KEY = 'mantegle.timeline.v2';

export interface TimelineV2Props {
  timeline: Timeline;
  width: number;
  height?: number;
  playhead: number;
  markers?: readonly Marker[];
  flags?: TrackFlagMap;
  view?: TimeView;
  onSeek?(t: number): void;
  onView?(v: TimeView): void;
  onFlags?(f: TrackFlagMap): void;
  /** Runs one command (the app passes projectStore.edit; a test passes a spy). */
  onCommand(cmd: TimelineCommand): void;
  onUndo?(): void;
  onRedo?(): void;
  /** Controlled selection (P44B): the app keeps it so the inspector can follow it. Omit for the internal one. */
  selection?: readonly string[];
  onSelection?(ids: readonly string[]): void;
  /** P44S: a media item from the bin was dropped on a lane, at `at` timeline seconds. */
  onMediaDrop?(trackId: string, media: MediaDragPayload, at: number): void;
}

export function TimelineV2({
  timeline,
  width,
  height = 360,
  playhead,
  markers = [],
  flags = {},
  view,
  onSeek,
  onView,
  onFlags,
  onCommand,
  onUndo,
  onRedo,
  selection: controlledSelection,
  onSelection,
  onMediaDrop,
}: TimelineV2Props) {
  const { t } = useTranslation();
  const duration = useMemo(() => Math.max(TL.duration(timeline), 0.1), [timeline]);
  const [ownView, setOwnView] = useState<TimeView>(() => zoomToFit(duration, width));
  const v = view ?? ownView;
  const setView = useCallback(
    (next: TimeView) => {
      if (onView) onView(next);
      else setOwnView(next);
    },
    [onView],
  );
  const [ownSelection, setOwnSelection] = useState<readonly string[]>([]);
  const selection = controlledSelection ?? ownSelection;
  const setSelection = useCallback(
    (update: readonly string[] | ((cur: readonly string[]) => readonly string[])) => {
      const next = typeof update === 'function' ? update(selection) : update;
      if (controlledSelection === undefined) setOwnSelection(next);
      onSelection?.(next);
    },
    [controlledSelection, onSelection, selection],
  );
  const drag = useRef<(() => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({ timeline, flags });
  latest.current = { timeline, flags };
  const [drop, setDrop] = useState<{ trackId: string; clip: Clip } | null>(null);
  const [rejected, setRejected] = useState(false);
  // P44S: the lane a media item from the bin is hovering over. The payload itself is unreadable during dragover (browsers
  // protect drag data until the drop), so the lane only highlights here and the drop decides.
  const [mediaLane, setMediaLane] = useState<string | null>(null);
  useEffect(() => () => drag.current?.(), []);
  const lanesHeight = timeline.tracks.length * LANE_HEIGHT;
  const range = visibleRange(v, width, duration);
  const step = rulerStep(v.pxPerSec);
  const ticks = rulerTicks(range, step);

  const seekFromEvent = (e: ReactPointerEvent<HTMLDivElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, (e.clientX - rect.left + v.scrollLeft) / v.pxPerSec);
  };

  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    root.current?.focus({ preventScroll: true });
    onSeek?.(seekFromEvent(e));
  };

  // Show a validated drop during drag, then write a single undoable command on release.
  const onLaneDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    root.current?.focus({ preventScroll: true });
    setRejected(false);
    const source = e.currentTarget;
    const rect = source.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top + RULER_HEIGHT;
    const hit = hitTest(timeline, x, y, v);
    if (!hit?.clip) {
      setSelection([]);
      onSeek?.(Math.max(0, (x + v.scrollLeft) / v.pxPerSec));
      return;
    }
    const clipId = hit.clip.id;
    const mode: DragMode = hit.zone ?? 'move';
    setSelection((sel) => (e.shiftKey ? toggleSelection({ ids: [...sel] }, clipId, true).ids : [clipId]));
    const x0 = e.clientX;
    const y0 = e.clientY;
    const pointer = e.pointerId;
    const candidate = (ev: PointerEvent): TimelineCommand | null => {
      if (timeline !== latest.current.timeline) return null;
      if (Math.abs(ev.clientX - x0) < 2 && Math.abs(ev.clientY - y0) < 2) return null;
      const dest = laneAt(timeline, ev.clientY - source.getBoundingClientRect().top + RULER_HEIGHT);
      if (mode === 'move' && !dest) return null;
      if (mode === 'move' && dest && dest.id !== hit.track.id &&
          (dest.kind !== hit.track.kind || latest.current.flags[dest.id]?.locked)) {
        throw new Error('invalid destination');
      }
      return dragCommand(timeline, clipId, mode, ev.clientX - x0, {
        view: v, playhead, markers, flags: latest.current.flags, snap: !ev.altKey,
        destinationTrackId: mode === 'move' ? dest?.id : undefined,
      });
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      try {
        const cmd = candidate(ev);
        if (!cmd) { setDrop(null); return; }
        const edited = TL.findClip(applyCommand(timeline, cmd), clipId);
        setDrop({ trackId: edited.track.id, clip: edited.clip });
      } catch { setDrop(null); }
    };
    const clean = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      drag.current = null;
    };
    const cancel = () => { clean(); setDrop(null); };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      cancel();
      try {
        const cmd = candidate(ev);
        if (cmd) { applyCommand(timeline, cmd); onCommand(cmd); }
      } catch { setRejected(true); }
    };
    drag.current = clean;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
  };

  const onSplit = () => {
    for (const cmd of splitAtPlayheadCommands(timeline, selection, playhead, flags)) onCommand(cmd);
  };

  const onRippleDelete = () => {
    for (const cmd of rippleDeleteCommands(timeline, selection, flags)) onCommand(cmd);
    setSelection([]);
  };

  const laneStyle: CSSProperties = { position: 'relative', height: lanesHeight };

  return (
    <div
      ref={root}
      tabIndex={0}
      role="region"
      aria-label={t('panel.timeline')}
      data-testid="timeline-v2"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
        const mod = e.ctrlKey || e.metaKey;
        if (e.code === 'Escape' && drag.current) { drag.current(); setDrop(null); return; }
        if (!e.altKey && mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
          const action = e.shiftKey || e.code === 'KeyY' ? onRedo : onUndo;
          if (action) { e.preventDefault(); action(); }
        } else if (!mod && !e.altKey && !e.repeat && selection.length > 0) {
          if (e.code === 'KeyS') { e.preventDefault(); onSplit(); }
          if (e.code === 'Delete') { e.preventDefault(); onRippleDelete(); }
        }
      }}
      style={{ width, height, position: 'relative', overflow: 'hidden', userSelect: 'none' }}
      onWheel={(e) => {
        if (!e.ctrlKey) return;
        setView(zoomBy(v, e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX));
      }}
    >
      <div
        data-testid="timeline-v2-ruler"
        onPointerDown={onRulerDown}
        style={{ position: 'absolute', left: 0, top: 0, right: 0, height: RULER_HEIGHT, cursor: 'pointer' }}
      >
        {ticks.map((tick) => (
          <div
            key={tick}
            data-testid={`timeline-v2-tick-${tick}`}
            style={{ position: 'absolute', left: timeToPixel(tick, v), top: 4, fontSize: 10 }}
          >
            {formatTime(tick)}
          </div>
        ))}
      </div>
      <div
        data-testid="timeline-v2-lanes"
        style={{ ...laneStyle, top: RULER_HEIGHT }}
        onPointerDown={onLaneDown}
      >
        {timeline.tracks.map((track, i) => {
          const f = flags[track.id] ?? { muted: false, locked: false };
          const over = mediaLane === track.id;
          return (
            <div
              key={track.id}
              data-testid={`timeline-v2-lane-${track.id}`}
              data-kind={track.kind}
              data-media-over={over ? 'true' : undefined}
              onDragOver={(e) => {
                if (!isMediaDrag(e.dataTransfer.types)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                if (!over) setMediaLane(track.id);
              }}
              onDragLeave={() => setMediaLane((cur) => (cur === track.id ? null : cur))}
              onDrop={(e) => {
                setMediaLane(null);
                if (!isMediaDrag(e.dataTransfer.types)) return;
                e.preventDefault();
                e.stopPropagation();
                const media = readMediaDragPayload(e.dataTransfer);
                if (!media || !onMediaDrop) return;
                const box = e.currentTarget.getBoundingClientRect();
                onMediaDrop(track.id, media, Math.max(0, pixelToTime(e.clientX - box.left, v)));
              }}
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: i * LANE_HEIGHT,
                height: LANE_HEIGHT,
                borderTop: '1px solid #2a2f3a',
                opacity: f.muted ? 0.45 : 1,
                outline: over ? '2px dashed #6f9bff' : 'none',
                outlineOffset: over ? -2 : 0,
              }}
            >
              <div style={{ position: 'absolute', left: 4, top: 2, fontSize: 10, zIndex: 1 }}>
                {track.id} · {track.kind}
                <button
                  type="button"
                  data-testid={`timeline-v2-mute-${track.id}`}
                  aria-pressed={f.muted}
                  title={t('panel.timelineV2.mute')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onFlags?.(toggleFlag(flags, track.id, 'muted'))}
                >
                  {f.muted ? '🔇' : '🔊'}
                </button>
                <button
                  type="button"
                  data-testid={`timeline-v2-lock-${track.id}`}
                  aria-pressed={f.locked}
                  title={t('panel.timelineV2.lock')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onFlags?.(toggleFlag(flags, track.id, 'locked'))}
                >
                  {f.locked ? '🔒' : '🔓'}
                </button>
              </div>
              {drop?.trackId === track.id ? (
                <div style={{ opacity: 0.6, pointerEvents: 'none' }}>
                  <ClipBox clip={drop.clip} view={v} selected locked={false} ghost />
                </div>
              ) : null}
              {track.clips.map((clip) => (
                <ClipBox
                  key={clip.id}
                  clip={clip}
                  view={v}
                  selected={selection.includes(clip.id)}
                  locked={f.locked}
                />
              ))}
            </div>
          );
        })}
      </div>
      {rejected ? <div role="status" style={{ position: 'absolute', left: 8, bottom: 8 }}>
        {t('panel.timelineV2.invalidDrop')}
      </div> : null}
      {markers.map((m) => (
        <div
          key={m.id}
          data-testid={`timeline-v2-marker-${m.id}`}
          title={m.label ?? formatTime(m.at)}
          style={{ position: 'absolute', left: timeToPixel(m.at, v), top: 0, width: 1, height: height, pointerEvents: 'none', background: '#f5c542' }}
        />
      ))}
      <div
        data-testid="timeline-v2-playhead"
        style={{ position: 'absolute', left: timeToPixel(playhead, v), top: 0, width: 2, height: height, pointerEvents: 'none', background: '#ff5a5f' }}
      />
      <div style={{ position: 'absolute', right: 8, bottom: 8, display: 'flex', gap: 4 }}>
        <button type="button" data-testid="timeline-v2-zoom-in" onClick={() => setView(zoomBy(v, 1.25, width / 2))}>
          +
        </button>
        <button type="button" data-testid="timeline-v2-zoom-out" onClick={() => setView(zoomBy(v, 1 / 1.25, width / 2))}>
          −
        </button>
        <button type="button" data-testid="timeline-v2-fit" onClick={() => setView(zoomToFit(duration, width))}>
          {t('panel.timelineV2.fit')}
        </button>
        <button type="button" data-testid="timeline-v2-split" onClick={onSplit}>
          {t('panel.timelineV2.split')}
        </button>
        <button type="button" data-testid="timeline-v2-ripple-delete" onClick={onRippleDelete}>
          {t('panel.timelineV2.rippleDelete')}
        </button>
      </div>
    </div>
  );
}

function ClipBox({
  clip,
  view,
  selected,
  locked,
  ghost = false,
}: {
  clip: Clip;
  view: TimeView;
  selected: boolean;
  locked: boolean;
  ghost?: boolean;
}) {
  const box = itemBox({ start: clip.start, end: TL.clipEnd(clip) }, view.pxPerSec);
  return (
    <div
      data-testid={`timeline-v2-${ghost ? 'ghost' : 'clip'}-${clip.id}`}
      data-selected={selected}
      data-locked={locked}
      style={{
        position: 'absolute',
        left: box.left,
        width: box.width,
        top: 18,
        height: LANE_HEIGHT - 24,
        background: selected ? '#3d6fd8' : '#2b3a55',
        border: '1px solid #4b5c7d',
        borderRadius: 3,
        fontSize: 10,
        overflow: 'hidden',
      }}
    >
      <span style={{ marginLeft: TRIM_HANDLE_PX }}>{clip.id}</span>
    </div>
  );
}

/** The lane a y coordinate belongs to (exported for the app's context menus and tests). */
export const laneUnder = laneAt;
