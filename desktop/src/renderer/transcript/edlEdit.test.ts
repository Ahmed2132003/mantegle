// Selection-to-EDL conversion (P30): the pure helpers behind the transcript panel and the cut review list.
import { describe, expect, it } from 'vitest';
import {
  acceptedRemovals,
  addRemoval,
  addRemovals,
  edlValue,
  isEdlOff,
  mergeRemovals,
  normalizeSegments,
  outputToSource,
  parseWords,
  readSegments,
  removalsToSegments,
  reviewFromSuggestions,
  segmentsDuration,
  segmentsToRemovals,
  selectionRemoval,
  sourceToOutput,
  wordsDuration,
} from './edlEdit';

const words = [
  { start: 0.0, end: 0.4, text: 'مرحبا' },
  { start: 0.4, end: 0.9, text: 'بكم' },
  { start: 1.0, end: 1.5, text: 'في' },
  { start: 1.5, end: 2.0, text: 'مانتيغل' },
];

describe('normalizeSegments', () => {
  it('keeps valid segments, sorted, and merges touching ones at equal speed', () => {
    expect(normalizeSegments([{ src_in: 2, src_out: 4 }, { src_in: 0, src_out: 2 }])).toEqual([
      { src_in: 0, src_out: 4, speed: 1 },
    ]);
  });

  it('keeps touching segments with different speeds separate', () => {
    expect(normalizeSegments([{ src_in: 0, src_out: 2, speed: 2 }, { src_in: 2, src_out: 3 }])).toEqual([
      { src_in: 0, src_out: 2, speed: 2 },
      { src_in: 2, src_out: 3, speed: 1 },
    ]);
  });

  it('drops segments shorter than MIN_SEGMENT', () => {
    expect(normalizeSegments([{ src_in: 0, src_out: 0.01 }])).toEqual([]);
  });

  it('rejects reversed, overlapping, non-finite and bad-speed input instead of repairing it', () => {
    expect(normalizeSegments([{ src_in: 2, src_out: 1 }])).toBeNull();
    expect(normalizeSegments([{ src_in: 0, src_out: 2 }, { src_in: 1, src_out: 3 }])).toBeNull();
    expect(normalizeSegments([{ src_in: 0, src_out: Number.NaN }])).toBeNull();
    expect(normalizeSegments([{ src_in: 0, src_out: 1, speed: 0 }])).toBeNull();
    expect(normalizeSegments([{ src_in: -1, src_out: 1 }])).toBeNull();
    expect(normalizeSegments('nope')).toBeNull();
  });
});

describe('readSegments / isEdlOff', () => {
  it('treats an absent, null, false or {on:false} edl as off', () => {
    expect(isEdlOff(undefined)).toBe(true);
    expect(isEdlOff(null)).toBe(true);
    expect(isEdlOff({ on: false, segments: [] })).toBe(true);
    expect(readSegments({})).toBeNull();
    expect(readSegments({ edl: { on: false, segments: [{ src_in: 0, src_out: 1 }] } })).toBeNull();
  });

  it('reads the job edl and rejects an empty or invalid one', () => {
    expect(readSegments({ edl: { segments: [{ src_in: 0, src_out: 1 }] } })).toEqual([
      { src_in: 0, src_out: 1, speed: 1 },
    ]);
    expect(readSegments({ edl: { segments: [] } })).toBeNull();
    expect(readSegments({ edl: { segments: [{ src_in: 1, src_out: 0 }] } })).toBeNull();
  });
});

describe('time mapping', () => {
  const segs = normalizeSegments([
    { src_in: 0, src_out: 2 },
    { src_in: 4, src_out: 6 },
  ])!;

  it('maps kept source time to gapless output time', () => {
    expect(segmentsDuration(segs)).toBe(4);
    expect(sourceToOutput(segs, 0)).toBe(0);
    expect(sourceToOutput(segs, 1)).toBe(1);
    expect(sourceToOutput(segs, 4)).toBe(2);
    expect(sourceToOutput(segs, 5)).toBe(3);
    expect(outputToSource(segs, 3)).toBe(5);
  });

  it('returns null for removed or out-of-range time', () => {
    expect(sourceToOutput(segs, 3)).toBeNull();
    expect(sourceToOutput(segs, 6.5)).toBeNull();
    expect(outputToSource(segs, 4)).toBeNull();
  });

  it('divides by speed', () => {
    const fast = normalizeSegments([{ src_in: 0, src_out: 4, speed: 2 }])!;
    expect(segmentsDuration(fast)).toBe(2);
    expect(sourceToOutput(fast, 2)).toBe(1);
  });
});

