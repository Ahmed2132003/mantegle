// Timeline cut markers (P30): one marker per removed gap, at the output start of the next kept segment.
import { describe, expect, it } from 'vitest';
import { cutMarkerTitle, cutMarkers } from './CutMarkers';

describe('cutMarkers', () => {
  it('has nothing to draw without an EDL', () => {
    expect(cutMarkers(null)).toEqual([]);
    expect(cutMarkers([])).toEqual([]);
  });

  it('places one marker per gap at the cumulative output time', () => {
    const markers = cutMarkers([
      { src_in: 0, src_out: 2, speed: 1 },
      { src_in: 4, src_out: 6, speed: 1 },
      { src_in: 9, src_out: 10, speed: 1 },
    ]);
    expect(markers).toEqual([
      { at: 2, removed: { start: 2, end: 4 } },
      { at: 4, removed: { start: 6, end: 9 } },
    ]);
    expect(cutMarkerTitle(markers[0])).toBe('cut 2.00–4.00 s');
  });

  it('uses output time, so a 2x segment counts half its source length', () => {
    const markers = cutMarkers([
      { src_in: 0, src_out: 4, speed: 2 },
      { src_in: 6, src_out: 7, speed: 1 },
    ]);
    expect(markers).toEqual([{ at: 2, removed: { start: 4, end: 6 } }]);
  });

  it('draws nothing for touching segments (nothing was removed)', () => {
    expect(
      cutMarkers([
        { src_in: 0, src_out: 2, speed: 1 },
        { src_in: 2, src_out: 4, speed: 1 },
      ]),
    ).toEqual([]);
  });
});
