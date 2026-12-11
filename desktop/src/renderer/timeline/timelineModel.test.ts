// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import type { ProjectData } from '../../shared/ipc';
import { applyEdit, createHistory, redo, undo } from '../store/commandStack';
import { commitTiming, timingCommand } from './timelineCommands';
import { baseMedia, resolveTimelineItems, triggerSpan } from './timelineItems';
import { deriveLanes, withoutEntry } from './timelineLanes';

const job = {
  template_id: 4,
  captions: [{ srt: 'a.srt' }],
  texts: [
    { text: 'A', start: 1, end: 2 },
    { text: 'B', trigger: 'hello' },
  ],
  t4: {
    chapters: [
      { title: 'one', start: 0 },
      { title: 'two', start: 4 },
    ],
    cards: [],
  },
  broll: [{ start: 1, dur: 2 }],
};
const view = {
  duration: 10,
  items: [],
  caption_groups: [{ groups: [{ start: 0.5, end: 1, text: 'hi' }] }],
};
const triggers = new Map([['texts:1', { start: 4, end: 11 }]]);
const resolve = () => resolveTimelineItems(deriveLanes(job), view, triggers);
const item = (key: string) => {
  const found = resolve()
    .flatMap((l) => l.items)
    .find((i) => i.key === key);
  if (!found) throw new Error(key);
  return found;
};
const history = () => createHistory<ProjectData>({ ...emptyProject(), job });

describe('timeline model', () => {
  it('derives only configured lanes in a stable order', () => {
    expect(deriveLanes(job).map((l) => l.id)).toEqual(['captions', 'chapters', 'broll', 'texts']);
    expect(deriveLanes({})).toEqual([]);
  });

  it('resolves items, including trigger times from the export', () => {
    expect(item('captions:0:0')).toMatchObject({ start: 0.5, end: 1, edit: 'none' });
    expect(item('t4.chapters:0')).toMatchObject({ start: 0, end: 4, edit: 'move' });
    expect(item('broll:0')).toMatchObject({ start: 1, end: 3, endKey: 'dur' });
    expect(item('texts:1')).toMatchObject({ start: 4, end: 10, trigger: true, resolved: true });
    const unresolved = resolveTimelineItems(deriveLanes(job), view);
    expect(unresolved.find((l) => l.id === 'texts')?.items[1]).toMatchObject({
      resolved: false,
      edit: 'none',
    });
  });

  it('finds the window an entry contributes without mutating the job', () => {
    const base = [
      { start: 0, end: 5 },
      { start: 2, end: 3 },
    ];
    expect(triggerSpan(base, [{ start: 0, end: 5 }])).toEqual({ start: 2, end: 3 });
    expect(triggerSpan(base, base)).toBeNull();
    const copy = withoutEntry(job, { path: ['texts'], index: 0 });
    expect(copy['texts']).toHaveLength(1);
    expect(job.texts).toHaveLength(2);
  });

  it('creates an undoable timing command', () => {
    const command = timingCommand(item('texts:0'), { start: 2, end: 3 });
    if (!command) throw new Error('no command');
    let h = applyEdit(history(), command.recipe);
    expect(h.present.job['texts']).toMatchObject([{ start: 2, end: 3 }, {}]);
    h = undo(h);
    expect(h.present.job).toEqual(job);
    h = redo(h);
    expect(h.present.job['texts']).toMatchObject([{ start: 2, end: 3 }, {}]);
    expect(timingCommand(item('texts:0'), { start: 1, end: 2 })).toBeNull();
  });

  it('stores a resized length in the field the entry uses', () => {
    const command = timingCommand(item('broll:0'), { start: 1, end: 4 });
    if (!command) throw new Error('no command');
    expect(applyEdit(history(), command.recipe).present.job['broll']).toEqual([
      { start: 1, dur: 3 },
    ]);
  });

  it('converts a trigger only after confirmation', () => {
    let h = history();
    const edit = vi.fn((recipe: Parameters<typeof applyEdit<ProjectData>>[1]) => {
      h = applyEdit(h, recipe);
    });
    const next = { start: 5, end: 6 };
    const cancel = { edit, confirmConversion: () => false };
    expect(commitTiming(item('texts:1'), next, cancel)).toBe('cancelled');
    expect(edit).not.toHaveBeenCalled();
    const accept = { edit, confirmConversion: () => true };
    expect(commitTiming(item('texts:1'), next, accept)).toBe('applied');
    expect((h.present.job['texts'] as unknown[])[1]).toEqual({ text: 'B', start: 5, end: 6 });
    expect(undo(h).present.job).toEqual(job);
  });

  it('works without waveform or thumbnail data', () => {
    expect(baseMedia('x', null, {})).toEqual({ peaks: [], thumbnails: [] });
  });
});
