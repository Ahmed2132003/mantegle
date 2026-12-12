// Audio panel model (P34): reading cfg["audio"], the off switch, and the edits the panel makes.
import { describe, expect, it } from 'vitest';
import {
  AUDIO_DEFAULTS,
  audioSummary,
  audioValue,
  levelRows,
  patchAudio,
  readAudio,
  writeAudio,
} from './audioModel';
import { produce } from 'immer';
import type { ProjectData } from '../../shared/ipc';

describe('readAudio', () => {
  it('is off with the defaults when the job has no audio', () => {
    const cfg = readAudio({});
    expect(cfg.on).toBe(false);
    expect(cfg.loudnorm.target_lufs).toBe(-14);
    expect(cfg.voice.preset).toBe('off');
    expect(cfg.music.ducking.threshold).toBeCloseTo(0.02, 5);
  });

  it('clamps and repairs junk instead of failing', () => {
    const cfg = readAudio({
      audio: { on: true, loudnorm: { target_lufs: -200, lra: 999 }, music: { gain_db: -500, ducking: { ratio: 99 } },
               voice: { preset: 'nonsense' }, automation: [{ t: 'x' }, { t: 2, gain_db: -3 }] },
    });
    expect(cfg.on).toBe(true);
    expect(cfg.loudnorm.target_lufs).toBe(-70);
    expect(cfg.loudnorm.lra).toBe(50);
    expect(cfg.music.gain_db).toBe(-60);
    expect(cfg.music.ducking.ratio).toBe(20);
    expect(cfg.voice.preset).toBe('off');
    expect(cfg.automation).toEqual([{ t: 2, gain_db: -3 }]);
  });

  it('reads a real cfg through', () => {
    const cfg = readAudio({
      audio: { on: true, music: { path: 'm.mp3', gain_db: -12, ducking: { on: false } },
               voice: { preset: 'podcast' }, denoise: { on: true, mode: 'arnndn', model: 'x.rnnn' },
               sfx: { dir: 'sfx', items: [{ t: 1, file: 'a.wav' }] } },
    });
    expect(cfg.music.path).toBe('m.mp3');
    expect(cfg.music.ducking.on).toBe(false);
    expect(cfg.voice.preset).toBe('podcast');
    expect(cfg.denoise.mode).toBe('arnndn');
    expect(cfg.sfx.items).toEqual([{ t: 1, file: 'a.wav', gain_db: -6 }]);
  });
});

describe('audioValue / writeAudio', () => {
  it('returns undefined (key removed) when the chain is off', () => {
    expect(audioValue({ ...AUDIO_DEFAULTS, on: false })).toBeUndefined();
  });

  it('keeps the cfg when it is on', () => {
    const v = audioValue({ ...AUDIO_DEFAULTS, on: true });
    expect(v?.on).toBe(true);
    expect(v?.loudnorm.target_lufs).toBe(-14);
  });

  it('writes and deletes job.audio in one edit', () => {
    const start: ProjectData = { version: 1, job: {}, ui: {}, media: [] };
    const on = produce(start, (d) => writeAudio(d, { ...AUDIO_DEFAULTS, on: true }));
    expect(on.job['audio']).toBeTruthy();
    const off = produce(on, (d) => writeAudio(d, { ...AUDIO_DEFAULTS, on: false }));
    expect(off.job['audio']).toBeUndefined();
  });
});

describe('patchAudio', () => {
  it('applies a patch to the current cfg', () => {
    const job = { audio: { on: true, loudnorm: { target_lufs: -16 } } };
    const next = patchAudio(job, (cfg) => ({ ...cfg, voice: { preset: 'clean' } }));
    expect((next as Record<string, unknown>)['voice']).toEqual({ preset: 'clean' });
    expect(((next as Record<string, unknown>)['loudnorm'] as Record<string, unknown>)['target_lufs']).toBe(-16);
  });
});

describe('levels and summary', () => {
  it('lists the buses that are actually used', () => {
    const cfg = readAudio({ audio: { on: true, music: { path: 'm.mp3', gain_db: -12 } } });
    const rows = levelRows(cfg);
    expect(rows.map((r) => r.id)).toEqual(['voice', 'music']);
    expect(rows[1].gainDb).toBe(-12);
  });

  it('summarises the chain', () => {
    const cfg = readAudio({ audio: { on: true, music: { path: 'm.mp3' }, voice: { preset: 'podcast' },
                                     sfx: { items: [{ t: 0, file: 'a.wav' }] } } });
    expect(audioSummary(cfg)).toBe('loudnorm -14 LUFS, podcast, music + ducking, 1 sfx');
    expect(audioSummary(readAudio({}))).toBe('off');
  });
});
