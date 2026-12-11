// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '../src/i18n';
import type { PreviewRpc } from '../preview/previewSupport';
import { Timeline } from './Timeline';

afterEach(cleanup);

const project = {
  job: {
    texts: [
      { text: 'A', start: 1, end: 2 },
      { text: 'B', trigger: 'hello' },
    ],
  },
  folder: null,
  media: [],
};
const invoke = vi.fn(async (_method: string, params: { job: typeof project.job }) => ({
  ok: true,
  result: {
    duration: 10,
    caption_groups: [],
    items: params.job.texts.map((x) =>
      'trigger' in x ? { start: 4, end: 5 } : { start: 1, end: 2 },
    ),
  },
}));
const rpc = () => ({ invoke }) as unknown as PreviewRpc;

const drag = (key: string, dx: number) => {
  fireEvent(
    screen.getByTestId(`timeline-item-${key}`),
    new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100 }),
  );
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100 + dx }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 100 + dx }));
  });
};

it('shows resolved trigger items and confirms before converting them', async () => {
  const edit = vi.fn();
  const confirm = vi.fn(() => false);
  render(<Timeline project={project} rpc={rpc} edit={edit} confirm={confirm} />);
  await waitFor(() =>
    expect(screen.getByTestId('timeline-item-texts:1').getAttribute('data-start')).toBe('4'),
  );
  expect(screen.getByTestId('timeline-badge-texts:1')).toBeTruthy();
  expect(screen.queryByTestId('timeline-badge-texts:0')).toBeNull();
  drag('texts:1', 60);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(edit).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  drag('texts:1', 60);
  expect(edit).toHaveBeenCalledTimes(1);
  expect(edit.mock.calls[0]?.[1]).toEqual({ label: 'timeline.convertTrigger' });
});
