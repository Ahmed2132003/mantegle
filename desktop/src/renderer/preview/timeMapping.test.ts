import { describe, expect, it } from 'vitest';
import {
  clampSeek,
  frameIndex,
  frameTime,
  normalizeLoop,
  playableDuration,
  toMediaTime,
  toTimelineTime,
} from './timeMapping';

describe('time mapping', () => {
  it('maps timeline and media time, including a non-unit rate', () => {
    expect(toMediaTime(2)).toBe(2);
    const m = { offset: 1, rate: 2 };
    expect(toMediaTime(2, m)).toBe(5);
    expect(toTimelineTime(5, m)).toBe(2);
  });

  it('handles negative and invalid times', () => {
    expect(toMediaTime(-1)).toBe(0);
    expect(toTimelineTime(-3)).toBe(0);
    expect(toMediaTime(Number.NaN)).toBe(0);
  });

  it('limits to the shorter duration and clamps seeks to the last frame', () => {
    expect(playableDuration(10, 8)).toBe(8);
    expect(playableDuration(10, Number.NaN)).toBe(10);
    expect(playableDuration(0, 0)).toBe(0);
    expect(clampSeek(20, 8, 10)).toBeCloseTo(7.9001, 6);
    expect(clampSeek(5, 0, 30)).toBe(5);
    expect(frameIndex(frameTime(7, 30), 30)).toBe(7);
  });

  it('normalizes loop ranges', () => {
    expect(normalizeLoop({ start: 5, end: 2 }, 10, 10)).toEqual({ start: 2, end: 5 });
    expect(normalizeLoop({ start: 3, end: 3 }, 10, 10)).toBeNull();
    expect(normalizeLoop({ start: 20, end: 30 }, 10, 10)).toBeNull();
    expect(normalizeLoop({ start: Number.NaN, end: 3 }, 10, 10)).toBeNull();
  });
});
