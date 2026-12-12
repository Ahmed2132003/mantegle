// B-roll panel (P36): offline state, suggestions from the engine, insertion into the job, attribution export.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import { BrollPanel } from './BrollPanel';
import { PEXELS_KEY_STORAGE } from './brollModel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count !== undefined ? `${k}:${o.count}` : k) }),
}));

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

const WORDS = JSON.stringify({ version: 1, duration: 10, words: [{ start: 0, end: 1, text: 'laptop' }] });

function harness(job: Record<string, unknown> = { template_id: 5, video: '/p/v.mp4', captions: [{ words_json: '/p/w.json' }] }) {
  const state = { data: { version: 1, job, ui: {}, media: [] } as ProjectData };
  const edits: number[] = [];
  const edit = (recipe: (draft: Draft<ProjectData>) => void): void => {
    edits.push(1);
    state.data = produce(state.data, recipe);
  };
  return { state, edits, edit };
}

const RESULT = {
  suggestions: [{ start: 2, end: 4, query: 'laptop fast',
                  candidates: [{ id: '1', thumb: 'https://img/1.jpg', preview_url: 'https://cdn/1.mp4',
                                 license: 'Pexels License', duration: 9, source: 'pexels', credit: 'Ali' }] }],
};

describe('BrollPanel', () => {
  it('is offline until there is a provider', () => {
    const h = harness();
    render(<BrollPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit} io={{ readText: async () => WORDS }} />);
    // no engine at all is reported before "no provider": the engine is the first thing that is missing
    expect(screen.getByTestId('broll-offline').textContent).toBe('broll.offline.engineDown');
    expect((screen.getByTestId('broll-suggest') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says the key is missing when Pexels is chosen without one', () => {
    const h = harness();
    window.localStorage.setItem(PEXELS_KEY_STORAGE, '');
    render(<BrollPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit}
                       io={{ readText: async () => WORDS }} rpc={() => ({ invoke: vi.fn() }) as never} />);
    expect(screen.getByTestId('broll-offline').textContent).toBe('broll.offline.noProvider');
  });

  it('lists the suggestions and inserts one as the T4 b-roll module', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({ ok: true, result: RESULT }));
    render(<BrollPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit}
                       io={{ readText: async () => WORDS }} rpc={() => ({ invoke }) as never} />);
    fireEvent.change(screen.getByTestId('broll-key'), { target: { value: 'KEY' } });
    await waitFor(() => expect((screen.getByTestId('broll-suggest') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('broll-suggest'));
    await waitFor(() => expect(screen.getByTestId('broll-row-0')).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith('suggest_broll', expect.objectContaining({
      provider: { kind: 'pexels', api_key: 'KEY' },
    }));
    expect(screen.getByTestId('broll-license-0-0').textContent).toBe('Pexels License');

    fireEvent.click(screen.getByTestId('broll-insert-0-0'));
    expect(h.edits).toHaveLength(1);
    const broll = (h.state.data.job['t4'] as Record<string, unknown>)['broll'] as Record<string, unknown>;
    expect(broll['media']).toBe('https://cdn/1.mp4');
    expect(broll['start']).toBe(2);
    expect(broll['hold']).toBe(2);
    expect(screen.getByTestId('broll-inserted').textContent).toBe('broll.insertedCount:1');
  });

  it('exports the attribution of what was inserted', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({ ok: true, result: RESULT }));
    const onExportAttribution = vi.fn();
    render(<BrollPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit}
                       io={{ readText: async () => WORDS }} rpc={() => ({ invoke }) as never}
                       onExportAttribution={onExportAttribution} />);
    fireEvent.change(screen.getByTestId('broll-key'), { target: { value: 'KEY' } });
    await waitFor(() => expect((screen.getByTestId('broll-suggest') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('broll-suggest'));
    await waitFor(() => expect(screen.getByTestId('broll-row-0')).toBeTruthy());
    fireEvent.click(screen.getByTestId('broll-insert-0-0'));
    fireEvent.click(screen.getByTestId('broll-export-csv'));
    expect(onExportAttribution).toHaveBeenCalledWith('broll-attribution.csv', expect.stringContaining('Pexels License'));
  });

  it('shows the engine error when the search fails', async () => {
    const h = harness();
    const invoke = vi.fn(async () => ({ ok: false, error: { code: 'NO_API_KEY', message: 'no key' } }));
    render(<BrollPanel project={{ job: h.state.data.job, folder: '/p' }} edit={h.edit}
                       io={{ readText: async () => WORDS }} rpc={() => ({ invoke }) as never} />);
    fireEvent.change(screen.getByTestId('broll-key'), { target: { value: 'KEY' } });
    await waitFor(() => expect((screen.getByTestId('broll-suggest') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('broll-suggest'));
    await waitFor(() => expect(screen.getByTestId('broll-error')).toBeTruthy());
    expect(screen.getByTestId('broll-error').textContent).toBe('broll.offline.noKey');
  });
});
