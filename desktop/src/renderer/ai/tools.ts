// AI tools model (P34): what each tool needs, whether this machine can run it, and how its result lands in the job.
// Pure: no React, no RPC. The panel owns the calls; everything here is testable on its own.
import { addRemovals, edlValue, readSegments, segmentsToRemovals } from '../transcript/edlEdit';
import type { EdlSegment, Removal } from '../transcript/edlEdit';

type Obj = Record<string, unknown>;

export type AiToolId = 'captions' | 'cuts' | 'reframe' | 'zoom';

/** The optional dependency a tool needs; null = always available. */
export type Capability = 'whisper' | 'opencv' | null;

export interface AiToolSpec {
  id: AiToolId;
  /** The engine method the panel calls. */
  rpc: 'transcribe' | 'suggest_cuts' | 'track_reframe' | 'suggest_zoom';
  needs: Capability;
  /** Writes into the project only after the user reviews the result. */
  review: 'apply' | 'accept';
}

export const AI_TOOLS: readonly AiToolSpec[] = [
  { id: 'captions', rpc: 'transcribe', needs: 'whisper', review: 'apply' },
  { id: 'cuts', rpc: 'suggest_cuts', needs: null, review: 'accept' },
  { id: 'reframe', rpc: 'track_reframe', needs: 'opencv', review: 'apply' },
  { id: 'zoom', rpc: 'suggest_zoom', needs: null, review: 'apply' },
];

export interface Capabilities {
  whisper: boolean;
  opencv: boolean;
}

/** From what the engine reports: hello's capabilities / list_models.ai_installed, and track_reframe's detector. */
export function capabilitiesFrom(input: { ai_installed?: boolean; detector?: string | null }): Capabilities {
  return {
    whisper: input.ai_installed === true,
    opencv: typeof input.detector === 'string' && input.detector !== '' && input.detector !== 'none',
  };
}

export interface Gate {
  ok: boolean;
  /** i18n key of the reason it cannot run, when ok is false. */
  reason?: string;
}

/** Capability gating: a tool whose optional dependency is missing is shown but cannot be run. */
export function canRun(tool: AiToolId, caps: Capabilities): Gate {
  const spec = AI_TOOLS.find((t) => t.id === tool);
  if (!spec) return { ok: false, reason: 'ai.unknownTool' };
  if (spec.needs === 'whisper' && !caps.whisper) return { ok: false, reason: 'ai.needsWhisper' };
  if (spec.needs === 'opencv' && !caps.opencv) return { ok: false, reason: 'ai.needsOpenCv' };
  return { ok: true };
}

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});

/** A short, human row list for the review step: what the tool found, before anything is written. */
export function summarise(tool: AiToolId, result: unknown): { rows: string[]; count: number } {
  const r = obj(result);
  if (tool === 'captions') {
    const n = typeof r['n_words'] === 'number' ? r['n_words'] : 0;
    return { rows: [`${n} words`, String(r['language'] ?? ''), String(r['model'] ?? '')].filter(Boolean), count: n };
  }
  if (tool === 'cuts') {
    const cuts = Array.isArray(r['cuts']) ? r['cuts'] : [];
    const removed = typeof obj(r['summary'])['removed'] === 'number' ? (obj(r['summary'])['removed'] as number) : 0;
    return { rows: [`${cuts.length} suggestions`, `${removed.toFixed(2)} s to remove`], count: cuts.length };
  }
  if (tool === 'reframe') {
    const keys = Array.isArray(r['keyframes']) ? r['keyframes'] : [];
    const hits = typeof r['hits'] === 'number' ? r['hits'] : 0;
    return { rows: [`${keys.length} keyframes`, `${hits} frames tracked`, String(r['detector'] ?? '')].filter(Boolean),
             count: keys.length };
  }
  const keys = Array.isArray(r['keyframes']) ? r['keyframes'] : [];
  return { rows: [`${keys.length} zoom keyframes`, String(obj(r['preset'])['zoom'] ?? '')].filter(Boolean),
           count: keys.length };
}

/** captions: writes job.captions[0] (srt + words_json), the same shape P26's wizard writes. */
export function applyCaptions(job: Obj, result: unknown, style: 'srt' | 'words' = 'words'): Obj {
  const r = obj(result);
  const next: Obj = { ...job };
  const caps = Array.isArray(job['captions']) ? [...(job['captions'] as unknown[])] : [];
  const stream: Obj = { ...obj(caps[0]) };
  if (typeof r['srt_path'] === 'string') stream['srt'] = r['srt_path'];
  if (style === 'words' && typeof r['words_path'] === 'string') {
    stream['words_json'] = r['words_path'];
    stream['karaoke'] = 'highlight';
  }
  caps[0] = stream;
  next['captions'] = caps;
  return next;
}

