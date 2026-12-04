import { describe, expect, it } from 'vitest';
import {
  applyKeywords,
  findSequences,
  isRtlText,
  kwSequences,
  normTok,
  parseMarkup,
  serializeMarkup,
  splitKeywords,
  toggleHighlight,
} from './markup';
import type { Token } from './markup';

// Expected values were derived by hand from mt/captions.py parse_markup (see MT-TESTS for a command that prints the Python side).
const VECTORS: [string, Token[]][] = [
  [
    'a *b c* d',
    [
      ['a', false],
      ['b', true],
      ['c', true],
      ['d', false],
    ],
  ],
  ['*a*', [['a', true]]],
  [
    'x *y z',
    [
      ['x', false],
      ['y', true],
      ['z', true],
    ],
  ],
  ['*', []],
  ['* a', [['a', false]]],
  [
    'a*b c',
    [
      ['ab', false],
      ['c', false],
    ],
  ],
  [
    '*a b*c d',
    [
      ['a', true],
      ['bc', true],
      ['d', true],
    ],
  ],
  [
    '  a   b  ',
    [
      ['a', false],
      ['b', false],
    ],
  ],
  [
    '*a* *b*',
    [
      ['a', true],
      ['b', true],
    ],
  ],
  [
    '*hello,* world',
    [
      ['hello,', true],
      ['world', false],
    ],
  ],
  ['*a*.', [['a.', true]]],
  ['**a**', [['a', true]]],
  [
    '*(a)* b',
    [
      ['(a)', true],
      ['b', false],
    ],
  ],
  [
    '*أحمد* إبراهيم',
    [
      ['أحمد', true],
      ['إبراهيم', false],
    ],
  ],
  [
    'أنا *المعرفة* مع Flutter',
    [
      ['أنا', false],
      ['المعرفة', true],
      ['مع', false],
      ['Flutter', false],
    ],
  ],
  ['', []],
];

describe('markup parity with Python parse_markup', () => {
  it.each(VECTORS)('parses %j', (text, expected) => {
    expect(parseMarkup(text)).toEqual(expected);
  });

  it('serialise -> parse round trip keeps the semantics', () => {
    for (const [text] of VECTORS) {
      const toks = parseMarkup(text);
      expect(parseMarkup(serializeMarkup(toks))).toEqual(toks);
    }
    expect(serializeMarkup(parseMarkup('a *b c* d'))).toBe('a *b c* d');
  });

  it('toggles a word', () => {
    expect(toggleHighlight('Hello world', 0)).toBe('*Hello* world');
    expect(toggleHighlight('*Hello* world', 0)).toBe('Hello world');
    expect(toggleHighlight('a b', 9)).toBe('a b');
  });
});

describe('keywords (norm_tok / split_keywords / apply_keywords)', () => {
  it('normalises like Python', () => {
    expect(normTok('أحمد,')).toBe('احمد');
    expect(normTok('إبراهيم')).toBe('ابراهيم');
    expect(normTok('كَتَبَ')).toBe('كتب');
    expect(normTok('مدرسة')).toBe('مدرسه');
    expect(normTok('على')).toBe('علي');
    expect(normTok('Hello!')).toBe('hello');
  });
  it('splits on , ، ;', () => {
    expect(splitKeywords('flutter, دجانغو،django;')).toEqual(['flutter', 'دجانغو', 'django']);
    expect(splitKeywords(undefined)).toEqual([]);
  });
  it('finds sequences and highlights them', () => {
    expect(findSequences(['a', 'b', 'a'], [['a']])).toEqual([
      [0, 1],
      [2, 1],
    ]);
    const out = applyKeywords(
      parseMarkup('Ahmed Ibrahim dev'),
      kwSequences(splitKeywords('ahmed ibrahim; x')),
    );
    expect(out).toEqual([
      ['Ahmed', true],
      ['Ibrahim', true],
      ['dev', false],
    ]);
  });
});

describe('isRtlText', () => {
  it('detects Arabic', () => {
    expect(isRtlText('مرحبا Hello')).toBe(true);
    expect(isRtlText('Hello')).toBe(false);
  });
});
