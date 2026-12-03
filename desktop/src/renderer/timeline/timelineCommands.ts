// Timing edits as undoable commands: each becomes one projectStore.edit() (commandStack) step.
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import type { EditOptions } from '../store/commandStack';
import type { Span } from './timelineGeometry';
import type { TimelineEntryItem } from './timelineItems';
import { entryAt } from './timelineLanes';

export interface TimingCommand {
  label: string;
  /** True when applying it replaces a trigger with an explicit start. */
  converts: boolean;
  recipe: (draft: Draft<ProjectData>) => void;
}
export type CommitResult = 'applied' | 'unchanged' | 'cancelled';
export interface CommitDeps {
  edit: (recipe: (draft: Draft<ProjectData>) => void, opts?: EditOptions) => void;
  confirmConversion: (item: TimelineEntryItem, next: Span) => boolean;
}

const differs = (a: number, b: number): boolean => Math.abs(a - b) > 1e-6;
const round = (v: number): number => Math.round(v * 1e6) / 1e6;

export function timingCommand(item: TimelineEntryItem, next: Span): TimingCommand | null {
  const { ref, endKey, trigger } = item;
  if (!ref || item.edit === 'none') return null;
  const startChanged = differs(item.start, next.start);
  const endChanged = endKey !== null && differs(item.end, next.end);
  if (!startChanged && !endChanged) return null;
  const lengthChanged = differs(item.end - item.start, next.end - next.start);
  return {
    label: trigger ? 'timeline.convertTrigger' : 'timeline.timing',
    converts: trigger,
    recipe: (draft) => {
      const entry = entryAt(draft.job, ref);
      if (!entry) return;
      if (trigger) delete entry['trigger'];
      if (trigger || startChanged) entry['start'] = next.start;
      if (endKey === 'end') {
        if (trigger || endChanged) entry['end'] = next.end;
      } else if (endKey !== null && (trigger || lengthChanged)) {
        entry[endKey] = round(next.end - next.start);
      }
    },
  };
}

/** Applies a timing change; a trigger is only converted after the user confirms. */
export function commitTiming(item: TimelineEntryItem, next: Span, deps: CommitDeps): CommitResult {
  const command = timingCommand(item, next);
  if (!command) return 'unchanged';
  if (command.converts && !deps.confirmConversion(item, next)) return 'cancelled';
  deps.edit(command.recipe, { label: command.label });
  return 'applied';
}
