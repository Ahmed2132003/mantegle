import { mapProjectBroll } from '../../shared/projectBroll';
// B-roll panel model (P36): suggestions from the engine, insertion into the job, attribution export, offline state.
// Pure: no React, no RPC. Insertion is expressed as the job value to write, so the panel does it in one undoable edit.
type Obj = Record<string, unknown>;

export interface BrollCandidate {
  id: string;
  thumb: string;
  preview_url: string;
  license: string;
  duration: number | null;
  source: string;
  credit: string;
}
export interface BrollSuggestion {
  start: number;
  end: number;
  query: string;
  candidates: BrollCandidate[];
}

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The engine's suggest_broll result -> the rows the panel lists (junk entries dropped). */
export function parseSuggestions(result: unknown): BrollSuggestion[] {
  const list = obj(result)['suggestions'];
  if (!Array.isArray(list)) return [];
  const out: BrollSuggestion[] = [];
  for (const row of list) {
    const r = obj(row);
    const start = num(r['start']);
    const end = num(r['end']);
    if (start === null || end === null || end <= start) continue;
    const cands: BrollCandidate[] = [];
    for (const c of Array.isArray(r['candidates']) ? r['candidates'] : []) {
      const o = obj(c);
      if (typeof o['preview_url'] !== 'string' || o['preview_url'] === '') continue;
      cands.push({
        id: String(o['id'] ?? ''),
        thumb: typeof o['thumb'] === 'string' ? o['thumb'] : '',
        preview_url: o['preview_url'],
        license: typeof o['license'] === 'string' ? o['license'] : '',
        duration: num(o['duration']),
        source: typeof o['source'] === 'string' ? o['source'] : '',
        credit: typeof o['credit'] === 'string' ? o['credit'] : '',
      });
    }
    out.push({ start, end, query: typeof r['query'] === 'string' ? r['query'] : '', candidates: cands });
  }
  return out;
}

/** What a b-roll insert needs: when it plays and how long it holds. */
export interface InsertOptions {
  start: number;
  hold: number;
  /** Source position inside the clip (0 = from its start). */
  segStart?: number;
  /** Card slot for a card insert (1-based). */
  slot?: number;
}

const isT4 = (job: Obj): boolean => Number(job['template_id']) === 5;

/** Inserts the candidate as the T4 b-roll module. Keeps every other t4.broll setting the project already had. */
export function insertAsBroll(job: Obj, cand: BrollCandidate, o: InsertOptions): Obj {
  const t4 = obj(job['t4']);
  const broll = obj(t4['broll']);
  const start = Math.max(0, o.start);
  return {
    ...job,
    t4: {
      ...t4,
      broll: {
        ...broll,
        on: true,
        media: cand.preview_url,
        start: Math.round(start * 1000) / 1000,
        hold: Math.round(Math.max(0.2, o.hold) * 1000) / 1000,
        seg_start: Math.round(Math.max(0, o.segStart ?? 0) * 1000) / 1000,
        anim: typeof broll['anim'] === 'string' ? broll['anim'] : 'fade',
      },
    },
  };
}

/** Inserts the candidate as a floating card: job.cards for T2/T3, t4.cards.cards for T4. */
export function insertAsCard(job: Obj, cand: BrollCandidate, o: InsertOptions): Obj {
  const entry = {
    media: cand.preview_url,
    start: Math.round(Math.max(0, o.start) * 1000) / 1000,
    hold: Math.round(Math.max(0.2, o.hold) * 1000) / 1000,
    slot: Math.max(1, Math.round(o.slot ?? 1)),
    label: cand.credit || cand.id,
  };
  if (isT4(job)) {
    const t4 = obj(job['t4']);
    const cards = obj(t4['cards']);
    const list = Array.isArray(cards['cards']) ? (cards['cards'] as unknown[]) : [];
    return { ...job, t4: { ...t4, cards: { ...cards, on: true, cards: [...list, entry] } } };
  }
  const template = Number(job.template_id);
  if (template === 2 || template === 3) {
    const key = `t${template}`;
    const config = obj(job[key]);
    const list = Array.isArray(config.cards) ? config.cards : [];
    return { ...job, [key]: { ...config, cards: [...list, entry], cards_on: true } };
  }
  const list = Array.isArray(job['cards']) ? (job['cards'] as unknown[]) : [];
  return { ...job, cards: [...list, entry], cards_on: true };
}

