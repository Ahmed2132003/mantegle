// Multi-track timeline UI (P43B): lanes for the video/audio/overlay tracks, drag and trim handles, a playhead, markers, zoom and
// per-track mute/lock. Every edit goes through the P43A commands (trackEdit.ts builds them), so each gesture is one undo step.
// The component is deliberately thin: the rules live in trackEdit.ts and are tested there.
import { useCallback, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import * as TL from '../../engine-ts/timeline';
import type { Clip, Timeline } from '../../engine-ts/timeline';
import type { TimelineCommand } from '../store/timelineCommands';
import { LANE_HEIGHT, RULER_HEIGHT, TRIM_HANDLE_PX } from './trackEdit';
import type { DragMode, Marker, TrackFlagMap } from './trackEdit';
import {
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
import { formatTime, itemBox, rulerStep, rulerTicks, timeToPixel, visibleRange } from './timelineGeometry';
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
  /** Controlled selection (P44B): the app keeps it so the inspector can follow it. Omit for the internal one. */
  selection?: readonly string[];
  onSelection?(ids: readonly string[]): void;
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
  selection: controlledSelection,
  onSelection,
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
  const drag = useRef<{ clipId: string; mode: DragMode; x0: number; moved: boolean } | null>(null);
  const lanesHeight = timeline.tracks.length * LANE_HEIGHT;
  const range = visibleRange(v, width, duration);
  const step = rulerStep(v.pxPerSec);
  const ticks = rulerTicks(range, step);

  const seekFromEvent = (e: ReactPointerEvent<HTMLDivElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, (e.clientX - rect.left + v.scrollLeft) / v.pxPerSec);
  };

  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    onSeek?.(seekFromEvent(e));
  };

  // The drag lives on window while it runs (the same pattern as the P30 timeline): the pointer may leave the lane, and the
  // closure keeps the timeline/view it started with, so every emitted command is computed against a consistent state.
  const onLaneDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top + RULER_HEIGHT;
    const hit = hitTest(timeline, x, y, v);
    if (!hit || !hit.clip) {
      setSelection([]);
      onSeek?.(Math.max(0, (x + v.scrollLeft) / v.pxPerSec));
      return;
    }
    const clipId = hit.clip.id;
    const mode: DragMode = hit.zone ?? 'move';
    setSelection((sel) => (e.shiftKey ? toggleSelection({ ids: [...sel] }, clipId, true).ids : [clipId]));
    let last = x;
    const move = (ev: PointerEvent | MouseEvent): void => {
      const dx = ev.clientX - last;
      if (Math.abs(dx) < 2) return;
      const cmd = dragCommand(timeline, clipId, mode, dx, {
        view: v,
        playhead,
        markers,
        flags,
        snap: !(ev as MouseEvent).altKey,
      });
      if (cmd) {
        onCommand(cmd);
        last = ev.clientX;
      }
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move as EventListener);
      window.removeEventListener('pointerup', up);
      drag.current = null;
    };
    drag.current = { clipId, mode, x0: x, moved: false };
    window.addEventListener('pointermove', move as EventListener);
    window.addEventListener('pointerup', up);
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
      data-testid="timeline-v2"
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
          return (
            <div
              key={track.id}
              data-testid={`timeline-v2-lane-${track.id}`}
              data-kind={track.kind}
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: i * LANE_HEIGHT,
                height: LANE_HEIGHT,
                borderTop: '1px solid #2a2f3a',
                opacity: f.muted ? 0.45 : 1,
              }}
            >
              <div style={{ position: 'absolute', left: 4, top: 2, fontSize: 10 }}>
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
      {markers.map((m) => (
        <div
          key={m.id}
          data-testid={`timeline-v2-marker-${m.id}`}
          title={m.label ?? formatTime(m.at)}
          style={{ position: 'absolute', left: timeToPixel(m.at, v), top: 0, width: 1, height: height, background: '#f5c542' }}
        />
      ))}
      <div
        data-testid="timeline-v2-playhead"
        style={{ position: 'absolute', left: timeToPixel(playhead, v), top: 0, width: 2, height: height, background: '#ff5a5f' }}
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
}: {
  clip: Clip;
  view: TimeView;
  selected: boolean;
  locked: boolean;
}) {
  const box = itemBox({ start: clip.start, end: TL.clipEnd(clip) }, view.pxPerSec);
  return (
    <div
      data-testid={`timeline-v2-clip-${clip.id}`}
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
