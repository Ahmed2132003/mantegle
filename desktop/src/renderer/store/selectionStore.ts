// What the editor has selected and where its playhead is (P44B): the one place the timeline and the inspector agree.
// The multi-track timeline writes the selection and the playhead here, and the inspector reads them, so a click in the timeline
// opens that clip's panels. Kept apart from projectStore because none of this is part of the project file.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { ItemKind } from '../inspector/inspectorCommands';
import type { Marker, TrackFlagMap } from '../timeline/trackEdit';

/** What the inspector shows: a clip on the timeline, a text/element of the job, or nothing. */
export type SelectionTarget =
  | { kind: 'clip'; clipId: string }
  | { kind: 'item'; itemKind: ItemKind; index: number }
  | null;

export interface SelectionState {
  /** The clip ids selected on the timeline (a multi-selection drives split and ripple delete). */
  selected: readonly string[];
  /** The inspector's target; `selected`'s last clip when a clip is picked. */
  target: SelectionTarget;
  playhead: number;
  markers: readonly Marker[];
  flags: TrackFlagMap;
  /** Selecting a clip: the ids, and the inspector follows the last one. */
  select(clipIds: readonly string[]): void;
  setTarget(target: SelectionTarget): void;
  setPlayhead(t: number): void;
  setMarkers(markers: readonly Marker[]): void;
  setFlags(flags: TrackFlagMap): void;
  clear(): void;
}

export const createSelectionStore = () =>
  createStore<SelectionState>()((set) => ({
    selected: [],
    target: null,
    playhead: 0,
    markers: [],
    flags: {},
    select: (clipIds) =>
      set((s) => {
        const next = [...clipIds];
        const last = next[next.length - 1];
        const target: SelectionTarget =
          last === undefined ? (s.target?.kind === 'clip' ? null : s.target) : { kind: 'clip', clipId: last };
        return { selected: next, target };
      }),
    setTarget: (target) =>
      set((s) => ({
        target,
        // Keeping the two in step: a clip target also selects it, and a non-clip target clears the clip selection.
        selected: target?.kind === 'clip' ? [target.clipId] : s.selected,
      })),
    setPlayhead: (t) => set({ playhead: Math.max(0, Number.isFinite(t) ? t : 0) }),
    setMarkers: (markers) => set({ markers: [...markers] }),
    setFlags: (flags) => set({ flags }),
    clear: () => set({ selected: [], target: null }),
  }));

/** The app-wide editor state (selection, playhead, markers, lane flags). */
export const selectionStore = createSelectionStore();

export function useSelection<T>(selector: (s: SelectionState) => T): T {
  return useStore(selectionStore, selector);
}
