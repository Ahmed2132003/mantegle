// Cloud sync in the editor (P51B): push the open project, open one from the cloud, and settle a conflict by choosing.
//
// The panel owns no HTTP: it asks the main process through `mantegleCloud` (an allowlisted action), and every answer is a
// CloudOutcome. The bridge is injected so the panel is tested without Electron.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { CloudOutcome, CloudRequest } from '../../shared/ipc';

export interface CloudBridge {
  invoke(request: CloudRequest): Promise<CloudOutcome>;
}

export interface CloudProject {
  /** The project folder on disk, when a project is open. */
  folder: string | null;
  /** The project's id on the server; the panel keeps it once it knows it. */
  projectId: string | null;
  version: number;
}

const defaultBridge: CloudBridge = {
  invoke: (request) =>
    (
      window as unknown as { mantegleCloud?: { invoke: (r: CloudRequest) => Promise<CloudOutcome> } }
    ).mantegleCloud?.invoke(request) ??
    Promise.resolve({ kind: 'failed', status: 0, detail: 'the cloud bridge is not available' }),
};

export function CloudSyncPanel({
  project,
  bridge = defaultBridge,
  style,
  onProjectId,
}: {
  project: CloudProject;
  bridge?: CloudBridge;
  style?: CSSProperties;
  /** Called when the id becomes known, so the project file can remember it instead of the user pasting it again. */
  onProjectId?: (id: string) => void;
}): JSX.Element {
  const [projectId, setProjectId] = useState<string | null>(project.projectId);

  // The project can be opened (or re-opened) after this panel mounted: follow the project, not the first render.
  useEffect(() => {
    setProjectId(project.projectId);
  }, [project.projectId]);
  const [outcome, setOutcome] = useState<CloudOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (request: CloudRequest): Promise<void> => {
    setBusy(true);
    setOutcome(null);
    try {
      const result = await bridge.invoke(request);
      setOutcome(result);
      if (result.kind === 'imported' || result.kind === 'pushed') {
        setProjectId(result.projectId);
        if (result.projectId) onProjectId?.(result.projectId);
      }
    } catch (error) {
      setOutcome({ kind: 'failed', status: 0, detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const canPush = Boolean(project.folder && projectId) && !busy;
  const canOpen = Boolean(projectId) && !busy;

  return (
    <section
      aria-label="cloud sync"
      data-testid="cloud-sync-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, ...style }}
    >
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span>Cloud project</span>
        <input
          aria-label="cloud project id"
          value={projectId ?? ''}
          placeholder="project id"
          onChange={(event) => setProjectId(event.target.value.trim() || null)}
          onBlur={() => {
            if (projectId) onProjectId?.(projectId);
          }}
          style={{ flex: 1, minWidth: 0 }}
        />
      </label>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={!canPush}
          title={project.folder ? undefined : 'open or save a project first'}
          onClick={() => {
            if (project.folder && projectId) {
              void run({ action: 'push', folder: project.folder, projectId, version: project.version });
            }
          }}
        >
          Push to cloud
        </button>
        <button
          type="button"
          disabled={!canOpen || !project.folder}
          title={project.folder ? undefined : 'open a project folder first'}
          onClick={() => {
            if (projectId && project.folder) void run({ action: 'open', projectId, into: project.folder });
          }}
        >
          Open from cloud
        </button>
        <button
          type="button"
          disabled={!project.folder || busy}
          title={project.folder ? undefined : 'open or save a project first'}
          onClick={() => {
            if (project.folder) void run({ action: 'import', folder: project.folder, version: project.version });
          }}
        >
          Upload as new project
        </button>
      </div>
      {busy && <p role="status">Talking to the cloud...</p>}
      {outcome && (
        <CloudOutcomeLine outcome={outcome} onChoose={run} busy={busy} folder={project.folder} version={project.version} />
      )}
    </section>
  );
}

function CloudOutcomeLine({
  outcome,
  onChoose,
  busy,
  folder,
  version,
}: {
  outcome: CloudOutcome;
  onChoose: (request: CloudRequest) => Promise<void>;
  busy: boolean;
  folder: string | null;
  version: number;
}): JSX.Element {
  if (outcome.kind === 'pushed') {
    return <p role="status">Pushed as version {outcome.version}.</p>;
  }
  if (outcome.kind === 'imported') {
    return <p role="status">Uploaded as a new project (version {outcome.version}).</p>;
  }
  if (outcome.kind === 'conflict') {
    return (
      <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span>{outcome.detail}</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={busy || !folder}
            onClick={() => {
              // Keeping mine: the incoming work goes up as its own project; the server copy is untouched.
              if (folder) void onChoose({ action: 'import', folder, version });
            }}
          >
            Keep mine as a copy
          </button>
          <span>or open the server copy (version {outcome.version}) from the cloud.</span>
        </div>
      </div>
    );
  }
  return <p role="alert">{outcome.detail}</p>;
}
