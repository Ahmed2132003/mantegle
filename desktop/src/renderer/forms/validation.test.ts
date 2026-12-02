import { expect, test } from 'vitest';
import { parseManifest } from './model';
import type { Manifest } from './model';
import { mapIssues, toIssues } from './validation';

const manifest = (): Manifest => {
  const m = parseManifest({
    template_id: 2,
    groups: [
      {
        id: 'a',
        scope: 'job',
        fields: [
          { path: 'video_box.w', type: 'number' },
          { path: 'captions[].srt', type: 'media' },
          { path: 'cards', type: 'list', advanced: 'raw-json' },
        ],
      },
      { id: 'b', scope: 'template', fields: [{ path: 'accent', type: 'color' }] },
    ],
  });
  if (m === null) throw new Error('fixture must parse');
  return m;
};

const issue = (path: string, message = 'bad') => ({ path, code: 'INVALID_VALUE', message, severity: 'error' });

test('issue_paths_map_to_their_fields_including_indexed_and_template_scope_paths', () => {
  const r = mapIssues(
    [issue('video_box.w'), issue('captions[0].srt'), issue('t2.accent', 'color?')],
    manifest(),
  );
  expect(Object.keys(r.byField).sort()).toEqual(['captions[].srt', 't2.accent', 'video_box.w']);
  expect(r.byField['t2.accent']?.[0]?.message).toBe('color?');
  expect(r.unmapped).toEqual([]);
});

test('a_descendant_issue_belongs_to_the_raw_json_field_that_owns_it', () => {
  const r = mapIssues([issue('cards[1].title')], manifest());
  expect(r.byField['cards']).toHaveLength(1);
});

test('unknown_and_job_level_paths_stay_represented_as_unmapped', () => {
  const r = mapIssues([issue('nope.at.all'), issue(''), issue('video_box')], manifest());
  expect(r.byField).toEqual({});
  expect(r.unmapped).toHaveLength(3);
});

test('mapping_without_a_manifest_keeps_every_issue', () => {
  expect(mapIssues([issue('video_box.w')], null).unmapped).toHaveLength(1);
});

test('toIssues_tolerates_odd_entries_and_level_aliases', () => {
  const out = toIssues(['boom', null, { path: 'x', message: 'm', level: 'WARNING' }, { code: 'C' }]);
  expect(out).toHaveLength(4);
  expect(out[0]).toMatchObject({ message: 'boom', severity: 'error' });
  expect(out[2]).toMatchObject({ path: 'x', severity: 'warning' });
  expect(typeof out[3]?.message).toBe('string');
});
