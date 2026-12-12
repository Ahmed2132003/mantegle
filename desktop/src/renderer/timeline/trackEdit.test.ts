// Interaction logic of the multi-track timeline (P43B): pixel-to-time, hit testing, drag/trim resolution, snapping, selection,
// markers and the commands each gesture produces. No DOM: everything here is a pure function.
import { describe, expect, test } from 'vitest';
import * as TL from '../../engine-ts/timeline';
import type { Timeline } from '../../engine-ts/timeline';
import {
  LANE_HEIGHT,
  RULER_HEIGHT,
  TRIM_HANDLE_PX,
  addMarker,
  applyCommand,
  dragCommand,
  editableTracks,
  hitTest,
  isEditable,
  laneAt,
  removeMarker,
  rippleDeleteCommands,
  selectRange,
  splitAtPlayheadCommands,
  toggleFlag,
  toggleSelection,
  zoomBy,
  zoomToFit,
} from './trackEdit';
import type { GestureOptions, Marker } from './trackEdit';
import { pixelToTime, timeToPixel } from './timelineGeometry';

const clip = (id: string, start: number, a = 0, b = 2): TL.Clip => ({ id, src: 'a.mp4', in: a, out: b, start, speed: 1 });

const timeline = (): Timeline => ({
  version: 1,
  tracks: [
    { id: 'v1', kind: 'video', clips: [clip('a', 0), clip('b', 4)] },
    { id: 'v2', kind: 'video', clips: [clip('c', 1)] },
    { id: 'a1', kind: 'audio', clips: [clip('m', 0, 0, 8)] },
  ],
});

const VIEW = { pxPerSec: 100, scrollLeft: 0 };
const opts = (over: Partial<GestureOptions> = {}): GestureOptions => ({
  view: VIEW,
  playhead: 2,
  markers: [],
  flags: {},
  ...over,
});

describe('pixel <-> time', () => {
  test('a pointer x maps to a time and back at any zoom and scroll', () => {
    const v = { pxPerSec: 80, scrollLeft: 240 };
    expect(pixelToTime(0, v)).toBeCloseTo(3, 9); // 240 px of scroll at 80 px/s
    expect(pixelToTime(160, v)).toBeCloseTo(5, 9);
    expect(timeToPixel(5, v)).toBeCloseTo(160, 9);
    for (const x of [0, 37, 512, 999]) expect(timeToPixel(pixelToTime(x, v), v)).toBeCloseTo(x, 6);
  });
});

describe('hit testing', () => {
  test('finds the lane by y, above the ruler is nothing', () => {
    expect(laneAt(timeline(), RULER_HEIGHT + 5)?.id).toBe('v1');
    expect(laneAt(timeline(), RULER_HEIGHT + LANE_HEIGHT + 5)?.id).toBe('v2');
    expect(laneAt(timeline(), RULER_HEIGHT + 2 * LANE_HEIGHT + 5)?.id).toBe('a1');
    expect(laneAt(timeline(), 4)).toBeNull();
    expect(laneAt(timeline(), RULER_HEIGHT + 5 * LANE_HEIGHT)).toBeNull();
  });

  test('finds the clip under the pointer and its trim handles', () => {
    const tl = timeline();
    const y = RULER_HEIGHT + 10;
    expect(hitTest(tl, 50, y, VIEW)?.clip?.id).toBe('a'); // 0.5 s into a
    expect(hitTest(tl, 350, y, VIEW)?.clip).toBeNull(); // the gap between a and b
    expect(hitTest(tl, 450, y, VIEW)?.clip?.id).toBe('b');
    expect(hitTest(tl, 2, y, VIEW)?.zone).toBe('start');
    expect(hitTest(tl, 198, y, VIEW)?.zone).toBe('end');
    expect(hitTest(tl, 100, y, VIEW)?.zone).toBe('move');
    // the second lane has its own clips
    expect(hitTest(tl, 150, RULER_HEIGHT + LANE_HEIGHT + 10, VIEW)?.clip?.id).toBe('c');
    expect(hitTest(tl, 50, RULER_HEIGHT + LANE_HEIGHT + 10, VIEW)?.clip).toBeNull();
    // a narrow clip keeps a usable handle
    const narrow: Timeline = { version: 1, tracks: [{ id: 'v1', kind: 'video', clips: [clip('n', 0, 0, 0.1)] }] };
    const hit = hitTest(narrow, 5, RULER_HEIGHT + 10, VIEW);
    expect(hit?.clip?.id).toBe('n');
    expect(hit?.zone).not.toBeNull();
    expect(TRIM_HANDLE_PX).toBeGreaterThan(0);
  });
});

