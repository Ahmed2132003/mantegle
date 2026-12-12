import { resolveProjectBroll } from '../../shared/projectBroll';
import { resolveProjectLuts } from '../../shared/projectLuts';
// Module timeline: ruler, zoom/scroll, playhead, cfg-derived lanes and undoable drag/resize.
// The playhead follows clock.onFrame through a ref, so playback never re-renders React.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Waveform } from '../media/Waveform';
import type { PreviewProject } from '../preview/PreviewPanel';
import { createPlaybackClock } from '../preview/playbackClock';
import type { PlaybackClock } from '../preview/playbackClock';
import { cacheParam, resolveVideoSource, toFileUrl } from '../preview/previewSupport';
import type { PreviewRpc } from '../preview/previewSupport';
import { mediaStore, projectStore, selectProject, useProjectStore } from '../store';
import { commitTiming } from './timelineCommands';
import type { CommitDeps } from './timelineCommands';
import {
  DEFAULT_PPS,
  formatTime,
  itemBox,
  pixelToTime,
  rulerStep,
  rulerTicks,
  timeToPixel,
  visibleRange,
  zoomAt,
} from './timelineGeometry';
import type { Span, TimeView } from './timelineGeometry';
import { baseMedia, cueTimes, resolveTimelineItems, triggerSpan } from './timelineItems';
import type { ExportView, TimelineEntryItem } from './timelineItems';
import { DEFAULT_LANE_PROVIDERS, deriveLanes, hasTrigger, withoutEntry } from './timelineLanes';
import type { LaneProvider } from './timelineLanes';
import { SNAP_PX, dragSpan, snapTargets } from './timelineSnapping';
import { CutMarkers } from './CutMarkers';
import { readSegments } from '../transcript/edlEdit';
import type { DragMode } from './timelineSnapping';

/** Every prop is optional; they replace the app's stores and browser facilities in tests. */
export interface TimelineProps {
  project?: PreviewProject;
  rpc?: () => PreviewRpc | undefined;
  /** Share the preview's clock so both show the same position. */
  clock?: PlaybackClock;
  /** Read once on mount. */
  providers?: readonly LaneProvider[];
  edit?: CommitDeps['edit'];
  confirm?: (message: string) => boolean;
  style?: CSSProperties;
}

interface Loaded {
  job: Record<string, unknown>;
  view: ExportView;
  triggers: Map<string, Span>;
}

const ROW = 26;
const BASE_ROW = 48;
const LABEL_W = 88;
const DRAG_PX = 3;

const row: CSSProperties = {
  position: 'relative',
  height: ROW,
  borderBottom: '1px solid var(--color-border)',
};

