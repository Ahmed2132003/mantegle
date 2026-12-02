import { expect, test } from 'vitest';
import { fieldPath, getByPath, isFieldVisible, parseManifest, parsePath, setByPath } from './model';
import type { Manifest, ManifestGroup, Obj } from './model';

const RAW = {
  template_id: 2,
  groups: [
    {
      id: 'bg',
      scope: 'job',
      fields: [
        { path: 'background.type', type: 'enum', default: 'tech', options: ['tech', 'color', 'image', 'video'] },
        { path: 'background.divider_pct', type: 'number', visibleIf: { path: 'background.type', eq: 'tech' } },
        { path: 'background.path', type: 'media', visibleIf: { path: 'background.type', in: ['image', 'video'] } },
      ],
    },
    {
      id: 'panels',
      scope: 'template',
      fields: [
        { path: 'about_on', type: 'bool', default: true },
        { path: 'about_anim', type: 'text', visibleIf: { path: 'about_on', eq: true } },
      ],
    },
    { id: 'junk', fields: [{ type: 'text' }, 5] },
  ],
};

const manifest = (): Manifest => {
  const m = parseManifest(RAW);
  if (m === null) throw new Error('fixture must parse');
  return m;
};
const group = (m: Manifest, id: string): ManifestGroup => {
  const g = m.groups.find((x) => x.id === id);
  if (!g) throw new Error(`no group ${id}`);
  return g;
};
const visible = (cfg: Obj, gid: string, path: string): boolean => {
  const m = manifest();
  const g = group(m, gid);
  const f = g.fields.find((x) => x.path === path);
  if (!f) throw new Error(`no field ${path}`);
  return isFieldVisible(m, cfg, g, f);
};

test('parseManifest_skips_unusable_entries_and_rejects_non_manifests', () => {
  expect(group(manifest(), 'junk').fields).toEqual([]);
  expect(manifest().templateId).toBe(2);
  expect(parseManifest(null)).toBeNull();
  expect(parseManifest({ groups: 'x' })).toBeNull();
  expect(parseManifest({ groups: [] })).toBeNull();
});

test('parsePath_handles_wildcards_and_rejects_unsafe_segments', () => {
  expect(parsePath('captions[].srt')).toEqual(['captions', 0, 'srt']);
  expect(parsePath('a[2].b')).toEqual(['a', 2, 'b']);
  expect(parsePath('__proto__.x')).toBeNull();
  expect(parsePath('a..b')).toBeNull();
});

test('setByPath_writes_nested_values_creates_arrays_and_deletes_on_undefined', () => {
  const cfg: Obj = {};
  setByPath(cfg, 'video_box.x', 12);
  setByPath(cfg, 'captions[].srt', '/a.srt');
  expect(cfg).toEqual({ video_box: { x: 12 }, captions: [{ srt: '/a.srt' }] });
  expect(getByPath(cfg, 'captions[].srt')).toBe('/a.srt');
  setByPath(cfg, 'video_box.x', undefined);
  expect(cfg['video_box']).toEqual({});
  expect(setByPath(cfg, '__proto__.polluted', 1)).toBe(false);
  expect(({} as Obj)['polluted']).toBeUndefined();
});

test('fieldPath_puts_template_scope_fields_under_the_namespace', () => {
  const m = manifest();
  expect(fieldPath(m, group(m, 'panels'), 'about_on')).toBe('t2.about_on');
  expect(fieldPath(m, group(m, 'bg'), 'background.type')).toBe('background.type');
});

test('visibleIf_true_shows_the_dependent_field_and_false_hides_it', () => {
  expect(visible({ background: { type: 'tech' } }, 'bg', 'background.divider_pct')).toBe(true);
  expect(visible({ background: { type: 'color' } }, 'bg', 'background.divider_pct')).toBe(false);
  expect(visible({ background: { type: 'video' } }, 'bg', 'background.path')).toBe(true);
  expect(visible({ background: { type: 'tech' } }, 'bg', 'background.path')).toBe(false);
});

test('visibleIf_uses_the_referenced_default_when_the_value_is_missing', () => {
  expect(visible({}, 'bg', 'background.divider_pct')).toBe(true);
  expect(visible({}, 'bg', 'background.path')).toBe(false);
  expect(visible({}, 'panels', 'about_anim')).toBe(true);
});

test('visibleIf_reads_template_scope_values_from_the_namespace', () => {
  expect(visible({ t2: { about_on: false } }, 'panels', 'about_anim')).toBe(false);
  expect(visible({ about_on: false }, 'panels', 'about_anim')).toBe(true); // root key is not the template's
});
