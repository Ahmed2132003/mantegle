// Audio panel model (P34): the project's cfg["audio"] as typed state, and the edits the panel makes.
// Mirrors the engine's normaliser (mt/audio_graph.py): junk falls back to the defaults, and "off" means the key is
// removed from the job so the render is exactly what it was before P33.
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';

type Obj = Record<string, unknown>;

export interface LoudnormCfg {
  on: boolean;
  target_lufs: number;
  true_peak: number;
  lra: number;
  two_pass: boolean;
}
export interface DenoiseCfg {
  on: boolean;
  mode: 'afftdn' | 'arnndn';
  nr: number;
  model: string | null;
}
export interface MusicCfg {
  path: string | null;
  gain_db: number;
  ducking: { on: boolean; threshold: number; ratio: number; attack: number; release: number };
}
export interface SfxItem {
  t: number;
  file: string;
  gain_db: number;
}
export interface AudioCfg {
  on: boolean;
  loudnorm: LoudnormCfg;
  denoise: DenoiseCfg;
  voice: { preset: VoicePreset };
  music: MusicCfg;
  automation: { t: number; gain_db: number }[];
  sfx: { dir: string | null; items: SfxItem[] };
  output: { codec: string; bitrate: string; rate: number };
}
export type VoicePreset = 'off' | 'clean' | 'podcast' | 'bright';

export const VOICE_PRESETS: readonly VoicePreset[] = ['off', 'clean', 'podcast', 'bright'];
export const LOUDNORM_TARGETS = [-14, -16, -18, -20] as const;

export const AUDIO_DEFAULTS: AudioCfg = {
  on: false,
  loudnorm: { on: true, target_lufs: -14, true_peak: -1.5, lra: 11, two_pass: false },
  denoise: { on: false, mode: 'afftdn', nr: 12, model: null },
  voice: { preset: 'off' },
  music: { path: null, gain_db: -18, ducking: { on: true, threshold: 0.02, ratio: 8, attack: 20, release: 400 } },
  automation: [],
  sfx: { dir: null, items: [] },
  output: { codec: 'aac', bitrate: '192k', rate: 48000 },
};

const num = (v: unknown, lo: number, hi: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
const bool = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt);
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});

/** The job's audio cfg, normalised. Junk, absent or off all come back with `on: false`. */
export function readAudio(job: Obj | null | undefined): AudioCfg {
  const raw = obj(job?.['audio']);
  const ln = obj(raw['loudnorm']);
  const dn = obj(raw['denoise']);
  const mu = obj(raw['music']);
  const dk = obj(mu['ducking']);
  const sfx = obj(raw['sfx']);
  const out = obj(raw['output']);
  const preset = String(obj(raw['voice'])['preset'] ?? 'off');
  const items = Array.isArray(sfx['items']) ? sfx['items'] : [];
  return {
    on: bool(raw['on'], false),
    loudnorm: {
      on: bool(ln['on'], true),
      target_lufs: num(ln['target_lufs'], -70, -5, -14),
      true_peak: num(ln['true_peak'], -9, 0, -1.5),
      lra: num(ln['lra'], 1, 50, 11),
      two_pass: bool(ln['two_pass'], false),
    },
    denoise: {
      on: bool(dn['on'], false),
      mode: dn['mode'] === 'arnndn' ? 'arnndn' : 'afftdn',
      nr: num(dn['nr'], 0, 97, 12),
      model: typeof dn['model'] === 'string' && dn['model'] !== '' ? dn['model'] : null,
    },
    voice: { preset: (VOICE_PRESETS as readonly string[]).includes(preset) ? (preset as VoicePreset) : 'off' },
    music: {
      path: typeof mu['path'] === 'string' && mu['path'] !== '' ? mu['path'] : null,
      gain_db: num(mu['gain_db'], -60, 12, -18),
      ducking: {
        on: bool(dk['on'], true),
        threshold: num(dk['threshold'], 0.000976563, 1, 0.02),
        ratio: num(dk['ratio'], 1, 20, 8),
        attack: num(dk['attack'], 0.01, 2000, 20),
        release: num(dk['release'], 0.01, 9000, 400),
      },
    },
    automation: (Array.isArray(raw['automation']) ? raw['automation'] : [])
      .map((p) => obj(p))
      .filter((p) => typeof p['t'] === 'number' && typeof p['gain_db'] === 'number')
      .map((p) => ({ t: p['t'] as number, gain_db: p['gain_db'] as number }))
      .sort((a, b) => a.t - b.t),
    sfx: {
      dir: typeof sfx['dir'] === 'string' && sfx['dir'] !== '' ? sfx['dir'] : null,
      items: (Array.isArray(items) ? items : [])
        .map((it) => obj(it))
        .filter((it) => typeof it['file'] === 'string' && it['file'] !== '')
        .map((it) => ({ t: num(it['t'], 0, Number.MAX_SAFE_INTEGER, 0), file: it['file'] as string,
                        gain_db: num(it['gain_db'], -60, 24, -6) }))
        .sort((a, b) => a.t - b.t),
    },
    output: {
      codec: typeof out['codec'] === 'string' ? out['codec'] : 'aac',
      bitrate: typeof out['bitrate'] === 'string' ? out['bitrate'] : '192k',
      rate: num(out['rate'], 8000, 192000, 48000),
    },
  };
}

