// AI tools model (P34): capability gating, and where each tool's result lands in the job.
import { describe, expect, it } from 'vitest';
import {
  AI_TOOLS,
  applyCuts,
  applyReframe,
  applyTool,
  applyZoom,
  canRun,
  capabilitiesFrom,
  currentCuts,
  mergeZoomIntoPath,
  summarise,
} from './tools';

describe('capabilities and gating', () => {
  it('reads the engine signals', () => {
    expect(capabilitiesFrom({ ai_installed: true, detector: 'opencv-haar' })).toEqual({ whisper: true, opencv: true });
    expect(capabilitiesFrom({ ai_installed: false, detector: 'none' })).toEqual({ whisper: false, opencv: false });
    expect(capabilitiesFrom({})).toEqual({ whisper: false, opencv: false });
  });

  it('gates the tools that need an optional dependency', () => {
    const none = capabilitiesFrom({});
    expect(canRun('captions', none)).toEqual({ ok: false, reason: 'ai.needsWhisper' });
    expect(canRun('reframe', none)).toEqual({ ok: false, reason: 'ai.needsOpenCv' });
    expect(canRun('cuts', none)).toEqual({ ok: true });
    expect(canRun('zoom', none)).toEqual({ ok: true });
    const all = capabilitiesFrom({ ai_installed: true, detector: 'opencv-haar' });
    expect(AI_TOOLS.every((t) => canRun(t.id, all).ok)).toBe(true);
  });
});

describe('summaries', () => {
  it('describes each result for the review step', () => {
    expect(summarise('captions', { n_words: 12, language: 'ar', model: 'base' }).count).toBe(12);
    expect(summarise('cuts', { cuts: [{ start: 0, end: 1 }], summary: { removed: 1.5 } }).rows[0]).toBe('1 suggestions');
    expect(summarise('reframe', { keyframes: [1, 2], hits: 8, detector: 'opencv-haar' }).rows).toContain('8 frames tracked');
    expect(summarise('zoom', { keyframes: [1], preset: { zoom: 1.25 } }).rows[0]).toBe('1 zoom keyframes');
  });
});

describe('applying results', () => {
  it('captions write job.captions[0] like the wizard does', () => {
    const job = applyTool({}, 'captions', { srt_path: '/p/a.srt', words_path: '/p/w.json' });
    expect(job['captions']).toEqual([{ srt: '/p/a.srt', words_json: '/p/w.json', karaoke: 'highlight' }]);
  });

  it('cuts write the job EDL from the accepted ranges', () => {
    const job = applyCuts({}, [{ start: 2, end: 4 }], 10);
    expect(job['edl']).toEqual({ segments: [{ src_in: 0, src_out: 2, speed: 1 }, { src_in: 4, src_out: 10, speed: 1 }] });
    expect(currentCuts(job, 10)).toEqual([{ start: 2, end: 4 }]);
  });

  it('cuts merge with the cuts already there', () => {
    const one = applyCuts({}, [{ start: 2, end: 4 }], 10);
    const two = applyCuts(one, [{ start: 6, end: 7 }], 10);
    expect(currentCuts(two, 10)).toEqual([{ start: 2, end: 4 }, { start: 6, end: 7 }]);
  });

  it('reframe writes t4.reframe.path and keeps the existing settings', () => {
    const job = applyReframe({ t4: { reframe: { on: true, scale: 1.4 } } }, { keyframes: [{ t: 0, cx: 0.4, cy: 0.4 }] });
    const t4 = job['t4'] as Record<string, unknown>;
    expect((t4['reframe'] as Record<string, unknown>)['scale']).toBe(1.4);
    expect(((t4['reframe'] as Record<string, unknown>)['path'] as Record<string, unknown>)['keyframes']).toHaveLength(1);
  });

  it('zoom merges into the reframe path instead of replacing it', () => {
    const path = [{ t: 0, cx: 0.3, cy: 0.4 }, { t: 4, cx: 0.7, cy: 0.4 }];
    const merged = mergeZoomIntoPath(path, [{ t: 2, zoom: 1.25 }]);
    expect(merged.map((k) => k['t'])).toEqual([0, 2, 4]);
    expect(merged[1]['cx']).toBeCloseTo(0.5, 5);
    expect(merged[1]['zoom']).toBeCloseTo(1.25, 5);
    const job = applyZoom({ t4: { reframe: { on: true, path: { keyframes: path } } } },
                          { keyframes: [{ t: 2, zoom: 1.25 }] });
    const keys = (((job['t4'] as Record<string, unknown>)['reframe'] as Record<string, unknown>)['path'] as
      Record<string, unknown>)['keyframes'] as Record<string, unknown>[];
    expect(keys).toHaveLength(3);
    expect(keys[1]['zoom']).toBeCloseTo(1.25, 5);
  });

  it('an empty result leaves the job untouched', () => {
    const job = { template_id: 1 };
    expect(applyTool(job, 'reframe', { keyframes: [] })).toBe(job);
    expect(applyTool(job, 'zoom', {})).toBe(job);
  });
});
