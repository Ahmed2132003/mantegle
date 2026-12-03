// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  formatTime,
  itemBox,
  pixelToTime,
  rulerStep,
  rulerTicks,
  timeToPixel,
  visibleRange,
  zoomAt,
} from './timelineGeometry';
import { dragSpan, findSnap, snapTargets } from './timelineSnapping';

describe('timeline geometry', () => {
  it('converts pixels and time both ways across zoom and scroll', () => {
    for (const pxPerSec of [4, 60, 400]) {
      const v = { pxPerSec, scrollLeft: 123 };
      expect(pixelToTime(timeToPixel(7.25, v), v)).toBeCloseTo(7.25, 9);
    }
  });

  it('keeps the anchored time while zooming a scrolled view', () => {
    const v = { pxPerSec: 60, scrollLeft: 300 };
    const z = zoomAt(v, 120, 100);
    expect(pixelToTime(100, z)).toBeCloseTo(pixelToTime(100, v), 9);
    expect(zoomAt({ pxPerSec: 60, scrollLeft: 0 }, 4, 100).scrollLeft).toBe(0);
  });

  it('computes the visible range, ticks, boxes and labels', () => {
    const range = visibleRange({ pxPerSec: 100, scrollLeft: 200 }, 300, 10);
    expect(range).toEqual({ start: 2, end: 5 });
    expect(rulerStep(100)).toBe(1);
    expect(rulerTicks(range, 1)).toEqual([2, 3, 4, 5]);
    expect(itemBox({ start: -1, end: 2 }, 10)).toEqual({ left: 0, width: 20 });
    expect(itemBox({ start: 5, end: 4 }, 10).width).toBe(8);
    expect(formatTime(65.2)).toBe('1:05.2');
  });
});

describe('timeline snapping', () => {
  it('snaps within the threshold only', () => {
    const targets = snapTargets(5, [1, 1]);
    expect(findSnap(1.05, targets, 0.1)?.time).toBe(1);
    expect(findSnap(1.5, targets, 0.1)).toBeNull();
  });

  it('breaks ties by playhead first, then the earlier cue', () => {
    expect(findSnap(1.05, snapTargets(1.1, [1]), 0.1)?.kind).toBe('playhead');
    expect(findSnap(2.1, snapTargets(9, [2.2, 2]), 0.2)?.time).toBe(2);
  });

  it('moves and resizes with snapping and limits', () => {
    const span = { start: 1, end: 2 };
    expect(dragSpan('move', span, 0.95, snapTargets(3, []), 0.1, 10)).toEqual({ start: 2, end: 3 });
    expect(dragSpan('move', span, -9, [], 0.1, 10)).toEqual({ start: 0, end: 1 });
    expect(dragSpan('move', span, 20, [], 0.1, 10)).toEqual({ start: 9, end: 10 });
    expect(dragSpan('start', span, 5, [], 0.1, 10)).toEqual({ start: 1.95, end: 2 });
    expect(dragSpan('end', span, -5, [], 0.1, 10)).toEqual({ start: 1, end: 1.05 });
  });
});
