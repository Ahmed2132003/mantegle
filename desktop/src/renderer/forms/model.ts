// Pure helpers for manifest-driven forms: manifest shape, config paths and visibleIf. No React, no RPC, no I/O.
export type Obj = Record<string, unknown>;

/** `visibleIf` as the engine writes it: show the field when the referenced field equals `eq` or is one of `in`. */
export interface VisibleIf {
  /** Leaf conditions: path + eq | ne | in. Composite conditions: all / any (nesting <= 4, see mt.engine.manifest). */
  path?: string;
  eq?: unknown;
  ne?: unknown;
  in?: unknown[];
  all?: VisibleIf[];
  any?: VisibleIf[];
}
export interface ManifestField {
  path: string;
  type: string;
  label_ar?: string | undefined;
  label_en?: string | undefined;
  default?: unknown;
  min?: number | undefined;
  max?: number | undefined;
  options?: unknown[] | undefined;
  advanced?: string | undefined;
  visibleIf?: VisibleIf | undefined;
}
export interface ManifestGroup {
  id: string;
  label_ar?: string | undefined;
  label_en?: string | undefined;
  scope?: string | undefined;
  /** Path (same scope) of a bool field of this group: while it is false the group's other fields are hidden. */
  gate?: string | undefined;
  fields: ManifestField[];
}
export interface Manifest {
  templateId?: number | undefined;
  groups: ManifestGroup[];
}

/** Mirrors mt.engine.manifest.SAVED_NAMESPACES: template-scope fields live under cfg[namespace]. */
export const TEMPLATE_NAMESPACES: Readonly<Record<number, string>> = { 2: 't2', 3: 't3', 5: 't4' };

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
/** A visibleIf we can evaluate: a leaf with a path or an all/any list; anything else is ignored (the field shows). */
const isCondition = (v: unknown): boolean =>
  isObj(v) && (typeof v['path'] === 'string' || Array.isArray(v['all']) || Array.isArray(v['any']));

function parseField(raw: unknown): ManifestField | null {
  if (!isObj(raw)) return null;
  const path = raw['path'];
  const type = raw['type'];
  if (typeof path !== 'string' || path === '' || typeof type !== 'string') return null;
  const vi = raw['visibleIf'];
  const options = raw['options'];
  return {
    path,
    type,
    label_ar: str(raw['label_ar']),
    label_en: str(raw['label_en']),
    default: raw['default'],
    min: num(raw['min']),
    max: num(raw['max']),
    options: Array.isArray(options) ? options : undefined,
    advanced: str(raw['advanced']),
    visibleIf: isCondition(vi) ? (vi as unknown as VisibleIf) : undefined,
  };
}

/** Tolerant manifest reader: unusable groups/fields are skipped; null when nothing usable is left. */
export function parseManifest(raw: unknown): Manifest | null {
  if (!isObj(raw) || !Array.isArray(raw['groups'])) return null;
  const groups: ManifestGroup[] = [];
  for (const g of raw['groups'] as unknown[]) {
    if (!isObj(g) || typeof g['id'] !== 'string' || !Array.isArray(g['fields'])) continue;
    const fields = (g['fields'] as unknown[])
      .map(parseField)
      .filter((f): f is ManifestField => f !== null);
    groups.push({
      id: g['id'],
      label_ar: str(g['label_ar']),
      label_en: str(g['label_en']),
      scope: str(g['scope']),
      gate: str(g['gate']),
      fields,
    });
  }
  if (groups.length === 0) return null;
  return { templateId: num(raw['template_id']), groups };
}

