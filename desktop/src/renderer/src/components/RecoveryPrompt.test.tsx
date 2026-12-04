// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { projectStore } from '../../store';
import { RecoveryPrompt } from './RecoveryPrompt';

beforeEach(async () => {
  await act(async () => {
    await setLanguage('en');
  });
});
afterEach(() => {
  cleanup();
  projectStore.setState({ recovery: null });
});

const snap = { project: {} } as never;

test('hidden_without_a_recovery_snapshot', () => {
  render(<RecoveryPrompt />);
  expect(screen.queryByTestId('recovery-prompt')).toBeNull();
});

test('shown_with_a_snapshot_and_accept_calls_the_store', () => {
  const acceptRecovery = vi.fn(() => Promise.resolve(true));
  projectStore.setState({ recovery: snap, acceptRecovery });
  render(<RecoveryPrompt />);
  expect(screen.getByTestId('recovery-prompt').textContent).toContain('Recover unsaved changes?');
  fireEvent.click(screen.getByTestId('recovery-accept'));
  expect(acceptRecovery).toHaveBeenCalledTimes(1);
});

test('discard_calls_the_store', () => {
  const discardRecovery = vi.fn(() => Promise.resolve(true));
  projectStore.setState({ recovery: snap, discardRecovery });
  render(<RecoveryPrompt />);
  fireEvent.click(screen.getByTestId('recovery-discard'));
  expect(discardRecovery).toHaveBeenCalledTimes(1);
});

test('arabic_labels', async () => {
  await act(async () => {
    await setLanguage('ar');
  });
  projectStore.setState({ recovery: snap });
  render(<RecoveryPrompt />);
  expect(screen.getByTestId('recovery-accept').textContent).toBe('استرجاع');
});
