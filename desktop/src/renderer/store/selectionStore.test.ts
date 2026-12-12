// @vitest-environment node
// The editor selection (P44B): selecting clips on the timeline is what the inspector shows, and the two stay in step.
import { describe, expect, test } from 'vitest';
import { createSelectionStore } from './selectionStore';

const store = () => createSelectionStore();

describe('selection', () => {
  test('selecting clips sets the inspector target to the last one', () => {
    const s = store();
    s.getState().select(['a', 'b']);
    expect(s.getState().selected).toEqual(['a', 'b']);
    expect(s.getState().target).toEqual({ kind: 'clip', clipId: 'b' });
  });

  test('an empty selection clears a clip target and leaves an item target alone', () => {
    const s = store();
    s.getState().select(['a']);
    s.getState().select([]);
    expect(s.getState().target).toBeNull();

    s.getState().setTarget({ kind: 'item', itemKind: 'texts', index: 2 });
    s.getState().select([]);
    expect(s.getState().target).toEqual({ kind: 'item', itemKind: 'texts', index: 2 });
  });

  test('choosing a clip target selects it, and an item target keeps the clip selection', () => {
    const s = store();
    s.getState().setTarget({ kind: 'clip', clipId: 'z' });
    expect(s.getState().selected).toEqual(['z']);
    s.getState().setTarget({ kind: 'item', itemKind: 'elements', index: 0 });
    expect(s.getState().selected).toEqual(['z']);
    s.getState().setTarget(null);
    expect(s.getState().target).toBeNull();
  });

  test('the playhead never goes negative or NaN, and markers/flags are replaced not mutated', () => {
    const s = store();
    s.getState().setPlayhead(-4);
    expect(s.getState().playhead).toBe(0);
    s.getState().setPlayhead(Number.NaN);
    expect(s.getState().playhead).toBe(0);
    s.getState().setPlayhead(3.5);
    expect(s.getState().playhead).toBe(3.5);

    const markers = [{ id: 'm1', at: 1 }];
    s.getState().setMarkers(markers);
    expect(s.getState().markers).toEqual(markers);
    expect(s.getState().markers).not.toBe(markers);

    s.getState().setFlags({ v1: { muted: true, locked: false } });
    expect(s.getState().flags['v1']).toEqual({ muted: true, locked: false });
  });

  test('clear drops the selection and the target but keeps the playhead', () => {
    const s = store();
    s.getState().select(['a']);
    s.getState().setPlayhead(2);
    s.getState().clear();
    expect(s.getState().selected).toEqual([]);
    expect(s.getState().target).toBeNull();
    expect(s.getState().playhead).toBe(2);
  });
});