/** The insert the panel offers for a job: the T4 b-roll module on T4, a card everywhere else. */
export function defaultInsert(job: Obj): 'broll' | 'card' {
  return isT4(job) ? 'broll' : 'card';
}

export function insertCandidate(
  job: Obj,
  cand: BrollCandidate,
  o: InsertOptions,
  kind: 'broll' | 'card' = defaultInsert(job),
): Obj {
  return kind === 'broll' ? insertAsBroll(job, cand, o) : insertAsCard(job, cand, o);
}

/** One attribution row per inserted clip: the record a published video has to carry. */
export interface AttributionRecord {
  file: string;
  id: string;
  source: string;
  license: string;
  credit: string;
  url: string;
}

export function attributionOf(cand: BrollCandidate, file = ''): AttributionRecord {
  return { file: file || cand.preview_url, id: cand.id, source: cand.source, license: cand.license,
           credit: cand.credit, url: cand.preview_url };
}

/** CSV export (RFC 4180 quoting), header included, stable column order. */
export function attributionCsv(records: readonly AttributionRecord[]): string {
  const esc = (value: string): string => {
    const v = /^[\t\r\n ]*[=+@-]/.test(value) ? "'" + value : value;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  const head = ['file', 'id', 'source', 'license', 'credit', 'url'];
  const rows = records.map((r) => [r.file, r.id, r.source, r.license, r.credit, r.url].map(esc).join(','));
  return [head.join(','), ...rows].join('\n') + '\n';
}

/** Markdown export, for pasting into a description. */
export function attributionMarkdown(records: readonly AttributionRecord[]): string {
  if (records.length === 0) return '';
  return records
    .map((r) => `- ${r.credit || r.id} (${r.license || 'unknown license'}) - ${r.url}`)
    .join('\n') + '\n';
}

export const PEXELS_KEY_STORAGE = 'mantegle.pexelsKey';

/** Where the panel keeps the Pexels key: the app's own localStorage, never the project or the repo. */
export function readPexelsKey(): string {
  try {
    return window.localStorage.getItem(PEXELS_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}
export function writePexelsKey(key: string): void {
  try {
    if (key.trim() === '') window.localStorage.removeItem(PEXELS_KEY_STORAGE);
    else window.localStorage.setItem(PEXELS_KEY_STORAGE, key.trim());
  } catch {
    // a blocked localStorage just means the key is not remembered
  }
}

export interface ProviderSpec {
  kind: 'local' | 'pexels';
  root?: string;
  key_file?: string;
  api_key?: string;
}

/** The provider the panel asks the engine for: Pexels with the stored key, else the local folder, else offline. */
export function providerFor(key: string, localRoot: string | null): ProviderSpec | null {
  if (key.trim() !== '') return { kind: 'pexels', api_key: key.trim() };
  if (localRoot) return { kind: 'local', root: localRoot };
  return null;
}

export type OfflineReason = 'noProvider' | 'noKey' | 'engineDown' | null;

/** The offline state the panel shows instead of an empty list. */
export function offlineReason(spec: ProviderSpec | null, engineAvailable: boolean): OfflineReason {
  if (!engineAvailable) return 'engineDown';
  if (!spec) return 'noProvider';
  if (spec.kind === 'pexels' && !spec.api_key && !spec.key_file) return 'noKey';
  return null;
}

export function formatTime(t: number): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}

export function projectAttribution(job: Obj | null): AttributionRecord[] {
  if (!job || !Array.isArray(job.broll_attribution)) return [];
  const used = new Set<string>();
  mapProjectBroll(job, (path) => { used.add(path); return path; });
  return job.broll_attribution.flatMap((row: unknown) => {
    const r = obj(row);
    return typeof r.file === 'string' && used.has(r.file)
      && ['id', 'source', 'license', 'credit', 'url'].every((k) => typeof r[k] === 'string')
      ? [r as unknown as AttributionRecord] : [];
  });
}
