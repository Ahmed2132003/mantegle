// @vitest-environment jsdom
// A panel's own content must scroll inside the panel instead of being clipped by it, and the
// title and hint must stay put above the scrolling area. jsdom has no layout, so the structure is
// checked on the DOM and the scrolling contract on the stylesheet that carries it.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { InspectorPanel, MediaPanel, PreviewPanel } from './Panels';

afterEach(cleanup);

/** theme.css, whether vitest runs from desktop/ (the usual) or from the repo root. */
function readThemeCss(): string {
  for (const rel of [
    'src/renderer/src/styles/theme.css',
    'desktop/src/renderer/src/styles/theme.css',
  ]) {
    const file = resolve(process.cwd(), rel);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  throw new Error(`theme.css not found from ${process.cwd()}`);
}

const themeCss = readThemeCss();

/** The declarations of one top-level rule, without its selector. */
function ruleBody(selector: string): string {
  const start = themeCss.indexOf(`${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  const open = themeCss.indexOf('{', start);
  const close = themeCss.indexOf('}', open);
  return themeCss.slice(open + 1, close);
}

test('media_panel_scrolls_its_own_content', () => {
  render(<MediaPanel />);
  const panel = screen.getByTestId('media-panel');
  const content = panel.querySelector('.panel__content');
  expect(content).not.toBeNull();
  // Everything the panel shows below the hint lives in the scroll region, templates included.
  expect(content!.contains(screen.getByTestId('media-bin'))).toBe(true);
  expect(content!.contains(screen.getByTestId('template-gallery'))).toBe(true);
  expect(content!.contains(screen.getByTestId('gallery-list'))).toBe(true);
});

test('panel_title_and_hint_stay_out_of_the_scroll_region', () => {
  render(<MediaPanel />);
  const panel = screen.getByTestId('media-panel');
  const title = panel.querySelector('.panel__title')!;
  const hint = panel.querySelector('.panel__body')!;
  const content = panel.querySelector('.panel__content')!;
  expect(content.contains(title)).toBe(false);
  expect(content.contains(hint)).toBe(false);
  // The hint comes before the scroll region, so it stays above it.
  expect(hint.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('inspector_panel_scrolls_its_own_content', () => {
  render(<InspectorPanel />);
  const panel = screen.getByTestId('inspector-panel');
  const content = panel.querySelector('.panel__content');
  expect(content).not.toBeNull();
  expect(content!.contains(screen.getByTestId('logs-panel'))).toBe(true);
});

test('panel_without_content_keeps_its_hint_filling_the_panel', () => {
  render(<PreviewPanel />);
  const panel = screen.getByTestId('preview-panel');
  expect(panel.querySelector('.panel__content')).toBeNull();
  expect(panel.lastElementChild?.className).toBe('panel__body');
});

test('panel_content_rule_scrolls_and_the_panel_still_clips', () => {
  const content = ruleBody('.panel__content');
  expect(content).toContain('overflow: auto');
  expect(content).toContain('min-height: 0');
  expect(content).toContain('flex: 1 1 auto');
  // The panel itself keeps clipping, so the content region is what scrolls.
  expect(ruleBody('.panel')).toContain('overflow: hidden');
  // The hint no longer grows when content follows it.
  expect(ruleBody('.panel__body')).toContain('flex: 0 0 auto');
});
