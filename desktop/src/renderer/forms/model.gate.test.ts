import { expect, test } from 'vitest';
import { isFieldVisible, parseManifest } from './model';
import type { Manifest, Obj } from './model';

const deep = (n: number): unknown =>
  n === 0 ? { path: 'mode', eq: 'nope' } : { all: [deep(n - 1)] };

const RAW = {
  template_id: 3,
  groups: [
    {
      id: 'panel',
      scope: 'template',
      gate: 'panel.on',
      fields: [
        { path: 'panel.on', type: 'bool', default: false, visibleIf: { path: 'nothing', eq: 1 } },
        { path: 'panel.start', type: 'time', default: null, min: 0 },
        { path: 'panel.trigger', type: 'trigger', default: '' },
        { path: 'slot.on', type: 'bool', default: false },
        { path: 'slot.icon', type: 'text', default: 'layers', visibleIf: { path: 'slot.on', eq: true } },
      ],
    },
    {
      id: 'chapters',
      scope: 'template',
      gate: 'chapters_on',
      fields: [
        { path: 'chapters_on', type: 'bool', default: true },
        { path: 'chapter_anim', type: 'text', default: 'slide_up' },
      ],
    },
    { id: 'loose', scope: 'job', gate: 'ghost', fields: [{ path: 'a', type: 'text', default: '' }] },
    {
      id: 'cond',
      scope: 'job',
      fields: [
        { path: 'mode', type: 'enum', default: 'auto', options: ['auto', 'manual', 'off'] },
        { path: 'flag', type: 'bool', default: false },
        { path: 'ne', type: 'text', default: '', visibleIf: { path: 'mode', ne: 'off' } },
        { path: 'all', type: 'text', default: '', visibleIf: { all: [{ path: 'mode', eq: 'manual' }, { path: 'flag', eq: true }] } },
        { path: 'any', type: 'text', default: '', visibleIf: { any: [{ path: 'mode', eq: 'off' }, { path: 'flag', eq: true }] } },
        {
          path: 'nested',
          type: 'text',
          default: '',
          visibleIf: { all: [{ any: [{ path: 'mode', eq: 'off' }, { path: 'mode', eq: 'manual' }] }, { path: 'flag', ne: true }] },
        },
        { path: 'junk', type: 'text', default: '', visibleIf: { all: [5, null, {}] } },
        { path: 'deep', type: 'text', default: '', visibleIf: deep(6) },
      ],
    },
  ],
};

const manifest = (): Manifest => {
  const m = parseManifest(RAW);
  if (m === null) throw new Error('fixture must parse');
  return m;
};
const vis = (cfg: Obj, gid: string, path: string): boolean => {
  const m = manifest();
  const g = m.groups.find((x) => x.id === gid);
  const f = g?.fields.find((x) => x.path === path);
  if (!g || !f) throw new Error(`no field ${gid}/${path}`);
  return isFieldVisible(m, cfg, g, f);
};

test('parseManifest_keeps_gate_and_all_any_conditions', () => {
  const m = manifest();
  expect(m.groups[0]?.gate).toBe('panel.on');
  expect(m.groups[3]?.fields.find((f) => f.path === 'all')?.visibleIf?.all).toHaveLength(2);
  expect(m.groups[2]?.gate).toBe('ghost');
});

test('a_false_gate_hides_the_other_fields_of_its_group_but_never_the_gate_field', () => {
  expect(vis({}, 'panel', 'panel.on')).toBe(true); // default false; its own failing visibleIf is ignored
  expect(vis({}, 'panel', 'panel.start')).toBe(false);
  expect(vis({}, 'panel', 'panel.trigger')).toBe(false);
  expect(vis({ t3: { panel: { on: false } } }, 'panel', 'panel.start')).toBe(false);
});

test('a_true_gate_shows_the_fields_and_their_own_visibleIf_still_applies', () => {
  const on = { t3: { panel: { on: true } } };
  expect(vis(on, 'panel', 'panel.start')).toBe(true);
  expect(vis(on, 'panel', 'panel.trigger')).toBe(true);
  expect(vis(on, 'panel', 'slot.icon')).toBe(false);
  expect(vis({ t3: { panel: { on: true }, slot: { on: true } } }, 'panel', 'slot.icon')).toBe(true);
});

test('the_gate_default_and_namespaced_value_decide_the_group', () => {
  expect(vis({}, 'chapters', 'chapter_anim')).toBe(true); // default true
  expect(vis({ t3: { chapters_on: false } }, 'chapters', 'chapter_anim')).toBe(false);
  expect(vis({ t3: { chapters_on: false } }, 'chapters', 'chapters_on')).toBe(true);
  expect(vis({ chapters_on: false }, 'chapters', 'chapter_anim')).toBe(true); // the root key is not the template's
});

test('a_gate_that_names_no_field_of_the_group_is_ignored', () => {
  expect(vis({}, 'loose', 'a')).toBe(true);
});

test('ne_all_any_and_nested_conditions', () => {
  expect(vis({}, 'cond', 'ne')).toBe(true); // mode defaults to auto
  expect(vis({ mode: 'off' }, 'cond', 'ne')).toBe(false);
  expect(vis({ mode: 'manual', flag: true }, 'cond', 'all')).toBe(true);
  expect(vis({ mode: 'manual' }, 'cond', 'all')).toBe(false);
  expect(vis({}, 'cond', 'any')).toBe(false);
  expect(vis({ flag: true }, 'cond', 'any')).toBe(true);
  expect(vis({ mode: 'off' }, 'cond', 'any')).toBe(true);
  expect(vis({ mode: 'manual' }, 'cond', 'nested')).toBe(true);
  expect(vis({ mode: 'manual', flag: true }, 'cond', 'nested')).toBe(false);
  expect(vis({}, 'cond', 'nested')).toBe(false);
});

test('malformed_or_too_deep_conditions_fail_open', () => {
  expect(vis({}, 'cond', 'junk')).toBe(true);
  expect(vis({}, 'cond', 'deep')).toBe(true);
});