describe('removals <-> segments', () => {
  it('turns a removal into the kept ranges', () => {
    expect(removalsToSegments(10, [{ start: 2, end: 4 }])).toEqual([
      { src_in: 0, src_out: 2, speed: 1 },
      { src_in: 4, src_out: 10, speed: 1 },
    ]);
  });

  it('reads the removals back out of the segments', () => {
    const segs = removalsToSegments(10, [{ start: 2, end: 4 }, { start: 7, end: 8 }]);
    expect(segmentsToRemovals(segs, 10)).toEqual([
      { start: 2, end: 4 },
      { start: 7, end: 8 },
    ]);
  });

  it('merges overlapping and touching removals and clamps them to the source', () => {
    expect(mergeRemovals([{ start: 3, end: 5 }, { start: 1, end: 3 }, { start: 8, end: 20 }], 10)).toEqual([
      { start: 1, end: 5 },
      { start: 8, end: 10 },
    ]);
  });

  it('adds one removal and several removals to the current segments', () => {
    const one = addRemoval(null, 10, { start: 2, end: 4 });
    expect(one).toEqual([
      { src_in: 0, src_out: 2, speed: 1 },
      { src_in: 4, src_out: 10, speed: 1 },
    ]);
    const two = addRemovals(one, 10, [{ start: 6, end: 7 }]);
    expect(segmentsToRemovals(two, 10)).toEqual([
      { start: 2, end: 4 },
      { start: 6, end: 7 },
    ]);
  });

  it('removing everything leaves no segment, and edlValue then clears the key', () => {
    const gone = addRemoval(null, 5, { start: 0, end: 5 });
    expect(gone).toEqual([]);
    expect(edlValue(gone)).toBeUndefined();
    expect(edlValue(removalsToSegments(5, []))).toEqual({
      segments: [{ src_in: 0, src_out: 5, speed: 1 }],
    });
  });
});

describe('selectionRemoval', () => {
  it('covers the selected words, whichever direction the drag went', () => {
    expect(selectionRemoval(words, 1, 2)).toEqual({ start: 0.4, end: 1.5 });
    expect(selectionRemoval(words, 2, 1)).toEqual({ start: 0.4, end: 1.5 });
    expect(selectionRemoval(words, 0, 3)).toEqual({ start: 0, end: 2 });
  });

  it('clamps to the list and returns null for an empty selection', () => {
    expect(selectionRemoval(words, -5, 99)).toEqual({ start: 0, end: 2 });
    expect(selectionRemoval([], 0, 0)).toBeNull();
    expect(selectionRemoval(words, 1.5, 2)).toBeNull();
  });
});

describe('parseWords', () => {
  it('reads a P24 words.json and skips junk entries', () => {
    const raw = JSON.stringify({
      version: 1,
      duration: 2,
      words: [
        { start: 0, end: 0.4, text: 'a' },
        { start: 'x', end: 1, text: 'b' },
        { start: 1, end: 2, text: '' },
        null,
      ],
    });
    expect(parseWords(raw)).toEqual([{ start: 0, end: 0.4, text: 'a' }]);
    expect(wordsDuration(raw)).toBe(2);
    expect(parseWords('not json')).toEqual([]);
    expect(wordsDuration('not json')).toBeNull();
  });
});

describe('cut review list', () => {
  const result = {
    cuts: [
      { start: 2, end: 3.5, reason: 'silence', confidence: 1, detail: '1.50 s silent' },
      { start: 0.5, end: 0.8, reason: 'filler', confidence: 0.8, detail: 'يعني' },
      { start: 5, end: 5, reason: 'bad' },
    ],
  };

  it('starts with nothing accepted and sorted by time', () => {
    const items = reviewFromSuggestions(result);
    expect(items.map((i) => i.cut.start)).toEqual([0.5, 2]);
    expect(items.every((i) => !i.accepted)).toBe(true);
    expect(acceptedRemovals(items)).toEqual([]);
  });

  it('accepts the chosen rows into removals', () => {
    const items = reviewFromSuggestions(result).map((i, n) => (n === 1 ? { ...i, accepted: true } : i));
    expect(acceptedRemovals(items)).toEqual([{ start: 2, end: 3.5 }]);
  });

  it('tolerates a missing or malformed result', () => {
    expect(reviewFromSuggestions(null)).toEqual([]);
    expect(reviewFromSuggestions({ cuts: 'nope' })).toEqual([]);
  });
});
