// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { App } from './main';

afterEach(cleanup);

test('renderer App mounts and shows the title', () => {
  render(<App />);
  expect(screen.getByRole('heading').textContent).toBe('Mantegle');
});
