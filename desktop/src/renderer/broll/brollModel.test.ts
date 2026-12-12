// B-roll panel model (P36): insertion into the job, attribution export, offline state.
import { describe, expect, it } from 'vitest';
import {
  attributionCsv,
  attributionMarkdown,
  attributionOf,
  defaultInsert,
  insertAsBroll,
  insertAsCard,
  insertCandidate,
  offlineReason,
  parseSuggestions,
  providerFor,
  projectAttribution,
} from './brollModel';
import type { BrollCandidate } from './brollModel';

const CAND: BrollCandidate = {
  id: '111', thumb: 'https://img/111.jpg', preview_url: 'https://cdn/111.mp4', license: 'Pexels License',
  duration: 12, source: 'pexels', credit: 'Ali',
};

describe('parseSuggestions', () => {
  it('keeps the rows and the candidates with their license', () => {
    const rows = parseSuggestions({
      suggestions: [
        { start: 0, end: 2, query: 'laptop fast', candidates: [CAND, { preview_url: '' }] },
        { start: 3, end: 3, query: 'bad' },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].candidates).toHaveLength(1);
    expect(rows[0].candidates[0].license).toBe('Pexels License');
  });

  it('tolerates a junk result', () => {
    expect(parseSuggestions(null)).toEqual([]);
    expect(parseSuggestions({ suggestions: 'nope' })).toEqual([]);
  });
});

describe('insertion', () => {
  it('T4 writes the b-roll module and keeps the other t4.broll settings', () => {
    const job = insertAsBroll({ template_id: 5, t4: { broll: { anim: 'wipe', angle: 30 } } }, CAND,
                              { start: 2.5, hold: 1.5, segStart: 1 });
    const broll = (job['t4'] as Record<string, unknown>)['broll'] as Record<string, unknown>;
    expect(broll['on']).toBe(true);
    expect(broll['media']).toBe('https://cdn/111.mp4');
    expect(broll['start']).toBe(2.5);
    expect(broll['hold']).toBe(1.5);
    expect(broll['seg_start']).toBe(1);
    expect(broll['anim']).toBe('wipe');
    expect(broll['angle']).toBe(30);
  });

  it('a card appends to its template namespace on T2/T3 and turns cards on', () => {
    const job = insertAsCard({ template_id: 3, t3: { cards: [{ media: 'a.png', start: 0, hold: 1, slot: 1 }] } }, CAND,
                             { start: 4, hold: 2, slot: 2 });
    const t3 = job.t3 as Record<string, unknown>;
    const cards = t3.cards as Record<string, unknown>[];
    expect(cards).toHaveLength(2);
    expect(cards[1]).toMatchObject({ media: 'https://cdn/111.mp4', start: 4, hold: 2, slot: 2, label: 'Ali' });
    expect(t3.cards_on).toBe(true);
  });

  it('a card on T4 goes into t4.cards.cards', () => {
    const job = insertAsCard({ template_id: 5, t4: { cards: { cards: [] } } }, CAND, { start: 1, hold: 1 });
    const cards = ((job['t4'] as Record<string, unknown>)['cards'] as Record<string, unknown>)['cards'] as unknown[];
    expect(cards).toHaveLength(1);
  });

  it('defaults to the module on T4 and a card elsewhere', () => {
    expect(defaultInsert({ template_id: 5 })).toBe('broll');
    expect(defaultInsert({ template_id: 1 })).toBe('card');
    const job = insertCandidate({ template_id: 1 }, CAND, { start: 0, hold: 1 });
    expect(job['cards']).toHaveLength(1);
  });
});

describe('attribution', () => {
  const rec = attributionOf(CAND);

  it('exports CSV with a header and quoted commas', () => {
    const csv = attributionCsv([rec, { ...rec, credit: 'Ali, Jr' }]);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('file,id,source,license,credit,url');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('"Ali, Jr"');
  });

  it('exports markdown with the license', () => {
    expect(attributionMarkdown([rec])).toBe('- Ali (Pexels License) - https://cdn/111.mp4\n');
    expect(attributionMarkdown([])).toBe('');
  });
});

describe('provider and offline state', () => {
  it('prefers the key, falls back to a local folder, else nothing', () => {
    expect(providerFor('k', '/broll')).toEqual({ kind: 'pexels', api_key: 'k' });
    expect(providerFor('', '/broll')).toEqual({ kind: 'local', root: '/broll' });
    expect(providerFor('  ', null)).toBeNull();
  });

  it('says why it is offline', () => {
    expect(offlineReason(null, true)).toBe('noProvider');
    expect(offlineReason({ kind: 'pexels' }, true)).toBe('noKey');
    expect(offlineReason({ kind: 'local', root: '/b' }, false)).toBe('engineDown');
    expect(offlineReason({ kind: 'local', root: '/b' }, true)).toBeNull();
  });
});


it('b-roll attribution follows the actual project asset references', () => {
  const file = 'broll/00000000-0000-4000-8000-000000000000.mp4';
  const r = attributionOf(CAND, file);
  const inserted = insertAsCard({ template_id: 2 }, { ...CAND, preview_url: file }, { start: 1, hold: 2 });
  expect(projectAttribution({ ...inserted, broll_attribution: [r] })).toEqual([r]);
  expect(projectAttribution({ ...inserted, t2: {}, broll_attribution: [r] })).toEqual([]);
});