export function Timeline(props: TimelineProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const job = props.project ? props.project.job : (stored?.job ?? null);
  const folder = props.project ? props.project.folder : storedFolder;
  const media = props.project ? props.project.media : stored?.media;
  const videoSource = job ? resolveVideoSource(job['video'], folder, media ?? []) : null;
  const cacheDir = folder ? `${folder}/cache` : null;
  const mediaItems = useStore(mediaStore, (s) => s.items);

  const deps = useRef(props);
  deps.current = props;
  const [clock] = useState(() => props.clock ?? createPlaybackClock());
  const [providers] = useState(() => props.providers ?? DEFAULT_LANE_PROVIDERS);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<TimeView>({ pxPerSec: DEFAULT_PPS, scrollLeft: 0 });
  const [drag, setDrag] = useState<(Span & { key: string }) | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);

  // export_timeline gives duration and cues; each trigger entry is resolved by exporting without it.
  useEffect(() => {
    let alive = true;
    setError(null);
    if (!job) {
      setData(null);
      return;
    }
    const engineJob = resolveProjectBroll(resolveProjectLuts(videoSource ? { ...job, video: videoSource } : job, folder), folder);
    const run = async (target: Record<string, unknown>): Promise<ExportView> => {
      const rpc = deps.current.rpc ? deps.current.rpc() : window.mantegle?.rpc;
      if (!rpc) throw new Error('the engine RPC is not available');
      const out = await rpc.invoke('export_timeline', { job: target, ...cacheParam(cacheDir) });
      if (!out.ok) throw new Error(out.error.message);
      const result = out.result as unknown as ExportView;
      if (!Array.isArray(result?.items)) throw new Error('export_timeline returned no timeline');
      return result;
    };
    const load = async (): Promise<void> => {
      const base = await run(engineJob);
      if (!alive) return;
      const triggers = new Map<string, Span>();
      setData({ job, view: base, triggers: new Map() });
      for (const entry of deriveLanes(job, providers).flatMap((l) => l.entries)) {
        if (!hasTrigger(entry.data)) continue;
        const without = await run(withoutEntry(engineJob, entry.ref));
        if (!alive) return;
        const span = triggerSpan(base.items, without.items);
        if (span) triggers.set(entry.key, span);
        setData({ job, view: base, triggers: new Map(triggers) });
      }
    };
    load().catch((e: Error) => {
      if (alive) setError(e.message);
    });
    return () => {
      alive = false;
    };
  }, [job, videoSource, folder, cacheDir, providers]);

  const exported = job ? (data?.view ?? null) : null;
  const lanes = useMemo(
    () =>
      job
        ? resolveTimelineItems(
            deriveLanes(job, providers),
            exported,
            data?.job === job ? data.triggers : undefined,
          )
        : [],
    [job, providers, exported, data],
  );
  const cues = useMemo(() => cueTimes(exported), [exported]);
  const duration = exported?.duration ?? 0;
  const length = Math.max(1, duration, ...lanes.flatMap((l) => l.items.map((i) => i.end)));
  const width = length * view.pxPerSec;
  const range = visibleRange(view, window.innerWidth, length);
  const base = baseMedia(job?.['video'], videoSource, mediaItems);

  useEffect(() => {
    const move = (time: number): void => {
      if (headRef.current)
        headRef.current.style.transform = `translateX(${time * view.pxPerSec}px)`;
    };
    move(clock.time());
    return clock.onFrame(move);
  }, [clock, view.pxPerSec]);

  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollLeft = view.scrollLeft;
  }, [view]);

  useEffect(() => () => dragCleanup.current?.(), []);

  const zoom = (factor: number): void => {
    const el = scrollerRef.current;
    const current = { ...view, scrollLeft: el?.scrollLeft ?? view.scrollLeft };
    const visible = el?.clientWidth ?? 0;
    const head = timeToPixel(clock.time(), current);
    const anchor = head >= 0 && head <= visible ? head : visible / 2;
    setView(zoomAt(current, view.pxPerSec * factor, anchor));
  };

  const seekTo = (e: ReactPointerEvent): void => {
    const el = scrollerRef.current;
    if (!el) return;
    const x = e.clientX - el.getBoundingClientRect().left;
    const time = pixelToTime(x, { ...view, scrollLeft: el.scrollLeft });
    clock.seek(Math.max(0, duration > 0 ? Math.min(duration, time) : time));
  };

  const confirmConversion = (item: TimelineEntryItem, next: Span): boolean => {
    const message = t('timeline.confirmConvert', {
      defaultValue: 'Replace the trigger of "{{label}}" with a fixed start at {{start}} s?',
      label: item.label,
      start: next.start.toFixed(2),
    });
    return (deps.current.confirm ?? ((m: string) => window.confirm(m)))(message);
  };

  const startDrag = (e: ReactPointerEvent, item: TimelineEntryItem, mode: DragMode): void => {
    if (item.edit === 'none' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragCleanup.current?.();
    const x0 = e.clientX;
    const pps = view.pxPerSec;
    const targets = snapTargets(clock.time(), cues);
    let next: Span | null = null;
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - x0;
      if (!next && Math.abs(dx) < DRAG_PX) return;
      next = dragSpan(mode, item, dx / pps, targets, SNAP_PX / pps, duration);
      setDrag({ key: item.key, ...next });
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      dragCleanup.current = null;
      setDrag(null);
    };
    const up = (): void => {
      stop();
      if (!next) return;
      const edit = deps.current.edit ?? projectStore.getState().edit;
      commitTiming(item, next, { edit, confirmConversion });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    dragCleanup.current = stop;
  };

  const block = (item: TimelineEntryItem) => {
    const span = drag?.key === item.key ? drag : item;
    const box = itemBox(span, view.pxPerSec);
    const handle = (mode: 'start' | 'end') => (
      <span
        data-testid={`timeline-${mode}-${item.key}`}
        onPointerDown={(e) => startDrag(e, item, mode)}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          width: Math.min(6, box.width / 4),
          [mode === 'start' ? 'left' : 'right']: 0,
          cursor: 'ew-resize',
        }}
      />
    );
    return (
      <div
        key={item.key}
        data-testid={`timeline-item-${item.key}`}
        data-start={span.start}
        data-end={span.end}
        title={`${item.label} ${formatTime(span.start)} - ${formatTime(span.end)}`}
        onPointerDown={(e) => startDrag(e, item, 'move')}
        style={{
          position: 'absolute',
          top: 2,
          bottom: 2,
          ...box,
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          fontSize: 11,
          background: 'var(--color-accent-soft)',
          border: '1px solid var(--color-accent)',
          boxSizing: 'border-box',
          opacity: item.resolved ? 1 : 0.5,
          cursor: item.edit === 'none' ? 'default' : 'grab',
          touchAction: 'none',
        }}
      >
        {item.trigger && (
          <span data-testid={`timeline-badge-${item.key}`} title={t('timeline.trigger', 'Trigger')}>
            {item.resolved ? '⚡' : '⚡?'}
          </span>
        )}
        <span dir="auto" style={{ paddingInline: 4 }}>
          {item.label}
        </span>
        {item.edit === 'both' && handle('start')}
        {item.edit === 'both' && handle('end')}
      </div>
    );
  };

  const toolbar = (id: string, label: string, run: () => void) => (
    <button type="button" data-testid={`timeline-${id}`} onClick={run}>
      {label}
    </button>
  );

  return (
    <section className="panel panel--timeline" data-testid="timeline-panel" style={props.style}>
      <div className="panel__title" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <span>{t('panel.timeline')}</span>
        {toolbar('zoom-out', '−', () => zoom(1 / 1.5))}
        {toolbar('zoom-in', '+', () => zoom(1.5))}
        {toolbar('undo', t('timeline.undo', 'Undo'), () => projectStore.getState().undo())}
        {toolbar('redo', t('timeline.redo', 'Redo'), () => projectStore.getState().redo())}
        {error && <span data-testid="timeline-error">{error}</span>}
      </div>
      <div dir="ltr" style={{ display: 'flex', flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <div style={{ width: LABEL_W, flex: '0 0 auto', fontSize: 11 }}>
          <div style={row} />
          <div style={{ ...row, height: BASE_ROW }}>{t('timeline.base', 'Video')}</div>
          {lanes.map((l) => (
            <div key={l.id} style={row}>
              {t(`timeline.lane.${l.id}`, l.id)}
            </div>
          ))}
        </div>
        <div
          ref={scrollerRef}
          data-testid="timeline-scroller"
          onScroll={(e) => {
            const scrollLeft = e.currentTarget.scrollLeft;
            setView((v) => ({ ...v, scrollLeft }));
          }}
          style={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden' }}
        >
          <div style={{ position: 'relative', width, minWidth: '100%', height: 'max-content' }}>
            <div data-testid="timeline-ruler" onPointerDown={seekTo} style={row}>
              {rulerTicks(range, rulerStep(view.pxPerSec)).map((tick) => (
                <span
                  key={tick}
                  style={{
                    position: 'absolute',
                    left: tick * view.pxPerSec,
                    borderLeft: '1px solid var(--color-text-muted)',
                    paddingLeft: 2,
                    fontSize: 10,
                    pointerEvents: 'none',
                  }}
                >
                  {formatTime(tick)}
                </span>
              ))}
            </div>
            <div data-testid="timeline-base" style={{ ...row, height: BASE_ROW, position: 'relative' }}>
              <div style={{ width: duration * view.pxPerSec, overflow: 'hidden' }}>
                <div style={{ display: 'flex', height: 28 }}>
                  {base.thumbnails.map((path) => (
                    <img
                      key={path}
                      src={toFileUrl(path)}
                      alt=""
                      draggable={false}
                      onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
                      style={{ flex: 1, minWidth: 0, height: '100%', objectFit: 'cover' }}
                    />
                  ))}
                </div>
                <Waveform id="timeline-base" peaks={base.peaks} />
              </div>
              <CutMarkers segments={readSegments(job)} pxPerSec={view.pxPerSec} />
            </div>
            {lanes.map((l) => (
              <div key={l.id} data-testid={`timeline-lane-${l.id}`} style={row}>
                {l.items.map(block)}
              </div>
            ))}
            <div
              ref={headRef}
              data-testid="timeline-playhead"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: 0,
                width: 1,
                background: 'var(--color-accent)',
                pointerEvents: 'none',
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
