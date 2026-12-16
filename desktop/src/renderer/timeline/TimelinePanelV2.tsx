// The app's timeline panel (P44B): the multi-track timeline (P43B) wired to the project store and the editor selection.
// Everything the component needs comes from the stores, so a click on a clip is what the inspector shows; the panel is also
// the place the playhead, the markers and the per-lane mute/lock live while the app is open.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { Timeline as TimelineModel } from '../../engine-ts/timeline';
import { projectStore, selectProject, selectionStore, useProjectStore } from '../store';
import { setTrackMuted } from '../store/timelineCommands';
import type { TimelineCommand } from '../store/timelineCommands';
import type { PlaybackClock } from '../preview/playbackClock';
import { playheadMapping } from './playheadMapping';
import { TimelineV2 } from './TimelineV2';
import { addMarker } from './trackEdit';
import type { Marker, TrackFlagMap } from './trackEdit';
import { dropMedia, hasTracks, newTimeline } from './timelineCreate';
import type { DropRejection } from './timelineCreate';
import type { MediaDragPayload } from '../media/dragPayload';

/** The message shown when a drop is refused, one per reason. */
const DROP_MESSAGES: Record<DropRejection, string> = {
  NO_TRACK: 'panel.timelineV2.dropNoTrack',
  NO_SOURCE: 'panel.timelineV2.dropNoSource',
  KIND: 'panel.timelineV2.dropKind',
  TOO_SHORT: 'panel.timelineV2.dropTooShort',
};

export const RULER_ALLOWANCE = 24;

/** The project's multi-track timeline, or null when the job has none yet. */
export function timelineOf(job: Record<string, unknown> | null): TimelineModel | null {
  const raw = job?.['timeline'];
  if (!raw || typeof raw !== 'object') return null;
  const tl = raw as TimelineModel;
  return Array.isArray(tl.tracks) ? tl : null;
}

export interface TimelinePanelV2Props {
  style?: CSSProperties;
  clock?: PlaybackClock;
  /** Overrides for tests; the app uses the stores. */
  width?: number;
}

