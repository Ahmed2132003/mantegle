import { describe, expect, it } from 'vitest';
import {
  addCue,
  decodeSrtBytes,
  deleteCue,
  formatTimestamp,
  mergeCues,
  parseSrt,
  parseTimestamp,
  serializeSrt,
  splitCue,
  validateCues,
} from './srt';
import type { Cue } from './srt';

const plain = (cs: Cue[]) => cs.map(({ start, end, text }) => ({ start, end, text }));
const cue = (id: string, start: number, end: number, text = 'x'): Cue => ({ id, start, end, text });

const SRC =
  '1\r\n00:00:00,000 --> 00:00:01,200\r\nأنا *أحمد* إبراهيم\r\n\r\n2\r\n100:00:01,300 --> 100:00:02,400\r\nHello Flutter\r\n';

describe('srt round trip', () => {
  it('preserves text, Arabic and timestamps (hours > 99)', () => {
    const a = parseSrt(SRC);
    expect(a.issues).toEqual([]);
    expect(a.cues).toHaveLength(2);
    expect(a.cues[0]).toMatchObject({ start: 0, end: 1.2, text: 'أنا *أحمد* إبراهيم' });
    const out = serializeSrt(a.cues);
    expect(out).toContain('100:00:01,300 --> 100:00:02,400');
    expect(plain(parseSrt(out).cues)).toEqual(plain(a.cues));
  });

  it('CRLF and LF give equivalent cues', () => {
    expect(plain(parseSrt(SRC.replace(/\r\n/g, '\n')).cues)).toEqual(plain(parseSrt(SRC).cues));
  });

  it('follows parse_srt: short ms, tags, joined lines, index numbers', () => {
    const r = parseSrt(
      '1\n00:00:01,5 --> 00:00:02.25\n<i>Hi</i>\nthere {\\an8}\n\n2\n00:00:03,000 --> 00:00:04,000\n7\n',
    );
    expect(plain(r.cues)).toEqual([
      { start: 1.5, end: 2.25, text: 'Hi there' },
      { start: 3, end: 4, text: '7' },
    ]);
  });

  it('empty input is not an error', () => {
    expect(parseSrt('')).toEqual({ cues: [], issues: [] });
    expect(parseSrt('  \n ').issues).toEqual([]);
    expect(parseSrt('just text').issues.map((i) => i.code)).toEqual(['no-cues']);
  });
});

describe('srt malformed input', () => {
  it('reports useful errors and keeps every cue', () => {
    const bad =
      'garbage\n1\n00:00:01,000 -> 00:00:02,000\nlost\n\n2\n00:00:05,000 --> 00:00:04,000\nreverse\n\n3\n00:00:06,000 --> 00:00:07,000\n\n';
    const r = parseSrt(bad);
    expect(r.cues).toHaveLength(2);
    const codes = r.issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'malformed-timestamp',
        'orphan-text',
        'invalid-duration',
        'empty-text',
      ]),
    );
    expect(r.issues.find((i) => i.code === 'malformed-timestamp')?.message).toMatch(/Line 3/);
  });
});

describe('timestamps', () => {
  it('formats and parses', () => {
    expect(formatTimestamp(3661.5)).toBe('01:01:01,500');
    expect(formatTimestamp(360001.3)).toBe('100:00:01,300');
    expect(parseTimestamp('1:2:3,4')).toBeCloseTo(3723.4, 6);
    expect(parseTimestamp('2.5')).toBe(2.5);
    expect(parseTimestamp('nope')).toBeNull();
  });
});

describe('overlap validation', () => {
  it('does not flag adjacent cues sharing a boundary', () => {
    expect(validateCues([cue('a', 0, 2), cue('b', 2, 4)])).toEqual([]);
  });
  it('flags real overlaps, including one cue covering several', () => {
    const one = validateCues([cue('a', 0, 2.5), cue('b', 2, 4)]);
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ code: 'overlap', cue: 'b', other: 'a' });
    const many = validateCues([cue('a', 0, 10), cue('b', 1, 2), cue('c', 3, 4)]);
    expect(many.map((i) => i.cue)).toEqual(['b', 'c']);
  });
  it('flags zero and negative durations', () => {
    expect(validateCues([cue('a', 1, 1)])[0]?.code).toBe('invalid-duration');
    expect(validateCues([cue('a', 2, 1)])[0]?.code).toBe('invalid-duration');
  });
});

describe('cue editing', () => {
  it('splits proportionally and keeps highlights', () => {
    const r = splitCue([cue('a', 0, 4, 'one *two three* four')], 'a');
    expect(r.error).toBeUndefined();
    expect(plain(r.cues)).toEqual([
      { start: 0, end: 2, text: 'one *two*' },
      { start: 2, end: 4, text: '*three* four' },
    ]);
    expect(r.cues[0]?.id).toBe('a');
    expect(r.cues[1]?.id).not.toBe('a');
  });
  it('refuses to split at the edges or a single word', () => {
    const cs = [cue('a', 0, 4, 'one two')];
    expect(splitCue(cs, 'a', 0).error).toBe('split-bounds');
    expect(splitCue(cs, 'a', 4).error).toBe('split-bounds');
    expect(splitCue([cue('a', 0, 4, 'one')], 'a').error).toBe('split-text');
  });
  it('merges nonadjacent cues', () => {
    const r = mergeCues(
      [cue('a', 0, 1, 'x *y*'), cue('b', 1, 2, 'mid'), cue('c', 5, 6, 'z')],
      'a',
      'c',
    );
    expect(plain(r.cues)).toEqual([
      { start: 0, end: 6, text: 'x *y* z' },
      { start: 1, end: 2, text: 'mid' },
    ]);
    expect(r.cues[0]?.id).toBe('a');
    expect(mergeCues(r.cues, 'a', 'a').error).toBe('merge-select');
  });
  it('adds and deletes (including the last cue)', () => {
    const cs = [cue('a', 0, 1), cue('b', 1, 2)];
    const added = addCue(cs, 'a');
    expect(added.cues).toHaveLength(3);
    expect(added.cues[1]).toMatchObject({ start: 1, end: 3, text: '' });
    expect(deleteCue(cs, 'b').map((c) => c.id)).toEqual(['a']);
    expect(deleteCue(deleteCue(cs, 'b'), 'a')).toEqual([]);
    expect(addCue([]).cues).toHaveLength(1);
  });
});

describe('decodeSrtBytes', () => {
  it('handles utf-8, utf-16 BOM and windows-1256', () => {
    expect(decodeSrtBytes(new TextEncoder().encode('مرحبا').buffer)).toBe('مرحبا');
    expect(decodeSrtBytes(new Uint8Array([0xff, 0xfe, 0x41, 0x00]).buffer)).toBe('A');
    expect(decodeSrtBytes(new Uint8Array([0xe3]).buffer)).toBe('م');
  });
});