describe('drag produces one P43A command', () => {
  test('a move becomes a moveClip command with the dragged start', () => {
    const tl = timeline();
    const cmd = dragCommand(tl, 'b', 'move', 100, opts()); // +1 s at 100 px/s
    expect(cmd?.label).toBe('Move b');
    const after = applyCommand(tl, cmd!);
    expect(TL.findClip(after, 'b').clip.start).toBeCloseTo(5, 9);
  });

  test('dragging onto the playhead snaps', () => {
    const tl = timeline();
    // b starts at 4; drag it to 1.97 s so its start is 0.03 s from the playhead at 2
    const cmd = dragCommand(tl, 'b', 'move', -203, opts({ playhead: 2 }));
    expect(cmd).not.toBeNull();
    expect(TL.findClip(applyCommand(tl, cmd!), 'b').clip.start).toBeCloseTo(2, 9);
  });

  test('dragging near another clip edge snaps to it', () => {
    const tl = timeline();
    // c starts at 1; drag it to 3.98 s: a ends at 2, b starts at 4 -> it lands on 4
    const cmd = dragCommand(tl, 'c', 'move', 298, opts({ playhead: 0.5 }));
    expect(TL.findClip(applyCommand(tl, cmd!), 'c').clip.start).toBeCloseTo(4, 9);
  });

  test('a marker is a snap target too, and alt disables snapping', () => {
    const tl = timeline();
    const markers: Marker[] = [{ id: 'm1', at: 2.5 }];
    const snapped = dragCommand(tl, 'b', 'move', -148, opts({ markers, playhead: 0.1 }));
    expect(TL.findClip(applyCommand(tl, snapped!), 'b').clip.start).toBeCloseTo(2.5, 9);
    const free = dragCommand(tl, 'b', 'move', -148, opts({ markers, playhead: 0.1, snap: false }));
    expect(TL.findClip(applyCommand(tl, free!), 'b').clip.start).toBeCloseTo(2.52, 9);
  });

  test('a trim handle becomes a trim command on the right side', () => {
    const tl = timeline();
    const head = dragCommand(tl, 'b', 'start', 50, opts()); // +0.5 s on the in point
    expect(head?.label).toBe('Trim b (in)');
    const afterHead = applyCommand(tl, head!);
    const b1 = TL.findClip(afterHead, 'b').clip;
    expect(b1.start).toBeCloseTo(4.5, 9);
    expect(b1.in).toBeCloseTo(0.5, 9);
    const tail = dragCommand(tl, 'b', 'end', -100, opts()); // shorten the out point by 1 s
    expect(tail?.label).toBe('Trim b (out)');
    const b2 = TL.findClip(applyCommand(tl, tail!), 'b').clip;
    expect(b2.out).toBeCloseTo(1, 9);
  });

  test('a locked track refuses the drag; a muted one still edits', () => {
    const tl = timeline();
    expect(dragCommand(tl, 'b', 'move', 100, opts({ flags: { v1: { muted: false, locked: true } } }))).toBeNull();
    expect(dragCommand(tl, 'b', 'move', 100, opts({ flags: { v1: { muted: true, locked: false } } }))).not.toBeNull();
    expect(editableTracks(tl, { v1: { muted: false, locked: true } })).toEqual(['v2', 'a1']);
    expect(isEditable({}, 'anything')).toBe(true);
  });

  test('a drag that changes nothing produces no command', () => {
    const tl = timeline();
    expect(dragCommand(tl, 'b', 'move', 0, opts())).toBeNull();
    expect(dragCommand(tl, 'b', 'move', 0.4, opts({ snap: false }))).not.toBeNull(); // 0.004 s is a real move
  });

  test('an over-trim is rejected by the engine, not silently clamped', () => {
    const tl = timeline();
    const cmd = dragCommand(tl, 'b', 'end', -900, opts({ snap: false }));
    expect(cmd).not.toBeNull();
    expect(() => applyCommand(tl, cmd!)).toThrow(TL.TimelineError);
  });
});