export function TimelinePanelV2({ style, width: fixedWidth, clock }: TimelinePanelV2Props) {
  const { t } = useTranslation();
  const project = useProjectStore(selectProject);
  const timeline = timelineOf(project?.job ?? null);
  // A timeline without lanes ({tracks: []}) has nothing to edit or drop on, so it shows the create state instead.
  const lanes = hasTracks(timeline) ? timeline : null;
  const times = useMemo(() => playheadMapping(timeline), [timeline]);
  const [dropError, setDropError] = useState<DropRejection | null>(null);
  const requested = useRef<{ preview: number } | null>(null);
  const selected = useStore(selectionStore, (s) => s.selected);
  const playhead = useStore(selectionStore, (s) => s.playhead);
  const markers = useStore(selectionStore, (s) => s.markers);
  const editorFlags = useStore(selectionStore, (s) => s.flags);
  const flags: TrackFlagMap = Object.fromEntries((lanes?.tracks ?? []).map((track) => [track.id, {
    locked: editorFlags[track.id]?.locked ?? false, muted: track.muted === true,
  }]));
  const body = useRef<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState(fixedWidth ?? 800);

  useEffect(() => {
    if (fixedWidth !== undefined) return undefined;
    const el = body.current;
    if (!el) return undefined;
    const measure = (): void => setMeasured(Math.max(120, Math.round(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fixedWidth]);

  useEffect(() => {
    if (!clock) return;
    const follow = (time: number) => {
      // Preserve a precise ruler click inside a transition's outgoing tail. A later preview seek or playback
      // chooses the incoming clip in the overlap. Do not feed these notifications back into seek().
      if (requested.current) {
        if (Math.abs(time - requested.current.preview) <= 1e-3) return;
        requested.current = null;
      }
      selectionStore.getState().setPlayhead(times.toRuler(time));
    };
    follow(clock.time());
    return clock.store.subscribe((next, previous) => {
      if (next.time !== previous.time) follow(next.time);
    });
  }, [clock, times]);

  const seek = (placed: number) => {
    selectionStore.getState().setPlayhead(placed);
    if (!clock) return;
    const preview = times.toPreview(placed);
    requested.current = { preview };
    clock.seek(preview);
  };

  const onCommand = (cmd: TimelineCommand): void => {
    projectStore.getState().edit(cmd.recipe, { label: cmd.label, mergeKey: cmd.mergeKey });
  };

  // P44S: a media item dropped on a lane becomes a clip (one undo step), and the new clip is what the inspector shows.
  const onMediaDrop = (trackId: string, media: MediaDragPayload, at: number): void => {
    if (!lanes) return;
    const result = dropMedia(lanes, trackId, media, at);
    if (!result.ok) {
      setDropError(result.reason);
      return;
    }
    setDropError(null);
    onCommand(result.command);
    selectionStore.getState().select([result.plan.clip.id]);
  };

  return (
    <section
      className="panel panel--timeline"
      data-testid="timeline-panel"
      aria-label={t('panel.timeline')}
      style={style}
    >
      <div className="panel__title">{t('panel.timeline')}</div>
      <div ref={body} className="panel__body" style={{ padding: 0, overflow: 'hidden' }}>
        {lanes ? (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 6px', fontSize: 11 }}>
              <span data-testid="timeline-panel-playhead">{playhead.toFixed(2)}s</span>
              <button
                type="button"
                data-testid="timeline-panel-add-marker"
                onClick={() => {
                  const next: Marker[] = addMarker([...markers], playhead);
                  selectionStore.getState().setMarkers(next);
                }}
              >
                {t('panel.timelineV2.addMarker')}
              </button>
              <span style={{ opacity: 0.7 }}>{t('panel.timelineV2.tracks', { n: lanes.tracks.length })}</span>
              <span style={{ opacity: 0.7 }}>{t('panel.timelineV2.dropHint')}</span>
            </div>
            {dropError && (
              <div data-testid="timeline-panel-drop-error" role="status" dir="auto" style={{ padding: '2px 6px', fontSize: 11 }}>
                {t(DROP_MESSAGES[dropError])}
              </div>
            )}
            <TimelineV2
              timeline={lanes}
              width={measured}
              height={Math.max(RULER_ALLOWANCE, ((style?.height as number | undefined) ?? 200) - 40)}
              playhead={playhead}
              markers={markers}
              flags={flags}
              selection={selected}
              onSelection={(ids) => selectionStore.getState().select(ids)}
              onSeek={seek}
              onMediaDrop={onMediaDrop}
              onFlags={(next) => {
                for (const track of lanes.tracks) {
                  if (next[track.id]?.muted !== flags[track.id].muted) {
                    onCommand(setTrackMuted(track.id, next[track.id]?.muted === true));
                  }
                }
                selectionStore.getState().setFlags(next);
              }}
              onCommand={onCommand}
              onUndo={() => projectStore.getState().undo()}
              onRedo={() => projectStore.getState().redo()}
            />
          </>
        ) : project === null ? (
          // Nothing to edit yet: the button creates the project the timeline would live in, not a silent no-op.
          <div data-testid="timeline-panel-no-project" style={{ padding: '6px 8px' }}>
            <div>{t('panel.timelineV2.noProject')}</div>
            <button
              type="button"
              data-testid="timeline-panel-new-project"
              onClick={() => {
                void projectStore.getState().newProject();
              }}
            >
              {t('panel.timelineV2.newProject')}
            </button>
            <div style={{ opacity: 0.7, marginTop: 4 }}>{t('panel.timelineV2.noProjectHint')}</div>
          </div>
        ) : (
          <div data-testid="timeline-panel-empty" style={{ padding: '6px 8px' }}>
            <div>{t('panel.timelineV2.empty')}</div>
            <button
              type="button"
              data-testid="timeline-panel-new"
              onClick={() => onCommand(newTimeline())}
            >
              {t('panel.timelineV2.newTimeline')}
            </button>
            <div style={{ opacity: 0.7, marginTop: 4 }}>{t('panel.timelineV2.newTimelineHint')}</div>
          </div>
        )}
      </div>
    </section>
  );
}
