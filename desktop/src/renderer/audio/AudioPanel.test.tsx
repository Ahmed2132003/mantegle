// Audio panel (P34): every control is one undoable project edit, and off removes the key.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { produce } from 'immer';
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import { AudioPanel } from './AudioPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

afterEach(cleanup);

function harness(job: Record<string, unknown> = {}) {
  const state = { data: { version: 1, job, ui: {}, media: [] } as ProjectData };
  const edits: number[] = [];
  const edit = (recipe: (draft: Draft<ProjectData>) => void): void => {
    edits.push(1);
    state.data = produce(state.data, recipe);
  };
  return { state, edits, edit };
}

const audioOf = (s: { data: ProjectData }): Record<string, unknown> | undefined =>
  s.data.job['audio'] as Record<string, unknown> | undefined;

describe('AudioPanel', () => {
  it('turns the chain on in one edit', () => {
    const h = harness();
    const view = render(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    fireEvent.click(screen.getByTestId('audio-on'));
    expect(h.edits).toHaveLength(1);
    expect(audioOf(h.state)?.['on']).toBe(true);
    view.rerender(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    expect(screen.getByTestId('audio-summary').textContent).toContain('loudnorm');
  });

  it('sets the loudness target and the voice preset', () => {
    const h = harness({ audio: { on: true } });
    render(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    fireEvent.change(screen.getByTestId('audio-loudnorm-target'), { target: { value: '-18' } });
    fireEvent.change(screen.getByTestId('audio-voice'), { target: { value: 'podcast' } });
    const audio = audioOf(h.state)!;
    expect((audio['loudnorm'] as Record<string, unknown>)['target_lufs']).toBe(-18);
    expect((audio['voice'] as Record<string, unknown>)['preset']).toBe('podcast');
    expect(h.edits).toHaveLength(2);
  });

  it('adds a music file with ducking and shows the level row', () => {
    const h = harness({ audio: { on: true } });
    const view = render(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    fireEvent.change(screen.getByTestId('audio-music-path'), { target: { value: 'C:/m.mp3' } });
    const audio = audioOf(h.state)!;
    expect((audio['music'] as Record<string, unknown>)['path']).toBe('C:/m.mp3');
    view.rerender(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    expect(screen.getByTestId('audio-levels').textContent).toContain('music');
  });

  it('turning the chain off removes the key', () => {
    const h = harness({ audio: { on: true, music: { path: 'm.mp3' } } });
    const view = render(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    fireEvent.click(screen.getByTestId('audio-on'));
    expect(audioOf(h.state)).toBeUndefined();
    view.rerender(<AudioPanel project={{ job: h.state.data.job }} edit={h.edit} />);
    expect(screen.getByTestId('audio-summary').textContent).toBe('off');
  });
});
