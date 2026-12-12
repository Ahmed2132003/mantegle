// @vitest-environment node
// Undo/redo round trip for the timeline commands: each command must be one undoable step, and a rejected operation must leave
// the project (and the history) exactly as it was.
import { describe, expect, test } from 'vitest';
import { applyEdit, createHistory, redo, undo } from './commandStack';
import type { History } from './commandStack';
import {
  moveClip,
  placeClip,
  rippleDeleteClip,
  splitClip,
  timelineCommand,
  trimClip,
} from './timelineCommands';
import type { TimelineCommand, TimelineHost } from './timelineCommands';
import { TimelineError } from '../../engine-ts/timeline';
import type { Clip, Timeline } from '../../engine-ts/timeline';

const clip = (id: string, start: number, a = 0, b = 2): Clip => ({ id, src: 'a.mp4', in: a, out: b, start, speed: 1 });

const project = (): TimelineHost => ({
  job: {
    timeline: {
      version: 1,
      tracks: [{ id: 'v1', kind: 'video', clips: [clip('a', 0), clip('b', 3), clip('c', 6)] }],
    } as Timeline,
  },
});

const run = (h: History<TimelineHost>, cmd: TimelineCommand): History<TimelineHost> =>
  applyEdit(h, cmd.recipe, { label: cmd.label, mergeKey: cmd.mergeKey, now: 1000 });

const clipsOf = (h: History<TimelineHost>): Clip[] => h.present.job.timeline!.tracks[0].clips;
const startsOf = (h: History<TimelineHost>): number[] => clipsOf(h).map((c) => c.start);

describe('timeline commands are undoable steps', () => {
  test('split then undo restores the original clips, redo re-applies', () => {
    const h0 = createHistory(project());
    const h1 = run(h0, splitClip('a', 1));
    expect(clipsOf(h1).map((c) => c.id)).toEqual(['a', 'a.2', 'b', 'c']);
    const h2 = undo(h1);
    expect(clipsOf(h2).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(startsOf(h2)).toEqual([0, 3, 6]);
    const h3 = redo(h2);
    expect(clipsOf(h3).map((c) => c.id)).toEqual(['a', 'a.2', 'b', 'c']);
  });

  test('every generator produces one step and undo returns the exact previous timeline', () => {
    const commands: TimelineCommand[] = [
      placeClip('v1', clip('z', 9)),
      trimClip('a', 'out', 0.5),
      moveClip('b', 4),
      rippleDeleteClip('b'),
      splitClip('c', 7),
      timelineCommand({ op: 'snap_move', args: { clipId: 'c', start: 5.02, threshold: 0.15 } }),
      timelineCommand({ op: 'ripple', args: { clipId: 'a', delta: 1 } }),
    ];
    for (const cmd of commands) {
      const h0 = createHistory(project());
      const h1 = run(h0, cmd);
      expect(h1.past.length).toBe(1);
      expect(h1.present).not.toEqual(h0.present);
      expect(undo(h1).present).toEqual(h0.present);
      expect(h1.past[0].label).toBe(cmd.label);
    }
  });

  test('resolve_overlaps is one step on a timeline that actually overlaps', () => {
    const overlapping: TimelineHost = {
      job: {
        timeline: {
          version: 1,
          tracks: [{ id: 'v1', kind: 'video', clips: [clip('a', 0, 0, 4), clip('b', 2, 4, 8)] }],
        } as Timeline,
      },
    };
    const h0 = createHistory(overlapping);
    const h1 = run(h0, timelineCommand({ op: 'resolve_overlaps', args: { strategy: 'push' } }));
    expect(h1.past.length).toBe(1);
    expect(clipsOf(h1).map((c) => c.start)).toEqual([0, 4]);
    expect(undo(h1).present).toEqual(h0.present);
    // an already clean timeline makes it a no-op: no command, no history entry
    const clean = run(h0, timelineCommand({ op: 'resolve_overlaps', args: { strategy: 'push' } }));
    const again = run(clean, timelineCommand({ op: 'resolve_overlaps', args: { strategy: 'push' } }));
    expect(again).toBe(clean);
  });

  test('a rejected operation throws and leaves the history untouched', () => {
    const h0 = createHistory(project());
    const before = JSON.stringify(h0.present);
    expect(() => run(h0, moveClip('a', 3))).toThrow(TimelineError); // a would overlap b
    expect(JSON.stringify(h0.present)).toBe(before);
    expect(h0.past.length).toBe(0);
    expect(() => run(h0, timelineCommand({ op: 'nope' as 'move', args: {} }))).toThrow(TimelineError);
  });

  test('rapid moves of the same clip merge into a single undo step', () => {
    let h = createHistory(project());
    h = applyEdit(h, moveClip('c', 7).recipe, { label: 'Move c', mergeKey: 'move:c', now: 1000 });
    h = applyEdit(h, moveClip('c', 8).recipe, { label: 'Move c', mergeKey: 'move:c', now: 1100 });
    h = applyEdit(h, moveClip('c', 9).recipe, { label: 'Move c', mergeKey: 'move:c', now: 1200 });
    expect(h.past.length).toBe(1);
    expect(clipsOf(h).find((c) => c.id === 'c')!.start).toBe(9);
    expect(startsOf(undo(h))).toEqual([0, 3, 6]);
  });

  test('snap_move lands on a neighbour edge, and a plain move does not', () => {
    const h0 = createHistory(project());
    const snapped = run(h0, timelineCommand({ op: 'snap_move', args: { clipId: 'c', start: 5.05, threshold: 0.15 } }));
    expect(clipsOf(snapped).find((c) => c.id === 'c')!.start).toBeCloseTo(5, 9);
    const plain = run(h0, moveClip('c', 5.05));
    expect(clipsOf(plain).find((c) => c.id === 'c')!.start).toBeCloseTo(5.05, 9);
  });

  test('a project without a timeline is a clean error, not a crash', () => {
    const h0 = createHistory({ job: {} } as TimelineHost);
    expect(() => run(h0, placeClip('v1', clip('z', 0)))).toThrow(/no timeline/);
  });
});
