// SRT parse/serialise and pure cue-editing helpers. Parsing mirrors mt/captions.parse_srt (Python is the reference),
// except that cues Python would silently drop are kept and reported as issues.
import { parseMarkup, serializeMarkup } from './markup';

export interface Cue {
  id: string;
  start: number;
  end: number;
  text: string;
}
export interface SrtIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  line?: number;
  cue?: string;
  other?: string;
}
export interface ParseResult {
  cues: Cue[];
  issues: SrtIssue[];
}
export interface EditResult {
  cues: Cue[];
  error?: string;
  id?: string;
}

export const TIME_RE = /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/;
const LOOSE_TIME = /-->|\d:\d.*[-–—]>/;
const TAGS = /<[^>]+>|\{[^}]*\}/g;

let seq = 0;
export const newCueId = (): string => `cue-${++seq}`;

const ts = (h: string, m: string, s: string, ms: string): number =>
  Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0').slice(0, 3)) / 1000;

const byTime = (a: Cue, b: Cue): number =>
  a.start - b.start || a.end - b.end || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0);

const err = (code: string, message: string, extra: Partial<SrtIssue> = {}): SrtIssue => ({
  code,
  severity: 'error',
  message,
  ...extra,
});

export function parseSrt(input: string): ParseResult {
  const raw = input
    .replace(/\ufeff/g, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  const lines = raw === '' ? [] : raw.split('\n');
  const tis: number[] = [];
  lines.forEach((l, i) => {
    if (TIME_RE.test(l)) tis.push(i);
  });
  const isTime = new Set(tis);
  const first = tis[0] ?? lines.length;
  const issues: SrtIssue[] = [];
  lines.forEach((l, i) => {
    const s = l.trim();
    if (!s || isTime.has(i)) return;
    if (LOOSE_TIME.test(s)) {
      issues.push(
        err(
          'malformed-timestamp',
          `Line ${i + 1}: malformed timestamp "${s}" (expected HH:MM:SS,mmm --> HH:MM:SS,mmm)`,
          { line: i + 1, severity: i < first ? 'error' : 'warning' },
        ),
      );
    } else if (tis.length && i < first && !/^\d+$/.test(s)) {
      issues.push(
        err('orphan-text', `Line ${i + 1}: text before the first cue was ignored: "${s}"`, {
          line: i + 1,
        }),
      );
    }
  });
  if (!tis.length && raw !== '') {
    issues.push(err('no-cues', 'No cues found: expected lines like HH:MM:SS,mmm --> HH:MM:SS,mmm'));
  }
  const cues: Cue[] = [];
  tis.forEach((ti, n) => {
    const next = tis[n + 1];
    let body = lines.slice(ti + 1, next ?? lines.length);
    const tail = body[body.length - 1] ?? '';
    if (
      next !== undefined &&
      body.length &&
      /^\d+$/.test(tail.trim()) &&
      (body.length === 1 || !(body[body.length - 2] ?? '').trim())
    ) {
      body = body.slice(0, -1); // the next cue's index number
    }
    const m = TIME_RE.exec(lines[ti] ?? '');
    if (!m) return;
    const g = (k: number): string => m[k] ?? '0';
    const text = body
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ')
      .replace(TAGS, '')
      .trim();
    cues.push({
      id: newCueId(),
      start: ts(g(1), g(2), g(3), g(4)),
      end: ts(g(5), g(6), g(7), g(8)),
      text,
    });
  });
  cues.sort(byTime);
  return { cues, issues: [...issues, ...validateCues(cues)] };
}

export function formatTimestamp(sec: number): string {
  const t = Number.isFinite(sec) ? Math.max(0, Math.round(sec * 1000)) : 0;
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)},${p(t % 1000, 3)}`;
}

/** 'H:MM:SS,mmm' (or '.') or plain seconds -> seconds; null when it is neither. */
export function parseTimestamp(s: string): number | null {
  const v = s.trim();
  const m = /^(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/.exec(v);
  if (m) return ts(m[1] ?? '0', m[2] ?? '0', m[3] ?? '0', m[4] ?? '0');
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
}

export function serializeSrt(cues: readonly Cue[]): string {
  return [...cues]
    .sort(byTime)
    .map(
      (c, i) =>
        `${i + 1}\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text.replace(/\s*\n\s*/g, ' ').trim()}\n`,
    )
    .join('\n');
}

/** UTF-16 (BOM) / UTF-8 / Windows-1256 fallback, like parse_srt's encoding ladder. */
export function decodeSrtBytes(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1256').decode(b);
  }
}

export function validateCues(cues: readonly Cue[]): SrtIssue[] {
  const out: SrtIssue[] = [];
  const ms = (x: number): number => Math.round(x * 1000);
  const valid = (c: Cue): boolean =>
    Number.isFinite(c.start) && Number.isFinite(c.end) && ms(c.end) > ms(c.start);
  cues.forEach((c, i) => {
    const n = `Cue #${i + 1}`;
    if (!Number.isFinite(c.start) || !Number.isFinite(c.end)) {
      out.push(err('invalid-time', `${n}: invalid timestamp`, { cue: c.id }));
    } else {
      if (c.start < 0 || c.end < 0) {
        out.push(err('negative-time', `${n}: negative time`, { cue: c.id }));
      }
      if (ms(c.end) <= ms(c.start)) {
        out.push(err('invalid-duration', `${n}: end must be after start`, { cue: c.id }));
      }
    }
    if (!c.text.trim()) out.push(err('empty-text', `${n}: empty text`, { cue: c.id }));
  });
  let top: Cue | undefined;
  for (const c of cues.filter(valid).sort(byTime)) {
    if (top && ms(c.start) < ms(top.end)) {
      const a = cues.indexOf(top) + 1;
      const b = cues.indexOf(c) + 1;
      out.push(
        err('overlap', `Cue #${b} starts before cue #${a} ends`, { cue: c.id, other: top.id }),
      );
    }
    if (!top || ms(c.end) > ms(top.end)) top = c;
  }
  return out;
}