/** Full cfg path of a manifest path: template-scope groups live under the template's namespace. */
export function fieldPath(m: Manifest, g: ManifestGroup, path: string): string {
  const ns =
    g.scope === 'template' && m.templateId !== undefined
      ? TEMPLATE_NAMESPACES[m.templateId]
      : undefined;
  return ns === undefined ? path : `${ns}.${path}`;
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** "captions[].srt" -> ['captions', 0, 'srt'] ("[]" = first item); null for malformed or unsafe paths. */
export function parsePath(path: string): (string | number)[] | null {
  const out: (string | number)[] = [];
  for (const seg of path.split('.')) {
    const m = /^([^[\]]+)((?:\[\d*\])*)$/.exec(seg);
    const name = m?.[1];
    if (m === null || name === undefined || UNSAFE.has(name)) return null;
    out.push(name);
    for (const ix of (m[2] ?? '').matchAll(/\[(\d*)\]/g)) {
      out.push(ix[1] ? Number(ix[1]) : 0);
    }
  }
  return out;
}

export function getByPath(root: unknown, path: string): unknown {
  const toks = parsePath(path);
  if (toks === null) return undefined;
  let cur: unknown = root;
  for (const k of toks) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** Writes into `root` (a draft inside an edit recipe), creating objects/arrays on the way; `undefined` deletes the key. */
export function setByPath(root: Obj, path: string, value: unknown): boolean {
  const toks = parsePath(path);
  if (toks === null) return false;
  let cur = root as Record<string | number, unknown>;
  for (let i = 0; i < toks.length - 1; i++) {
    const k = toks[i] as string | number;
    let next = cur[k];
    if (next === null || typeof next !== 'object') {
      if (value === undefined) return true;
      next = typeof toks[i + 1] === 'number' ? [] : {};
      cur[k] = next;
    }
    cur = next as Record<string | number, unknown>;
  }
  const last = toks[toks.length - 1] as string | number;
  if (value === undefined) delete cur[last];
  else cur[last] = value;
  return true;
}

/** "captions[0].size" -> "captions[].size" (the manifest spelling). */
export const normalizeIssuePath = (p: string): string => p.replace(/\[\d+\]/g, '[]');

function findField(m: Manifest, scope: string | undefined, path: string): ManifestField | undefined {
  for (const g of m.groups) {
    if (g.scope !== scope) continue;
    const f = g.fields.find((x) => x.path === path);
    if (f) return f;
  }
  return undefined;
}

/** Value in cfg, or the manifest default when the key is missing. */
export function effectiveValue(m: Manifest, cfg: unknown, g: ManifestGroup, path: string): unknown {
  const v = getByPath(cfg, fieldPath(m, g, path));
  return v !== undefined ? v : findField(m, g.scope, path)?.default;
}

/**
 * visibleIf paths use the manifest spelling and the dependent field's scope. A missing value falls back to the
 * referenced field's default; an unknown condition shape shows the field (fail open).
 */
export function isFieldVisible(m: Manifest, cfg: unknown, g: ManifestGroup, f: ManifestField): boolean {
  // Group gate: while the gate bool is false the group's OTHER fields are hidden; the gate field itself always shows.
  if (g.gate !== undefined && g.fields.some((x) => x.path === g.gate)) {
    if (f.path === g.gate) return true;
    if (!effectiveValue(m, cfg, g, g.gate)) return false;
  }
  return f.visibleIf === undefined || holds(m, cfg, g, f.visibleIf, 0);
}

/** Leaf {path, eq | ne | in} or composite {all: [..]} / {any: [..]}; deeper than 4 levels or malformed = shown. */
function holds(m: Manifest, cfg: unknown, g: ManifestGroup, c: VisibleIf, depth: number): boolean {
  if (typeof c !== 'object' || c === null || depth > 4) return true;
  if (Array.isArray(c.all)) return c.all.every((x) => holds(m, cfg, g, x, depth + 1));
  if (Array.isArray(c.any)) return c.any.length === 0 || c.any.some((x) => holds(m, cfg, g, x, depth + 1));
  if (typeof c.path !== 'string') return true;
  const v = effectiveValue(m, cfg, g, c.path);
  if ('eq' in c && v !== c.eq) return false;
  if ('ne' in c && v === c.ne) return false;
  if (Array.isArray(c.in) && !c.in.includes(v)) return false;
  return true;
}
