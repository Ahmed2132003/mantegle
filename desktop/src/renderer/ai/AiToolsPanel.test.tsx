// AI tools panel (P34): capability gating, run -> review -> apply, and the result landing in the job.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import { AiToolsPanel } from './AiToolsPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

afterEach(cleanup);

const WORDS = JSON.stringify({ version: 1, duration: 10, words: [{ start: 0, end: 1, text: 'a' }] });

function harness(job: Record<string, unknown> = { video: '/p/v.mp4', captions: [{ words_json: '/p/w.json' }] }) {
  const state = { data: { version: 1, job, ui: {}, media: [] } as ProjectData };
  const edits: number[] = [];
  const edit = (recipe: (draft: Draft<ProjectData>) => void): void => {
    edits.push(1);
    state.data = produce(state.data, recipe);
  };
  return { state, edits, edit };
}

const ALL = { whisper: true, opencv: true };
const NONE = { whisper: false, opencv: false };

describe('AiToolsPanel', () => {
  it('gates the tools that need an optional dependency', () => {
    const h = harness();
    render(<AiToolsPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} caps={NONE} />);
    expect((screen.getByTestId('ai-run-captions') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('ai-run-reframe') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('ai-gate-captions').textContent).toBe('ai.needsWhisper');
    expect((screen.getByTestId('ai-run-cuts') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('ai-run-zoom') as HTMLButtonElement).disabled).toBe(false);
  });

  it('runs auto-cut, shows the summary and applies it to the EDL', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({
      ok: true,
      result: { cuts: [{ start: 2, end: 4, reason: 'silence', confidence: 1 }], summary: { removed: 2 } },
    }));
    render(<AiToolsPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} caps={ALL}
                         io={{ readText: async () => WORDS }} rpc={() => ({ invoke }) as never} />);
    await waitFor(() => expect(screen.getByTestId('ai-run-cuts')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ai-run-cuts'));
    await waitFor(() => expect(screen.getByTestId('ai-summary-cuts')).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith('suggest_cuts', expect.objectContaining({ path: '/p/v.mp4' }));
    expect(screen.getByTestId('ai-summary-cuts').textContent).toContain('1 suggestions');
    fireEvent.click(screen.getByTestId('ai-apply-cuts'));
    expect(h.edits).toHaveLength(1);
    expect(h.state.data.job['edl']).toBeTruthy();
  });

  it('runs reframe and writes the tracked path into t4.reframe', async () => {
    const h = harness({ video: '/p/v.mp4', t4: { reframe: { on: true, scale: 1.4 } } });
    const invoke = vi.fn(async () => ({
      ok: true,
      result: { detector: 'opencv-haar', hits: 10, keyframes: [{ t: 0, cx: 0.4, cy: 0.4, scale: 0.1 }] },
    }));
    render(<AiToolsPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} caps={ALL}
                         rpc={() => ({ invoke }) as never} />);
    fireEvent.click(screen.getByTestId('ai-run-reframe'));
    await waitFor(() => expect(screen.getByTestId('ai-summary-reframe')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ai-apply-reframe'));
    const t4 = h.state.data.job['t4'] as Record<string, unknown>;
    const reframe = t4['reframe'] as Record<string, unknown>;
    expect(reframe['scale']).toBe(1.4);
    expect((reframe['path'] as Record<string, unknown>)['keyframes']).toHaveLength(1);
  });

  it('shows the engine error instead of pretending it worked', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({ ok: false, error: { code: 'AI_NOT_INSTALLED', message: 'faster-whisper' } }));
    render(<AiToolsPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} caps={ALL}
                         rpc={() => ({ invoke }) as never} />);
    fireEvent.click(screen.getByTestId('ai-run-captions'));
    await waitFor(() => expect(screen.getByTestId('ai-error-captions')).toBeTruthy());
    expect(screen.getByTestId('ai-error-captions').textContent).toBe('faster-whisper');
    expect(h.edits).toHaveLength(0);
  });

  it('offers the settings link', () => {
    const h = harness();
    const onOpenSettings = vi.fn();
    render(<AiToolsPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} caps={ALL}
                         onOpenSettings={onOpenSettings} />);
    fireEvent.click(screen.getByTestId('ai-settings'));
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
