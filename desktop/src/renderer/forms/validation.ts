// Maps engine validation Issues (mt.engine.schema.Issue as returned by the validate RPC) onto form fields.
import { fieldPath, normalizeIssuePath } from './model';
import type { Manifest } from './model';

export interface Issue {
  path: string;
  code: string;
  message: string;
  severity: string;
}
export interface MappedIssues {
  /** Keyed by the field's full cfg path. */
  byField: Record<string, Issue[]>;
  /** Issues no field claims (job-level or unknown paths): never dropped. */
  unmapped: Issue[];
}

export const EMPTY_MAPPED: MappedIssues = { byField: {}, unmapped: [] };

const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Tolerant reader for `issues: unknown[]`; never throws. */
export function toIssues(raw: readonly unknown[]): Issue[] {
  return raw.map((r): Issue => {
    if (typeof r !== 'object' || r === null) {
      return { path: '', code: '', message: String(r), severity: 'error' };
    }
    const o = r as Record<string, unknown>;
    const sev = s(o['severity'] ?? o['level']).toLowerCase();
    return {
      path: s(o['path']),
      code: s(o['code']),
      message: typeof o['message'] === 'string' ? o['message'] : JSON.stringify(r),
      severity: sev === '' ? 'error' : sev,
    };
  });
}

/** An issue belongs to the most specific field whose path equals it or is an ancestor of it ("cards" owns "cards[0].x"). */
export function mapIssues(issues: readonly Issue[], m: Manifest | null): MappedIssues {
  const paths = m ? m.groups.flatMap((g) => g.fields.map((f) => fieldPath(m, g, f.path))) : [];
  const byField: Record<string, Issue[]> = {};
  const unmapped: Issue[] = [];
  for (const issue of issues) {
    const p = normalizeIssuePath(issue.path);
    let best: string | undefined;
    for (const fp of paths) {
      const hit = p === fp || p.startsWith(`${fp}.`) || p.startsWith(`${fp}[`);
      if (hit && (best === undefined || fp.length > best.length)) best = fp;
    }
    if (best === undefined) {
      unmapped.push(issue);
    } else {
      const list = byField[best] ?? [];
      list.push(issue);
      byField[best] = list;
    }
  }
  return { byField, unmapped };
}