/** cuts: the accepted suggestions become the job's EDL, over the clip's duration. */
export function applyCuts(job: Obj, accepted: readonly Removal[], duration: number): Obj {
  const segments: EdlSegment[] | null = readSegments(job);
  const next = addRemovals(segments, duration, accepted);
  const out: Obj = { ...job };
  const value = edlValue(next);
  if (value) out['edl'] = value as unknown as Obj;
  else delete out['edl'];
  return out;
}

/** The current cuts of a job, for the panel to show before adding more. */
export function currentCuts(job: Obj, duration: number): Removal[] {
  const segs = readSegments(job);
  return segs ? segmentsToRemovals(segs, duration) : [];
}

/** reframe: the tracked path goes into t4.reframe (P31), keeping whatever the user already configured. */
export function applyReframe(job: Obj, result: unknown): Obj {
  const keys = Array.isArray(obj(result)['keyframes']) ? (obj(result)['keyframes'] as unknown[]) : [];
  if (keys.length === 0) return job;
  const t4 = obj(job['t4']);
  const reframe = obj(t4['reframe']);
  const out: Obj = { ...job };
  out['t4'] = { ...t4, reframe: { ...reframe, on: true, path: { keyframes: keys } } };
  return out;
}

/** Merges zoom keyframes into a reframe path (the desktop mirror of mt.ai.zoom.merge_path_zoom). */
export function mergeZoomIntoPath(path: readonly Obj[], zoom: readonly Obj[]): Obj[] {
  const p = path
    .map((k) => ({ t: Number(k['t']), cx: Number(k['cx'] ?? 0.5), cy: Number(k['cy'] ?? 0.5),
                   scale: Number(k['scale'] ?? 0) }))
    .filter((k) => Number.isFinite(k.t))
    .sort((a, b) => a.t - b.t);
  const z = zoom
    .map((k) => ({ t: Number(k['t']), zoom: Number(k['zoom'] ?? 1) }))
    .filter((k) => Number.isFinite(k.t))
    .sort((a, b) => a.t - b.t);
  const lerp = (points: { t: number; v: number }[], t: number, dflt: number): number => {
    if (points.length === 0) return dflt;
    if (t <= points[0].t) return points[0].v;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      if (t <= b.t) return b.t - a.t <= 1e-9 ? a.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
    }
    return points[points.length - 1].v;
  };
  const times = Array.from(new Set([...p.map((k) => k.t), ...z.map((k) => k.t)])).sort((a, b) => a - b);
  const px = p.map((k) => ({ t: k.t, v: k.cx }));
  const py = p.map((k) => ({ t: k.t, v: k.cy }));
  const ps = p.map((k) => ({ t: k.t, v: k.scale }));
  const pz = z.map((k) => ({ t: k.t, v: k.zoom }));
  return times.map((t) => ({
    t: Math.round(t * 1000) / 1000,
    cx: Math.round(lerp(px, t, 0.5) * 100000) / 100000,
    cy: Math.round(lerp(py, t, 0.5) * 100000) / 100000,
    scale: Math.round(lerp(ps, t, 0) * 100000) / 100000,
    zoom: Math.round(Math.max(1, lerp(pz, t, 1)) * 10000) / 10000,
  }));
}

/** zoom: the keyframes ride the reframe path, so the renderer needs no second pass. */
export function applyZoom(job: Obj, result: unknown): Obj {
  const keys = Array.isArray(obj(result)['keyframes']) ? (obj(result)['keyframes'] as Obj[]) : [];
  if (keys.length === 0) return job;
  const t4 = obj(job['t4']);
  const reframe = obj(t4['reframe']);
  const path = Array.isArray(obj(reframe['path'])['keyframes'])
    ? (obj(reframe['path'])['keyframes'] as Obj[])
    : [{ t: 0, cx: 0.5, cy: 0.5 }];
  const out: Obj = { ...job };
  out['t4'] = { ...t4, reframe: { ...reframe, on: true, path: { keyframes: mergeZoomIntoPath(path, keys) } } };
  return out;
}

/** One entry point the panel uses: the tool's result applied to the job, or the job unchanged. */
export function applyTool(job: Obj, tool: AiToolId, result: unknown, opts: { accepted?: Removal[]; duration?: number } = {}): Obj {
  switch (tool) {
    case 'captions':
      return applyCaptions(job, result);
    case 'cuts':
      return applyCuts(job, opts.accepted ?? [], opts.duration ?? 0);
    case 'reframe':
      return applyReframe(job, result);
    case 'zoom':
      return applyZoom(job, result);
  }
}