export function updateCue(
  cues: readonly Cue[],
  id: string,
  patch: Partial<Pick<Cue, 'start' | 'end' | 'text'>>,
): Cue[] {
  return cues.map((c) => (c.id === id ? { ...c, ...patch } : c));
}

export function addCue(cues: readonly Cue[], afterId?: string): EditResult {
  let i = afterId ? cues.findIndex((c) => c.id === afterId) : -1;
  if (i < 0) i = cues.length - 1;
  const ref = cues[i];
  const start = ref && Number.isFinite(ref.end) ? ref.end : 0;
  const cue: Cue = { id: newCueId(), start, end: start + 2, text: '' };
  return { cues: [...cues.slice(0, i + 1), cue, ...cues.slice(i + 1)], id: cue.id };
}

export const deleteCue = (cues: readonly Cue[], id: string): Cue[] =>
  cues.filter((c) => c.id !== id);

/** Split at time `at` (default: middle). The first half keeps the id. Words are split proportionally to the time. */
export function splitCue(cues: readonly Cue[], id: string, at?: number): EditResult {
  const i = cues.findIndex((c) => c.id === id);
  const c = cues[i];
  if (!c) return { cues: [...cues], error: 'not-found' };
  const t = at ?? (c.start + c.end) / 2;
  if (!(t > c.start && t < c.end)) return { cues: [...cues], error: 'split-bounds' };
  const toks = parseMarkup(c.text);
  const k = Math.round((toks.length * (t - c.start)) / (c.end - c.start));
  if (k < 1 || k >= toks.length) return { cues: [...cues], error: 'split-text' };
  const first: Cue = { ...c, end: t, text: serializeMarkup(toks.slice(0, k)) };
  const second: Cue = {
    id: newCueId(),
    start: t,
    end: c.end,
    text: serializeMarkup(toks.slice(k)),
  };
  return { cues: [...cues.slice(0, i), first, second, ...cues.slice(i + 1)], id: second.id };
}

/** Merge any two cues (adjacent or not); the merged cue takes the earlier list position and id. */
export function mergeCues(cues: readonly Cue[], idA: string, idB: string): EditResult {
  const ia = cues.findIndex((c) => c.id === idA);
  const ib = cues.findIndex((c) => c.id === idB);
  const a = cues[Math.min(ia, ib)];
  const b = cues[Math.max(ia, ib)];
  if (ia < 0 || ib < 0 || ia === ib || !a || !b) return { cues: [...cues], error: 'merge-select' };
  const merged: Cue = {
    ...a,
    start: Math.min(a.start, b.start),
    end: Math.max(a.end, b.end),
    text: serializeMarkup([...parseMarkup(a.text), ...parseMarkup(b.text)]),
  };
  return {
    cues: cues.flatMap((c) => (c === a ? [merged] : c === b ? [] : [c])),
    id: a.id,
  };
}
