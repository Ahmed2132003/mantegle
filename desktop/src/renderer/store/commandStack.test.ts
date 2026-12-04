// @vitest-environment node
import { expect, test } from 'vitest';
import { applyEdit, canRedo, canUndo, createHistory, redo, undo } from './commandStack';

interface S {
  n: number;
  tag: string;
}
const start = (): ReturnType<typeof createHistory<S>> => createHistory<S>({ n: 0, tag: 'a' });

test('undo_redo_restore_state_through_patch_sequences', () => {
  let h = applyEdit(start(), (d) => void (d.n = 1), { now: 0 });
  h = applyEdit(h, (d) => void (d.tag = 'b'), { now: 10 });
  h = applyEdit(h, (d) => void (d.n = 2), { now: 20 });
  expect(h.present).toEqual({ n: 2, tag: 'b' });
  h = undo(undo(h));
  expect(h.present).toEqual({ n: 1, tag: 'a' });
  h = undo(h);
  expect(h.present).toEqual({ n: 0, tag: 'a' });
  expect(canUndo(h)).toBe(false);
  h = redo(redo(redo(h)));
  expect(h.present).toEqual({ n: 2, tag: 'b' });
  expect(canRedo(h)).toBe(false);
});

test('empty_stacks_are_noops', () => {
  const h = start();
  expect(undo(h)).toBe(h);
  expect(redo(h)).toBe(h);
  expect(applyEdit(h, () => undefined)).toBe(h);
});

test('rapid_edits_with_same_key_merge_into_one_step', () => {
  let h = applyEdit(start(), (d) => void (d.n = 1), { mergeKey: 'n', now: 0 });
  h = applyEdit(h, (d) => void (d.n = 2), { mergeKey: 'n', now: 100 });
  h = applyEdit(h, (d) => void (d.n = 3), { mergeKey: 'n', now: 200 });
  expect(h.past).toHaveLength(1);
  h = undo(h);
  expect(h.present.n).toBe(0);
  h = redo(h);
  expect(h.present.n).toBe(3);
});

test('edits_do_not_merge_across_keys_or_after_the_window', () => {
  let h = applyEdit(start(), (d) => void (d.n = 1), { mergeKey: 'n', now: 0 });
  h = applyEdit(h, (d) => void (d.tag = 'b'), { mergeKey: 'tag', now: 50 });
  h = applyEdit(h, (d) => void (d.tag = 'c'), { mergeKey: 'tag', now: 5000 });
  expect(h.past).toHaveLength(3);
});

test('new_edit_after_undo_invalidates_redo', () => {
  let h = applyEdit(start(), (d) => void (d.n = 1), { now: 0 });
  h = undo(h);
  expect(canRedo(h)).toBe(true);
  h = applyEdit(h, (d) => void (d.n = 9), { now: 10 });
  expect(canRedo(h)).toBe(false);
  expect(redo(h)).toBe(h);
});
