// Keyword markup helpers. Python (mt/captions.py) is the reference: parseMarkup, normTok, splitKeywords,
// kwSequences, findSequences and applyKeywords are line-by-line ports. Python \w = [\p{L}\p{N}_].

export type Token = [string, boolean];

const TAIL = /\*[^\p{L}\p{N}_]*$/u;
const TASH = /[\u064B-\u0670\u065F\u0640]/g;
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** 'a *b c* d' -> [['a',false],['b',true],['c',true],['d',false]] (mt.captions.parse_markup). */
export function parseMarkup(text: string): Token[] {
  const out: Token[] = [];
  let hl = false;
  for (const raw of text.split(/\s+/)) {
    if (!raw) continue;
    if (raw.startsWith('*')) hl = true;
    const tok = raw.replace(/\*/g, '');
    if (tok) out.push([tok, hl]);
    if (TAIL.test(raw)) hl = false;
  }
  return out;
}

/** Inverse of parseMarkup: parseMarkup(serializeMarkup(t)) equals t. Literal '*' cannot be expressed (Python has no escape). */
export function serializeMarkup(tokens: readonly Token[]): string {
  const ts: Token[] = tokens
    .map(([t, h]): Token => [t.replace(/\*/g, ''), h])
    .filter(([t]) => t.trim() !== '');
  const parts = ts.map(([t]) => t);
  ts.forEach(([, hl], i) => {
    if (!hl) return;
    if (!ts[i - 1]?.[1]) parts[i] = '*' + parts[i];
    if (!ts[i + 1]?.[1]) parts[i] += '*';
  });
  return parts.join(' ');
}

export function toggleHighlight(text: string, index: number): string {
  const toks = parseMarkup(text);
  const tk = toks[index];
  if (!tk) return text;
  tk[1] = !tk[1];
  return serializeMarkup(toks);
}

export function normTok(s: string): string {
  const r = s
    .replace(TASH, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
  return r.replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase();
}

export function splitKeywords(s?: string): string[] {
  return (s ?? '')
    .split(/[,،;]/)
    .map((k) => k.trim())
    .filter(Boolean);
}

export function kwSequences(keywords: readonly string[]): string[][] {
  return keywords
    .map((k) => k.split(/\s+/).map(normTok).filter(Boolean))
    .filter((p) => p.length > 0);
}

export function findSequences(
  norm: readonly string[],
  seqs: readonly string[][],
): [number, number][] {
  const hits: [number, number][] = [];
  for (const seq of seqs) {
    const n = seq.length;
    for (let i = 0; i + n <= norm.length; i++) {
      if (seq.every((x, j) => norm[i + j] === x)) hits.push([i, n]);
    }
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export function applyKeywords(tokens: readonly Token[], seqs: readonly string[][]): Token[] {
  const norm = tokens.map(([t]) => normTok(t));
  const out = tokens.map(([t, h]): Token => [t, h]);
  for (const [i, n] of findSequences(norm, seqs)) {
    for (let j = i; j < i + n; j++) {
      const tk = out[j];
      if (tk) tk[1] = true;
    }
  }
  return out;
}

/** Direction for the preview. The browser does the bidi shaping itself; Python goes through mt.fonts. */
export const isRtlText = (s: string): boolean => RTL_RE.test(s);
