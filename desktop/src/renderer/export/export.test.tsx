// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../src/i18n';
import { ExportDialog, validateExport } from './ExportDialog';
import type { ExportForm } from './ExportDialog';
import type { MantegleApi, MantegleQueueApi, QueueJob } from '../../shared/ipc';

afterEach(cleanup);

const form = (over: Partial<ExportForm> = {}): ExportForm => ({
  preset: 'youtube_1080p',
  encoder: 'cpu',
  bestQuality: false,
  outputDir: '/out',
  fileName: '{project}_{preset}',
  quickTest: false,
  start: '0',
  end: '10',
  ...over,
});
const failed: QueueJob = {
  id: 'q9',
  project: '/p',
  title: 'a.mp4',
  state: 'failed',
  progress: 30,
  eta: null,
  outputPath: '/out/a.mp4',
  preset: 'shorts',
  encoder: 'cpu',
  bestQuality: false,
  quickTest: false,
  error: { code: 'RENDER_FAILED', message: 'ffmpeg exited' },
  warnings: [],
  createdAt: 1,
  startedAt: 1,
  finishedAt: 2,
};

function setup(jobs: QueueJob[] = []) {
  const invoke = vi.fn(async (method: string, _params?: unknown) => {
    switch (method) {
      case 'list':
        return { ok: true, result: { jobs, paused: false } };
      case 'pickFolder':
        return { ok: true, result: '/out' };
      case 'enqueue':
        return { ok: true, result: { ...failed, id: 'q1', state: 'pending', error: null } };
      case 'log':
        return { ok: true, result: 'LOG TEXT' };
      default:
        return { ok: true, result: true };
    }
  });
  const queue = { invoke, onChange: () => () => undefined } as unknown as MantegleQueueApi;
  const rpc = {
    invoke: vi.fn(async (m: string) =>
      m === 'list_presets'
        ? {
            ok: true,
            result: { presets: [{ name: 'youtube_1080p' }, { name: 'shorts' }], encoders: [], default_encoder: 'cpu' },
          }
        : {
            ok: true,
            result: { ffmpeg: true, platform: 'win32', encoders: [], usable: ['h264_nvenc'], best: 'h264_nvenc', error: null },
          },
    ),
  } as unknown as MantegleApi['rpc'];
  const project = { key: '/p', name: 'p', job: { schema_version: 1 } };
  render(<ExportDialog project={project} rpc={rpc} queue={queue} />);
  return { invoke };
}

describe('export dialog', () => {
  it('validation rejects a missing folder, a bad template and a bad quick-test range', () => {
    expect(validateExport(form(), true)).toEqual([]);
    expect(validateExport(form({ outputDir: ' ' }), true)).toContain('noFolder');
    expect(validateExport(form({ fileName: 'a/b' }), true)).toContain('template');
    expect(validateExport(form({ quickTest: true, start: '5', end: '2' }), true)).toContain('range');
    expect(validateExport(form(), false)).toContain('noProject');
  });

  it('an invalid configuration never reaches the queue', async () => {
    const { invoke } = setup();
    fireEvent.click(screen.getByText('Add to queue'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('output folder');
    expect(invoke.mock.calls.some((c) => c[0] === 'enqueue')).toBe(false);
  });

  it('sends the chosen preset, encoder and folder when enqueueing', async () => {
    const { invoke } = setup();
    await screen.findByRole('option', { name: 'shorts' });
    await screen.findByRole('option', { name: 'h264_nvenc' });
    fireEvent.change(screen.getByLabelText('Preset'), { target: { value: 'shorts' } });
    fireEvent.change(screen.getByLabelText('Encoder'), { target: { value: 'h264_nvenc' } });
    fireEvent.click(screen.getByText('Browse…'));
    await waitFor(() => expect((screen.getByLabelText('Output folder') as HTMLInputElement).value).toBe('/out'));
    fireEvent.click(screen.getByText('Add to queue'));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'enqueue',
        expect.objectContaining({ preset: 'shorts', encoder: 'h264_nvenc', outputDir: '/out', project: '/p' }),
      ),
    );
  });

  it('shows the error of a failed job and copies its log', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup([failed]);
    expect((await screen.findByTestId('job-q9')).textContent).toContain('RENDER_FAILED: ffmpeg exited');
    fireEvent.click(screen.getByText('Copy log'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('LOG TEXT'));
  });
});
