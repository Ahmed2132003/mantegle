// @vitest-environment node
// P44S: creating the first timeline and dropping media on a lane. The rules are pure, so they are tested here: what a new
// timeline looks like, which lane takes which media, where a drop lands, and that each drop is one undoable step.
import { describe, expect, test } from 'vitest';
import * as TL from '../../engine-ts/timeline';
import type { Timeline } from '../../engine-ts/timeline';
import { applyEdit, createHistory, undo } from '../store/commandStack';
import type { History } from '../store/commandStack';
import type { TimelineCommand, TimelineHost } from '../store/timelineCommands';
import type { MediaDragPayload } from '../media/dragPayload';
import {
  dropMedia,
  emptyTimeline,
  hasTracks,
  newTimeline,
  nextClipId,
  planDrop,
  trackAccepts,
} from './timelineCreate';

const media = (over: Partial<MediaDragPayload> = {}): MediaDragPayload => ({
  type: 'mantegle-media',
  version: 1,
  id: 'm1',
  name: 'a.mp4',
  kind: 'video',
  duration: 4,
  w: 1920,
  h: 1080,
  source: 'C:/media/a.mp4',
  proxy: null,
  ...over,
});

const lanes = (tracks: Timeline['tracks']): Timeline => ({ version: 1, tracks });

const run = (h: History<TimelineHost>, cmd: TimelineCommand): History<TimelineHost> =>
  applyEdit(h, cmd.recipe, { label: cmd.label, mergeKey: cmd.mergeKey, now: 1000 });

const clipsOf = (h: History<TimelineHost>, trackId = 'v1'): TL.Clip[] =>
  (h.present.job.timeline as Timeline).tracks.find((t) => t.id === trackId)!.clips;

describe('a new timeline', () => {
  test('starts with one video lane and one audio lane, both empty', () => {
    const tl = emptyTimeline();
    expect(tl.version).toBe(TL.MODEL_VERSION);
    expect(tl.tracks.map((t) => [t.id, t.kind])).toEqual([
      ['v1', 'video'],
      ['a1', 'audio'],
    ]);
    expect(tl.tracks.every((t) => t.clips.length === 0)).toBe(true);
    // the engine's own model must accept what the button writes
    expect(TL.normalise(tl)).toEqual(tl);
  });

  test('hasTracks treats a timeline without lanes as no timeline', () => {
    expect(hasTracks(null)).toBe(false);
    expect(hasTracks(undefined)).toBe(false);
    expect(hasTracks({ version: 1, tracks: [] })).toBe(false);
    expect(hasTracks(emptyTimeline())).toBe(true);
  });

  test('is one undoable step on a project that has none', () => {
    const h0 = createHistory<TimelineHost>({ job: { video: 'a.mp4' } });
    const h1 = run(h0, newTimeline());
    expect(h1.past.length).toBe(1);
    expect(h1.past[0].label).toBe('New timeline');
    expect(hasTracks(h1.present.job.timeline as Timeline)).toBe(true);
    expect(undo(h1).present).toEqual(h0.present);
  });

  test('replaces a timeline that has no lanes and leaves a populated one alone', () => {
    const bare = createHistory<TimelineHost>({ job: { timeline: { version: 1, tracks: [] } as Timeline } });
    const filled = run(bare, newTimeline());
    expect((filled.present.job.timeline as Timeline).tracks).toHaveLength(2);

    const populated = createHistory<TimelineHost>({
      job: { timeline: lanes([{ id: 'v1', kind: 'video', clips: [{ id: 'a', src: 'a.mp4', in: 0, out: 2, start: 0 }] }]) },
    });
    expect(run(populated, newTimeline())).toBe(populated); // no-op: no history entry
  });
});

