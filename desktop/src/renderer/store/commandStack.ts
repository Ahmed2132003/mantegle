// Undo/redo command stack over Immer patches. Pure and framework-free: every function returns a new History.
// A command stores the forward patches and their inverse; rapid edits with the same mergeKey collapse into one command.
import { applyPatches, enablePatches, produceWithPatches } from 'immer';
import type { Draft, Patch } from 'immer';

enablePatches();

// immer does not export its `Objectish` constraint; applyPatches needs it, History<T> is generic.
type Objectish = Parameters<typeof applyPatches>[0];

/** Edits with the same mergeKey closer together than this (ms) become one undo step. */
export const MERGE_WINDOW_MS = 500;
export const MAX_HISTORY = 200;

export interface Command {
  label: string;
  mergeKey?: string;
  patches: Patch[];
  inverse: Patch[];
  at: number;
}
export interface History<T> {
  present: T;
  past: readonly Command[];
  future: readonly Command[];
}
export interface EditOptions {
  label?: string;
  mergeKey?: string;
  now?: number;
  mergeWindowMs?: number;
}

export const createHistory = <T>(present: T): History<T> => ({ present, past: [], future: [] });
export const canUndo = (h: History<unknown>): boolean => h.past.length > 0;
export const canRedo = (h: History<unknown>): boolean => h.future.length > 0;

/** Applies `recipe`; a no-op recipe returns `h` itself. A new edit always clears the redo stack. */
export function applyEdit<T>(
  h: History<T>,
  recipe: (draft: Draft<T>) => void,
  o: EditOptions = {},
): History<T> {
  const [present, patches, inverse] = produceWithPatches(h.present, recipe);
  if (patches.length === 0) return h;
  const at = o.now ?? Date.now();
  const last = h.past[h.past.length - 1];
  const mergeable =
    last !== undefined &&
    o.mergeKey !== undefined &&
    last.mergeKey === o.mergeKey &&
    h.future.length === 0 &&
    at - last.at <= (o.mergeWindowMs ?? MERGE_WINDOW_MS);
  if (mergeable) {
    const merged: Command = {
      ...last,
      patches: [...last.patches, ...patches],
      inverse: [...inverse, ...last.inverse], // undo runs the newest inverse first
      at,
    };
    return { present, past: [...h.past.slice(0, -1), merged], future: [] };
  }
  const cmd: Command = { label: o.label ?? '', mergeKey: o.mergeKey, patches, inverse, at };
  return { present, past: [...h.past, cmd].slice(-MAX_HISTORY), future: [] };
}

export function undo<T>(h: History<T>): History<T> {
  const cmd = h.past[h.past.length - 1];
  if (cmd === undefined) return h;
  return {
    present: applyPatches(h.present as Objectish, cmd.inverse) as T,
    past: h.past.slice(0, -1),
    future: [cmd, ...h.future],
  };
}

export function redo<T>(h: History<T>): History<T> {
  const cmd = h.future[0];
  if (cmd === undefined) return h;
  return {
    present: applyPatches(h.present as Objectish, cmd.patches) as T,
    past: [...h.past, cmd],
    future: h.future.slice(1),
  };
}
