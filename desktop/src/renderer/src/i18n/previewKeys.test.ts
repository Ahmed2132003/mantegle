// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ar, en } from './index';

// The jsdom environment has no file: import.meta.url, so the panel is found from vitest's cwd.
const PANEL = resolve(process.cwd(), 'src/renderer/preview/PreviewPanel.tsx');

/** Every t('key', ...) the preview panel asks for. */
function panelKeys(): string[] {
  const source = readFileSync(PANEL, 'utf8');
  const keys = new Set<string>();
  for (const m of source.matchAll(/(?<![A-Za-z0-9_$])t\(\s*'([A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  for (const m of source.matchAll(/(?<![A-Za-z0-9_$])t\(\s*"([A-Za-z0-9_.]+)"/g)) keys.add(m[1]);
  return [...keys].sort();
}

const lookup = (dict: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => {
    if (node === null || typeof node !== 'object') return undefined;
    return (node as Record<string, unknown>)[part];
  }, dict);

test('the_scan_finds_the_panel_keys', () => {
  expect(existsSync(PANEL)).toBe(true);
  const keys = panelKeys();
  expect(keys.length).toBeGreaterThan(15);
  expect(keys).toContain('preview.play');
  expect(keys).toContain('preview.cancelPreparation');
});

test('every_key_the_preview_panel_uses_exists_in_english_and_arabic', () => {
  const missing: string[] = [];
  for (const key of panelKeys()) {
    for (const [lang, dict] of [
      ['en', en],
      ['ar', ar],
    ] as const) {
      if (typeof lookup(dict, key) !== 'string') missing.push(`${lang}:${key}`);
    }
  }
  expect(missing).toEqual([]);
});

test('the_arabic_preview_strings_are_arabic', () => {
  expect(ar.preview.play).toMatch(/[\u0600-\u06FF]/);
  expect(ar.preview.accurate).toMatch(/[\u0600-\u06FF]/);
});