describe('split and ripple delete run through the commands', () => {
  test('split at the playhead only touches the clips it crosses', () => {
    const tl = timeline();
    const cmds = splitAtPlayheadCommands(tl, ['a', 'b', 'm'], 1, {});
    expect(cmds.map((c) => c.label)).toEqual(['Split a', 'Split m']);
    let cur = tl;
    for (const c of cmds) cur = applyCommand(cur, c);
    expect(TL.findTrack(cur, 'v1').clips.map((c) => c.id)).toEqual(['a', 'a.2', 'b']);
    expect(TL.findTrack(cur, 'a1').clips.map((c) => c.id)).toEqual(['m', 'm.2']);
  });

  test('split skips a locked track and a playhead outside every clip', () => {
    const tl = timeline();
    expect(splitAtPlayheadCommands(tl, ['a'], 1, { v1: { muted: false, locked: true } })).toEqual([]);
    expect(splitAtPlayheadCommands(tl, ['a'], 50, {})).toEqual([]);
  });

  test('ripple delete closes the gap for a multi-selection, last first', () => {
    const tl: Timeline = {
      version: 1,
      tracks: [{ id: 'v1', kind: 'video', clips: [clip('a', 0), clip('b', 3), clip('c', 6)] }],
    };
    const cmds = rippleDeleteCommands(tl, ['b', 'c'], {});
    expect(cmds.map((c) => c.label)).toEqual(['Delete c (close gap)', 'Delete b (close gap)']);
    let cur = tl;
    for (const c of cmds) cur = applyCommand(cur, c);
    expect(TL.findTrack(cur, 'v1').clips.map((x) => [x.id, x.start])).toEqual([['a', 0]]);
    // a locked clip is not deleted
    expect(rippleDeleteCommands(tl, ['b'], { v1: { muted: false, locked: true } })).toEqual([]);
  });
});

describe('selection, zoom, markers, flags', () => {
  test('multi-select adds, removes and replaces', () => {
    expect(toggleSelection({ ids: [] }, 'a', false)).toEqual({ ids: ['a'] });
    expect(toggleSelection({ ids: ['a'] }, 'b', true)).toEqual({ ids: ['a', 'b'] });
    expect(toggleSelection({ ids: ['a', 'b'] }, 'a', true)).toEqual({ ids: ['b'] });
    expect(toggleSelection({ ids: ['a', 'b'] }, 'c', false)).toEqual({ ids: ['c'] });
    expect(toggleSelection({ ids: ['a'] }, 'a', false)).toEqual({ ids: [] });
  });

  test('a range selection follows the timeline order', () => {
    expect(selectRange(timeline(), 'a', 'c')).toEqual({ ids: ['a', 'b', 'c'] });
    expect(selectRange(timeline(), 'c', 'a')).toEqual({ ids: ['a', 'b', 'c'] });
    expect(selectRange(timeline(), 'a', 'zz')).toEqual({ ids: [] });
  });

  test('zoom to fit shows the whole timeline and zoom keeps the anchor time still', () => {
    const fit = zoomToFit(40, 800);
    expect(fit.pxPerSec).toBeCloseTo(20, 9);
    expect(fit.scrollLeft).toBe(0);
    const v = { pxPerSec: 50, scrollLeft: 500 };
    const zoomed = zoomBy(v, 2, 100);
    expect(pixelToTime(100, zoomed)).toBeCloseTo(pixelToTime(100, v), 6);
    expect(zoomed.pxPerSec).toBe(100);
    // the zoom is clamped to the geometry limits
    expect(zoomBy({ pxPerSec: 400, scrollLeft: 0 }, 10, 0).pxPerSec).toBe(400);
  });

  test('markers are kept sorted and can be removed', () => {
    let m: Marker[] = [];
    m = addMarker(m, 5);
    m = addMarker(m, 2.5, 'intro');
    expect(m.map((x) => x.at)).toEqual([2.5, 5]);
    expect(m[0].label).toBe('intro');
    expect(removeMarker(m, m[0].id).map((x) => x.at)).toEqual([5]);
  });

  test('mute and lock toggle independently per track', () => {
    let f = toggleFlag({}, 'v1', 'muted');
    expect(f.v1).toEqual({ muted: true, locked: false });
    f = toggleFlag(f, 'v1', 'locked');
    expect(f.v1).toEqual({ muted: true, locked: true });
    f = toggleFlag(f, 'v1', 'muted');
    expect(f.v1).toEqual({ muted: false, locked: true });
    expect(f.v2).toBeUndefined();
  });
});
