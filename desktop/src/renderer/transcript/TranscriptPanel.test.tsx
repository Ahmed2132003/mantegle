// Transcript panel (P30): word selection -> one undoable EDL edit, and the suggested-cuts review list.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import { TranscriptPanel } from './TranscriptPanel';

afterEach(cleanup);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts && opts.count !== undefined ? `${key}:${opts.count}` : key,
  }),
}));

const WORDS = JSON.stringify({
  version: 1,
  duration: 4,
  words: [
    { start: 0, end: 0.5, text: 'واحد' },
    { start: 0.5, end: 1.0, text: 'اتنين' },
    { start: 2.0, end: 2.5, text: 'تلاتة' },
  ],
});

function harness() {
  const state: { data: ProjectData } = {
    data: {
      version: 1,
      job: { video: '/p/v.mp4', captions: [{ words_json: '/p/words.json' }] },
      ui: {},
      media: [],
    },
  };
  const edits: string[] = [];
  const edit = (recipe: (draft: Draft<ProjectData>) => void): void => {
    edits.push('edit');
    state.data = produce(state.data, recipe);
  };
  const io = { readText: vi.fn(async () => WORDS) };
  return { state, edits, edit, io };
}

const edl = (s: { data: ProjectData }): unknown => s.data.job['edl'];

describe('TranscriptPanel', () => {
  it('lists the transcript words', async () => {
    const h = harness();
    render(
      <TranscriptPanel
        project={{ job: h.state.data.job, folder: '/p' }}
        edit={h.edit}
        io={h.io}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('word-2')).toBeTruthy());
    expect(screen.getByTestId('word-0').textContent).toContain('واحد');
  });

  it('turns a word selection into one EDL edit that removes that range', async () => {
    const h = harness();
    render(
      <TranscriptPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} io={h.io} />,
    );
    await waitFor(() => expect(screen.getByTestId('word-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('word-0'));
    fireEvent.click(screen.getByTestId('word-1'), { shiftKey: true });
    fireEvent.click(screen.getByText('transcript.deleteSelection'));

    expect(h.edits).toHaveLength(1);
    expect(edl(h.state)).toEqual({ segments: [{ src_in: 1, src_out: 4, speed: 1 }] });
  });

  it('lists the current cuts and restores one', async () => {
    const h = harness();
    h.state.data.job['edl'] = {
      segments: [
        { src_in: 0, src_out: 1 },
        { src_in: 2, src_out: 4 },
      ],
    };
    render(
      <TranscriptPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} io={h.io} />,
    );
    await waitFor(() => expect(screen.getByTestId('transcript-cuts')).toBeTruthy());
    expect(screen.getByTestId('transcript-cuts').textContent).toContain('1.00');
    fireEvent.click(screen.getByText('transcript.restore'));
    expect(h.edits).toHaveLength(1);
    expect(edl(h.state)).toEqual({ segments: [{ src_in: 0, src_out: 4, speed: 1 }] });
  });

  it('shows the suggested cuts and applies them on accept all', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({
      ok: true,
      result: {
        cuts: [
          { start: 1.0, end: 2.0, reason: 'silence', confidence: 1, detail: '1.00 s silent' },
          { start: 2.5, end: 3.0, reason: 'filler', confidence: 0.9, detail: 'يعني' },
        ],
      },
    }));
    render(
      <TranscriptPanel
        project={{ job: h.state.data.job, folder: '/p' }}
        edit={h.edit}
        io={h.io}
        rpc={() => ({ invoke }) as never}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('word-0')).toBeTruthy());
    fireEvent.click(screen.getByText('transcript.suggest'));
    await waitFor(() => expect(screen.getByTestId('review-1')).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith(
      'suggest_cuts',
      expect.objectContaining({ path: '/p/v.mp4', words: '/p/words.json' }),
    );

    fireEvent.click(screen.getByText('transcript.acceptAll'));
    expect(edl(h.state)).toEqual({
      segments: [
        { src_in: 0, src_out: 1, speed: 1 },
        { src_in: 2, src_out: 2.5, speed: 1 },
        { src_in: 3, src_out: 4, speed: 1 },
      ],
    });
  });

  it('jumps the preview to a cut', async () => {
    const h = harness();
    const onJump = vi.fn();
    h.state.data.job['edl'] = {
      segments: [
        { src_in: 0, src_out: 1 },
        { src_in: 2, src_out: 4 },
      ],
    };
    render(
      <TranscriptPanel
        project={{ job: h.state.data.job, folder: '/p' }}
        edit={h.edit}
        io={h.io}
        onJump={onJump}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('transcript-cuts')).toBeTruthy());
    fireEvent.click(screen.getAllByText('transcript.jump')[0]);
    expect(onJump).toHaveBeenCalledWith(1);
  });
});
