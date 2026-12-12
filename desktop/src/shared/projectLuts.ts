export const LUT_EXTENSIONS = ['cube', '3dl', 'dat', 'm3d'] as const;
const managedLut = /^luts\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:cube|3dl|dat|m3d)$/;
type Obj = Record<string, unknown>;
const record = (x: unknown): x is Obj => x != null && typeof x === 'object' && !Array.isArray(x);

/** Transform only project-managed LUT references. Legacy external paths and unrelated fields are untouched. */
export function mapProjectLuts(job: Obj, map: (path: string) => string): Obj {
  const holder = (obj: Obj): Obj => {
    const colour = obj.colour;
    if (!record(colour) || typeof colour.lut !== 'string' || !managedLut.test(colour.lut)) return obj;
    const lut = map(colour.lut);
    return lut === colour.lut ? obj : { ...obj, colour: { ...colour, lut } };
  };
  const out = holder(job);
  if (!record(job.timeline) || !Array.isArray(job.timeline.tracks)) return out;
  let changed = false;
  const tracks = job.timeline.tracks.map((track: unknown) => {
    if (!record(track) || !Array.isArray(track.clips)) return track;
    const clips = track.clips.map((clip: unknown) => (record(clip) ? holder(clip) : clip));
    if (clips.every((clip, i) => clip === (track.clips as unknown[])[i])) return track;
    changed = true;
    return { ...track, clips };
  });
  return changed ? { ...out, timeline: { ...job.timeline, tracks } } : out;
}

export const resolveProjectLuts = (job: Obj, folder: string | null): Obj =>
  folder ? mapProjectLuts(job, (path) => `${folder}/${path}`) : job;
