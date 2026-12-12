type Obj = Record<string, unknown>;
const pattern = /^broll\/[a-f0-9-]{36}\.(?:mp4|mov|webm|m4v|jpg|jpeg|png)$/;
export const BROLL_EXTENSIONS = ['.mp4', '.mov', '.webm', '.m4v', '.jpg', '.jpeg', '.png'];
const record = (x: unknown): x is Obj => x != null && typeof x === 'object' && !Array.isArray(x);

export function mapProjectBroll(job: Obj, map: (path: string) => string): Obj {
  const media = (item: unknown): unknown => {
    if (!record(item) || typeof item.media !== 'string' || !pattern.test(item.media)) return item;
    const path = map(item.media);
    return path === item.media ? item : { ...item, media: path };
  };
  const cards = (obj: Obj): Obj => {
    const list = obj.cards;
    if (!Array.isArray(list)) return obj;
    const next = list.map(media);
    return next.every((item, i) => item === list[i]) ? obj : { ...obj, cards: next };
  };
  let next = cards(job);
  for (const key of ['t2', 't3', 't4'] as const) {
    const ns = next[key];
    if (!record(ns)) continue;
    let mapped = cards(ns);
    if (key === 't4') {
      const t4cards = record(ns.cards) ? cards(ns.cards) : ns.cards;
      const broll = media(ns.broll);
      if (broll !== ns.broll) mapped = { ...mapped, broll };
      if (t4cards !== ns.cards) mapped = { ...mapped, cards: t4cards };
    }
    if (mapped !== ns) next = { ...next, [key]: mapped };
  }
  return next;
}

export const resolveProjectBroll = (job: Obj, folder: string | null): Obj =>
  folder ? mapProjectBroll(job, (path) => `${folder}/${path}`) : job;
