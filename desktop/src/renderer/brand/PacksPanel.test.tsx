// The packs panel: installing into the project, adding an installed style to the gallery, and exporting with a licence.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PacksPanel } from './PacksPanel';
import type { PacksBridge, SavedStyle } from './PacksPanel';

afterEach(cleanup);

const INSTALLED = {
  folder: '/p/packs/orange',
  name: 'Orange Pack',
  version: 2,
  license: 'CC-BY-4.0',
  notes: '',
  styles: [{ name: 'Orange', path: 'styles/Orange.json' }],
  fonts: [],
  images: [],
  error: null,
};

const SAVED: SavedStyle[] = [
  { id: 1, name: 'Orange', saved: true, path: '/styles/Orange.json' },
  { id: 3, name: 'Bold', saved: false },
];

function harness(script: Partial<PacksBridge> = {}) {
  const lists = [{ dir: '/p/packs', packs: [] as typeof INSTALLED[] }, { dir: '/p/packs', packs: [INSTALLED] }];
  let listed = 0;
  const bridge: PacksBridge = {
    list: vi.fn(async (dir: string) => ({ ok: true as const, result: lists[Math.min(listed++, 1)] ?? { dir, packs: [] } })),
    install: vi.fn(async () => ({ ok: true as const, result: { name: 'Orange Pack', license: 'CC-BY-4.0', files: ['styles/Orange.json'] } })),
    saveStyle: vi.fn(async () => ({ ok: true as const, result: { path: '/styles/Orange.json' } })),
    savedStyles: vi.fn(async () => ({ ok: true as const, result: { templates: SAVED } })),
    exportPack: vi.fn(async (request: { path: string }) => ({ ok: true as const, result: { path: request.path, document: {} } })),
    pick: vi.fn(async () => ({ ok: true as const, result: '/downloads/Orange Pack.mtpack' })),
    ...script,
  };
  return { bridge };
}

describe('PacksPanel', () => {
  it('says there is nothing installed in a new project, and cannot install without one', async () => {
    const { bridge } = harness();
    render(<PacksPanel folder={null} bridge={bridge} />);
    const install = screen.getByText('Install pack...') as HTMLButtonElement;
    expect(install.disabled).toBe(true);
    expect(install.title).toContain('open or save a project first');
    await waitFor(() => expect(bridge.list).not.toHaveBeenCalled());
  });

  it('installs a pack into <project>/packs/<file name> and shows its licence', async () => {
    const { bridge } = harness();
    render(<PacksPanel folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Install pack...'));
    await waitFor(() => expect(bridge.install).toHaveBeenCalledWith('/downloads/Orange Pack.mtpack', '/p/packs/Orange Pack'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('licence: CC-BY-4.0'));
    // The list is read again after installing, so the pack appears from the folder rather than from the answer.
    await waitFor(() => expect(screen.getByText(/Orange Pack v2/)).toBeTruthy());
  });

  it('shows the engine code when a pack is refused, and adds nothing', async () => {
    const { bridge } = harness({
      install: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'PACK_NO_LICENSE', message: 'the pack has no licence field, so it is not safe to install' },
      })),
    });
    render(<PacksPanel folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Install pack...'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('PACK_NO_LICENSE'));
  });

  it('adds an installed style to the gallery by its member path', async () => {
    const { bridge } = harness({
      list: vi.fn(async (dir: string) => ({ ok: true as const, result: { dir, packs: [INSTALLED] } })),
    });
    render(<PacksPanel folder="/p" bridge={bridge} />);
    await waitFor(() => expect(screen.getByText('Add to my styles')).toBeTruthy());
    fireEvent.click(screen.getByText('Add to my styles'));
    await waitFor(() => expect(bridge.saveStyle).toHaveBeenCalledWith('/p/packs/orange', 'styles/Orange.json'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('/styles/Orange.json'));
  });

  it('offers only saved styles for export, and writes the pack with the chosen ones', async () => {
    const { bridge } = harness();
    render(<PacksPanel folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Export my styles as a pack...'));
    await waitFor(() => expect(screen.getByLabelText('Include Orange')).toBeTruthy());
    expect(screen.queryByLabelText('Include Bold')).toBeNull();
    fireEvent.change(screen.getByLabelText('Pack name'), { target: { value: 'My Pack' } });
    fireEvent.change(screen.getByLabelText('Licence'), { target: { value: 'all rights reserved' } });
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: '3' } });
    fireEvent.click(screen.getByText('Write pack'));
    await waitFor(() => expect(bridge.exportPack).toHaveBeenCalled());
    expect(vi.mocked(bridge.exportPack).mock.calls[0][0]).toEqual({
      path: '/p/packs/My Pack-v3.mtpack',
      name: 'My Pack',
      styles: ['/styles/Orange.json'],
      license: 'all rights reserved',
      version: 3,
      notes: '',
    });
  });

  it('will not write a pack without a licence, and says so', async () => {
    const { bridge } = harness();
    render(<PacksPanel folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Export my styles as a pack...'));
    await waitFor(() => expect(screen.getByLabelText('Pack name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Pack name'), { target: { value: 'My Pack' } });
    const write = screen.getByText('Write pack') as HTMLButtonElement;
    expect(write.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('A pack needs a licence');
    expect(bridge.exportPack).not.toHaveBeenCalled();
  });

  it('drops a style from the export when it is unchecked', async () => {
    const { bridge } = harness();
    render(<PacksPanel folder="/p" bridge={bridge} />);
    fireEvent.click(screen.getByText('Export my styles as a pack...'));
    await waitFor(() => expect(screen.getByLabelText('Include Orange')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Include Orange'));
    fireEvent.change(screen.getByLabelText('Pack name'), { target: { value: 'My Pack' } });
    fireEvent.change(screen.getByLabelText('Licence'), { target: { value: 'MIT' } });
    expect((screen.getByText('Write pack') as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.exportPack).not.toHaveBeenCalled();
  });

  it('renders the installed pack and its controls at the widths we use', async () => {
    const { bridge } = harness({
      list: vi.fn(async (dir: string) => ({ ok: true as const, result: { dir, packs: [INSTALLED] } })),
    });
    for (const width of [1024, 1280, 1440]) {
      cleanup();
      render(
        <div style={{ width }}>
          <PacksPanel folder="/p" bridge={bridge} />
        </div>,
      );
      expect(screen.getByTestId('packs-panel')).toBeTruthy();
      expect(screen.getByText('Install pack...')).toBeTruthy();
      expect(screen.getByText('Export my styles as a pack...')).toBeTruthy();
      await waitFor(() => expect(screen.getByText(/Orange Pack v2/)).toBeTruthy());
      expect(screen.getByText('Add to my styles')).toBeTruthy();
    }
  });
});