/** What the panel writes into the job: the cfg when it is on, undefined (delete the key) when it is off. */
export function audioValue(cfg: AudioCfg): AudioCfg | undefined {
  if (!cfg.on) return undefined;
  const copy: AudioCfg = JSON.parse(JSON.stringify(cfg));
  delete (copy as unknown as Obj)['on'];
  return { ...copy, on: true };
}

/** Applies a patch to the job's audio cfg in ONE undoable step. */
export function patchAudio(job: Obj, patch: (cfg: AudioCfg) => AudioCfg): Obj | undefined {
  const next = patch(readAudio(job));
  const value = audioValue(next);
  return value as unknown as Obj | undefined;
}

/** A tiny level model for the panel's meters: one row per bus, with its gain in dB. */
export interface LevelRow {
  id: 'voice' | 'music' | 'sfx';
  label: string;
  gainDb: number;
  on: boolean;
}
export function levelRows(cfg: AudioCfg): LevelRow[] {
  const rows: LevelRow[] = [{ id: 'voice', label: 'voice', gainDb: 0, on: true }];
  if (cfg.music.path) {
    rows.push({ id: 'music', label: 'music', gainDb: cfg.music.gain_db, on: true });
  }
  if (cfg.sfx.items.length > 0) {
    const mean = cfg.sfx.items.reduce((s, it) => s + it.gain_db, 0) / cfg.sfx.items.length;
    rows.push({ id: 'sfx', label: 'sfx', gainDb: Math.round(mean * 10) / 10, on: true });
  }
  return rows;
}

/** The panel's one-line summary of what the chain will do. */
export function audioSummary(cfg: AudioCfg): string {
  if (!cfg.on) return 'off';
  const parts: string[] = [];
  if (cfg.loudnorm.on) parts.push(`loudnorm ${cfg.loudnorm.target_lufs} LUFS`);
  if (cfg.denoise.on) parts.push(cfg.denoise.mode === 'arnndn' && cfg.denoise.model ? 'arnndn' : 'afftdn');
  if (cfg.voice.preset !== 'off') parts.push(cfg.voice.preset);
  if (cfg.music.path) parts.push(cfg.music.ducking.on ? 'music + ducking' : 'music');
  if (cfg.sfx.items.length > 0) parts.push(`${cfg.sfx.items.length} sfx`);
  return parts.length > 0 ? parts.join(', ') : 'on (nothing set)';
}

/** Sets job.audio from a cfg: the value when on, the key removed when off. Mutates an immer draft. */
export function writeAudio(draft: Draft<ProjectData>, cfg: AudioCfg): void {
  const value = audioValue(cfg);
  if (value) draft.job['audio'] = value as unknown as Obj;
  else delete draft.job['audio'];
}
