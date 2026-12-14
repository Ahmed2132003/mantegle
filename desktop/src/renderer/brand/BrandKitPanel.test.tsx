// The brand kit panel: what "Apply to project" sends, what it reports back, and what stops it.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BrandKit } from '../../shared/ipc';
import { BrandKitPanel } from './BrandKitPanel';
import type { BrandBridge } from './BrandKitPanel';

afterEach(cleanup);

const KIT: BrandKit = {
  format: 'mtbrand',
  format_version: 1,
  name: 'Ahmed',
  role: 'Developer',
  colours: { accent: '#F56D1F' },
};

function harness(script: Partial<BrandBridge> = {}) {
  const bridge: BrandBridge = {
    read: vi.fn(async () => ({ ok: true as const, result: { brand: KIT, path: '/kits/ahmed.mtbrand' } })),
    apply: vi.fn(async () => ({
      ok: true as const,
      result: {
        job: { template: 5, t4: { nameplate: { name: 'Ahmed', role: 'Developer' } } },
        applied: [
          { token: 'name', path: 'nameplate.name', value: 'Ahmed', scope: 'template' },
          { token: 'role', path: 'nameplate.role', value: 'Developer', scope: 'template' },
        ],
        skipped: ['accent'],
      },
    })),
    save: vi.fn(async (_folder: string, path: string) => ({ ok: true as const, result: { path } })),
    pick: vi.fn(async () => ({ ok: true as const, result: '/kits/ahmed.mtbrand' })),
    ...script,
  };
  return { bridge };
}

describe('BrandKitPanel', () => {
  it('applies the kit to the open job and reports what landed and what it could not', async () => {
    const { bridge } = harness();
    const applied: { job: Record<string, unknown>; kit: BrandKit }[] = [];
    render(
      <BrandKitPanel
        job={{ template: 5 }}
        brand={KIT}
        folder="/projects/mine"
        bridge={bridge}
        onApplied={(job, kit) => applied.push({ job, kit })}
      />,
    );
    fireEvent.click(screen.getByText('Apply to project'));
    await waitFor(() => expect(applied).toHaveLength(1));
    expect(bridge.apply).toHaveBeenCalledWith({ template: 5 }, KIT);
    expect(applied[0].job).toEqual({ template: 5, t4: { nameplate: { name: 'Ahmed', role: 'Developer' } } });
    expect(applied[0].kit).toEqual(KIT);
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('This template has no field for accent'),
    );
  });

  it('cannot apply without a project, and says why', () => {
    const { bridge } = harness();
    render(<BrandKitPanel job={null} brand={null} folder={null} bridge={bridge} />);
    const button = screen.getByText('Apply to project') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toContain('open or save a project first');
  });

  it('stops a colour the engine would refuse, before asking it', () => {
    const { bridge } = harness();
    render(<BrandKitPanel job={{ template: 1 }} brand={KIT} folder="/p" bridge={bridge} />);
    fireEvent.change(screen.getByLabelText('Accent'), { target: { value: 'orange' } });
    const button = screen.getByText('Apply to project') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('accent must be a hex colour');
    expect(bridge.apply).not.toHaveBeenCalled();
  });

  it('fills the form from a brand kit file', async () => {
    const { bridge } = harness();
    render(<BrandKitPanel job={{ template: 1 }} brand={null} folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Open brand kit...'));
    await waitFor(() => expect(bridge.read).toHaveBeenCalledWith('/kits/ahmed.mtbrand'));
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ahmed'));
    expect((screen.getByLabelText('Accent') as HTMLInputElement).value).toBe('#F56D1F');
  });

  it('saves the kit into the project as brands/<name>.mtbrand', async () => {
    const { bridge } = harness();
    render(<BrandKitPanel job={{ template: 1 }} brand={KIT} folder={'C:\\work\\mine'} bridge={bridge} />);
    fireEvent.click(screen.getByText('Save brand kit'));
    await waitFor(() => expect(bridge.save).toHaveBeenCalled());
    const [folder, path, text] = vi.mocked(bridge.save).mock.calls[0];
    expect(folder).toBe('C:\\work\\mine');
    expect(path).toBe('C:\\work\\mine\\brands\\Ahmed.mtbrand');
    expect(JSON.parse(text)).toEqual(KIT);
  });

  it('shows the engine code when a brand kit file is refused', async () => {
    const { bridge } = harness({
      read: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'BRAND_BAD_COLOUR', message: 'accent must be a hex colour' },
      })),
    });
    render(<BrandKitPanel job={{ template: 1 }} brand={null} folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Open brand kit...'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('BRAND_BAD_COLOUR'));
  });

  it('renders its fields and controls at the widths we use', () => {
    const { bridge } = harness();
    for (const width of [1024, 1280, 1440]) {
      cleanup();
      render(
        <div style={{ width }}>
          <BrandKitPanel job={{ template: 5 }} brand={KIT} folder="/p" bridge={bridge} />
        </div>,
      );
      expect(screen.getByTestId('brand-kit-panel')).toBeTruthy();
      for (const label of ['Name', 'Role', 'Tagline', 'Accent', 'Background', 'Text', 'Heading font', 'Body font', 'Logo']) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
      expect(screen.getByText('Apply to project')).toBeTruthy();
      expect(screen.getByText('Save brand kit')).toBeTruthy();
      expect(screen.getByText('Open brand kit...')).toBeTruthy();
    }
  });
});
