// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { App } from './App';
import { LANGUAGE_STORAGE_KEY, setLanguage, t } from './i18n';
import { App as MainApp } from './main';

beforeEach(async () => {
  await act(async () => {
    await setLanguage('en');
  });
  window.localStorage.clear();
});

afterEach(cleanup);

function toggleLanguage() {
  fireEvent.click(screen.getByTestId('language-toggle'));
}

test('renders_application_shell', () => {
  render(<App />);
  for (const id of [
    'menu-bar',
    'media-panel',
    'preview-panel',
    'inspector-panel',
    'timeline-panel',
  ]) {
    expect(screen.getByTestId(id)).toBeTruthy();
  }
});

test('renders_menu_bar', () => {
  render(<App />);
  expect(screen.getByTestId('menu-bar').textContent).toContain('File');
});

test('renders_media_panel', () => {
  render(<App />);
  expect(screen.getByTestId('media-panel').textContent).toContain('Media & Templates');
});

test('renders_preview_panel', () => {
  render(<App />);
  expect(screen.getByTestId('preview-panel').textContent).toContain('Preview');
});

test('renders_inspector_panel', () => {
  render(<App />);
  expect(screen.getByTestId('inspector-panel').textContent).toContain('Inspector');
});

test('renders_timeline_placeholder', () => {
  render(<App />);
  expect(screen.getByTestId('timeline-panel').textContent).toContain('Timeline');
});

test('switches_to_arabic', () => {
  render(<App />);
  toggleLanguage();
  expect(screen.getByTestId('media-panel').textContent).toContain('الوسائط والقوالب');
  expect(screen.getByTestId('menu-bar').textContent).toContain('ملف');
  expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ar');
});

test('arabic_enables_rtl', () => {
  render(<App />);
  toggleLanguage();
  expect(document.documentElement.dir).toBe('rtl');
  expect(document.documentElement.lang).toBe('ar');
});

test('switches_to_english', () => {
  render(<App />);
  toggleLanguage();
  toggleLanguage();
  expect(screen.getByTestId('media-panel').textContent).toContain('Media & Templates');
  expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
});

test('english_enables_ltr', () => {
  render(<App />);
  toggleLanguage();
  toggleLanguage();
  expect(document.documentElement.dir).toBe('ltr');
  expect(document.documentElement.lang).toBe('en');
});

test('missing_translation_key_does_not_crash', () => {
  expect(t('does.not.exist')).toBe('does.not.exist');
});

test('splitter_resizes_and_respects_minimum', () => {
  render(<App />);
  const sep = screen.getByTestId('media-splitter');
  const before = Number(sep.getAttribute('aria-valuenow'));
  fireEvent.keyDown(sep, { key: 'ArrowRight' });
  expect(Number(sep.getAttribute('aria-valuenow'))).toBe(before + 16);
  for (let i = 0; i < 20; i += 1) fireEvent.keyDown(sep, { key: 'ArrowLeft' });
  expect(sep.getAttribute('aria-valuenow')).toBe('200');
});

test('preserves_smoke_test', () => {
  expect(MainApp).toBe(App);
  render(<MainApp />);
  expect(screen.getByRole('heading').textContent).toBe('Mantegle');
});
