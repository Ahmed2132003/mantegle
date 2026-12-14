// The first-run wizard: the four checks, what blocks, and what the button does.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FirstRunWizard } from './FirstRunWizard';
import type { WizardBridge } from './FirstRunWizard';

afterEach(cleanup);

function harness(script: Partial<WizardBridge> = {}) {
  const bridge: WizardBridge = {
    hello: vi.fn(async () => ({
      ok: true as const,
      result: { ffmpeg_path: '/opt/ffmpeg', ffprobe_path: '/opt/ffprobe', raqm: true, arabic_mode: 'raqm' },
    })),
    fonts: vi.fn(async () => ({ ok: true as const, result: { fonts: [{ name: 'Cairo' }] } })),
    models: vi.fn(async () => ({
      ok: true as const,
      result: { models: [{ name: 'base', installed: true }], models_dir: '/models' },
    })),
    ...script,
  };
  return { bridge };
}

describe('FirstRunWizard', () => {
  it('reports a ready machine and lets the person dismiss it', async () => {
    const { bridge } = harness();
    const done = vi.fn();
    render(<FirstRunWizard bridge={bridge} onDone={done} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Ready. Everything this app needs is here.'));
    expect(screen.getByText(/ffmpeg: ok/)).toBeTruthy();
    expect(screen.getByText(/Arabic text shaping \(raqm\): ok/)).toBeTruthy();
    fireEvent.click(screen.getByText('Done, do not show this again'));
    expect(done).toHaveBeenCalled();
  });

  it('blocks without ffmpeg, and says so in the footer', async () => {
    const { bridge } = harness({
      hello: vi.fn(async () => ({ ok: true as const, result: { ffmpeg_path: null, ffprobe_path: null, raqm: false, arabic_mode: 'reshape' } })),
    });
    render(<FirstRunWizard bridge={bridge} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Not ready'));
    expect((screen.getByText('Done, do not show this again') as HTMLButtonElement).disabled).toBe(true);
  });

  it('reports raqm and models without blocking', async () => {
    const { bridge } = harness({
      hello: vi.fn(async () => ({ ok: true as const, result: { ffmpeg_path: '/opt/ffmpeg', ffprobe_path: '/opt/ffprobe', raqm: false, arabic_mode: 'reshape' } })),
      models: vi.fn(async () => ({ ok: true as const, result: { models: [{ name: 'base', installed: false }], models_dir: '/models' } })),
    });
    render(<FirstRunWizard bridge={bridge} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Worth knowing'));
    expect(screen.getByText(/shaping falls back to reshape/)).toBeTruthy();
    expect(screen.getByText(/none yet in \/models \(base can be downloaded later\)/)).toBeTruthy();
    expect((screen.getByText('Done, do not show this again') as HTMLButtonElement).disabled).toBe(false);
  });

  it('says when a check could not run at all', async () => {
    const { bridge } = harness({
      hello: vi.fn(async () => ({ ok: false as const, error: { code: 'SPAWN_FAILED', message: 'no engine' } })),
    });
    render(<FirstRunWizard bridge={bridge} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('SPAWN_FAILED'));
  });
});