describe('dropping media on a lane', () => {
  test('a video dropped on the video lane becomes a clip at the drop time', () => {
    const tl = emptyTimeline();
    const r = dropMedia(tl, 'v1', media(), 2.5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.clip).toEqual({ id: 'clip-1', src: 'C:/media/a.mp4', in: 0, out: 4, start: 2.5, speed: 1 });
    expect(r.command.label).toBe('Place clip-1');
  });

  test('the dropped clip is written as one undoable step', () => {
    const h0 = createHistory<TimelineHost>({ job: { timeline: emptyTimeline() } });
    const r = dropMedia(emptyTimeline(), 'v1', media(), 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const h1 = run(h0, r.command);
    expect(h1.past.length).toBe(1);
    expect(clipsOf(h1)).toHaveLength(1);
    expect(undo(h1).present).toEqual(h0.present);
  });

  test('audio goes on the audio lane and picture goes on the video lane', () => {
    const tl = emptyTimeline();
    const sound = dropMedia(tl, 'a1', media({ kind: 'audio', w: 0, h: 0, source: 'C:/media/a.wav' }), 0);
    expect(sound.ok).toBe(true);
    if (sound.ok) expect(sound.plan.clip.src).toBe('C:/media/a.wav');
    expect(dropMedia(tl, 'v1', media({ kind: 'audio', w: 0, h: 0 }), 0)).toEqual({ ok: false, reason: 'KIND' });
    expect(dropMedia(tl, 'a1', media(), 0)).toEqual({ ok: false, reason: 'KIND' });
    expect(trackAccepts('image', 'video')).toBe(false);
    expect(dropMedia(lanes([{ id: 'i1', kind: 'image', clips: [] }]), 'i1', media(), 0)).toEqual({
      ok: false,
      reason: 'KIND',
    });
  });

  test('a missing lane, a missing file and a media item with no length are refused', () => {
    const tl = emptyTimeline();
    expect(dropMedia(tl, 'v9', media(), 0)).toEqual({ ok: false, reason: 'NO_TRACK' });
    expect(dropMedia(tl, 'v1', media({ source: null, proxy: null }), 0)).toEqual({ ok: false, reason: 'NO_SOURCE' });
    expect(dropMedia(tl, 'v1', media({ duration: 0 }), 0)).toEqual({ ok: false, reason: 'TOO_SHORT' });
  });

  test('the proxy is used when the source file is unknown', () => {
    const plan = planDrop(emptyTimeline(), 'v1', media({ source: null, proxy: 'C:/p/cache/a.mp4' }), 0);
    expect('clip' in plan && plan.clip.src).toBe('C:/p/cache/a.mp4');
  });

  test('the drop snaps to a neighbour edge, and a taken spot goes to the end of the lane', () => {
    const tl = lanes([{ id: 'v1', kind: 'video', clips: [{ id: 'a', src: 'a.mp4', in: 0, out: 4, start: 0 }] }]);
    const snapped = planDrop(tl, 'v1', media(), 4.1);
    expect('clip' in snapped && snapped.clip.start).toBe(4);
    const overlapping = planDrop(tl, 'v1', media(), 2);
    expect('clip' in overlapping && overlapping.clip.start).toBe(4);
    const negative = planDrop(tl, 'v1', media(), -3);
    expect('clip' in negative && negative.clip.start).toBe(4); // 0 is taken, so the clip is appended
  });

  test('each drop gets an unused clip id', () => {
    const tl = lanes([{ id: 'v1', kind: 'video', clips: [{ id: 'clip-1', src: 'a.mp4', in: 0, out: 2, start: 0 }] }]);
    expect(nextClipId(tl)).toBe('clip-2');
    const r = dropMedia(tl, 'v1', media(), 5);
    expect(r.ok && r.plan.clip.id).toBe('clip-2');
    const applied = r.ok ? TL.place(tl, 'v1', r.plan.clip) : tl;
    expect(TL.normalise(applied).tracks[0].clips.map((c) => c.id)).toEqual(['clip-1', 'clip-2']);
  });
});
