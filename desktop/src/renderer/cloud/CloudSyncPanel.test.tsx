// The cloud panel: what each control asks for, what a conflict offers, and that it renders at the widths we use.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CloudOutcome, CloudRequest } from '../../shared/ipc';
import { CloudSyncPanel } from './CloudSyncPanel';

afterEach(cleanup);

function harness(outcomes: CloudOutcome[], project: { folder: string | null; projectId: string | null; version: number }) {
  const asked: CloudRequest[] = [];
  const bridge = {
    invoke: vi.fn(async (request: CloudRequest) => {
      asked.push(request);
      return outcomes[asked.length - 1] ?? { kind: 'failed', status: 0, detail: 'no outcome scripted' };
    }),
  };
  return { asked, bridge, project };
}

describe('CloudSyncPanel', () => {
  it('pushes the open project at its version', async () => {
    const { asked, bridge, project } = harness([{ kind: 'pushed', projectId: 'p1', version: 4 }], {
      folder: '/projects/mine',
      projectId: 'p1',
      version: 3,
    });
    render(<CloudSyncPanel project={project} bridge={bridge} />);
    fireEvent.click(screen.getByText('Push to cloud'));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual({ action: 'push', folder: '/projects/mine', projectId: 'p1', version: 3 });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('version 4'));
  });

  it('cannot push without a project folder, and says why', () => {
    const { bridge } = harness([], { folder: null, projectId: 'p1', version: 1 });
    render(<CloudSyncPanel project={{ folder: null, projectId: 'p1', version: 1 }} bridge={bridge} />);
    const push = screen.getByText('Push to cloud') as HTMLButtonElement;
    expect(push.disabled).toBe(true);
    expect(push.title).toContain('open or save a project first');
  });

  it('offers both ways out of a conflict, in the server words', async () => {
    const { asked, bridge, project } = harness(
      [
        {
          kind: 'conflict',
          projectId: 'p1',
          version: 5,
          copyId: 'copy-1',
          detail: 'this device started from version 3 and the project is at version 5; both copies were kept',
        },
        { kind: 'imported', projectId: 'copy-1', version: 1, name: 'copy' },
      ],
      { folder: '/projects/mine', projectId: 'p1', version: 3 },
    );
    render(<CloudSyncPanel project={project} bridge={bridge} />);
    fireEvent.click(screen.getByText('Push to cloud'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('both copies were kept'));
    expect(screen.getByText(/open the server copy \(version 5\)/)).toBeTruthy();
    fireEvent.click(screen.getByText('Keep mine as a copy'));
    await waitFor(() => expect(asked[1]?.action).toBe('import'));
  });

  it('shows the server sentence when the push fails', async () => {
    const { bridge, project } = harness([{ kind: 'failed', status: 400, detail: 'the package has no project.json' }], {
      folder: '/projects/mine',
      projectId: 'p1',
      version: 1,
    });
    render(<CloudSyncPanel project={project} bridge={bridge} />);
    fireEvent.click(screen.getByText('Push to cloud'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('the package has no project.json'));
  });

  it('hands the id to the project once it is known, so it is stored and not pasted again', async () => {
    const ids: string[] = [];
    const { bridge, project } = harness([{ kind: 'imported', projectId: 'new-1', version: 1, name: 'x' }], {
      folder: '/projects/mine',
      projectId: null,
      version: 1,
    });
    render(<CloudSyncPanel project={project} bridge={bridge} onProjectId={(id) => ids.push(id)} />);
    fireEvent.click(screen.getByText('Upload as new project'));
    await waitFor(() => expect(ids).toEqual(['new-1']));
    expect((screen.getByLabelText('cloud project id') as HTMLInputElement).value).toBe('new-1');
  });

  it('follows the project when a different one is opened', () => {
    const { bridge } = harness([], { folder: '/projects/a', projectId: 'p1', version: 1 });
    const { rerender } = render(<CloudSyncPanel project={{ folder: '/projects/a', projectId: 'p1', version: 1 }} bridge={bridge} />);
    expect((screen.getByLabelText('cloud project id') as HTMLInputElement).value).toBe('p1');
    rerender(<CloudSyncPanel project={{ folder: '/projects/b', projectId: 'p2', version: 1 }} bridge={bridge} />);
    expect((screen.getByLabelText('cloud project id') as HTMLInputElement).value).toBe('p2');
  });

  it('renders its controls at the widths we use', async () => {
    const { bridge } = harness([], { folder: '/projects/mine', projectId: 'p1', version: 1 });
    for (const width of [1024, 1280, 1440]) {
      cleanup();
      render(
        <div style={{ width }}>
          <CloudSyncPanel project={{ folder: '/projects/mine', projectId: 'p1', version: 1 }} bridge={bridge} />
        </div>,
      );
      expect(screen.getByTestId('cloud-sync-panel')).toBeTruthy();
      expect(screen.getByText('Push to cloud')).toBeTruthy();
      expect(screen.getByText('Open from cloud')).toBeTruthy();
      expect(screen.getByText('Upload as new project')).toBeTruthy();
      expect((screen.getByLabelText('cloud project id') as HTMLInputElement).value).toBe('p1');
    }
  });
});
