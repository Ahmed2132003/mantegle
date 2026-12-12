import { useStore } from 'zustand';
import { createProjectStore } from './projectStore';
import type { ProjectState } from './projectStore';
import { createMediaStore } from './mediaStore';
import type { MediaBinState } from './mediaStore';

export * from './commandStack';
export * from './mediaStore';
export * from './projectStore';
export * from './menuCommands';
export * from './selectionStore';

/** The app-wide project store; talks to the main process through window.mantegleProject. */
export const projectStore = createProjectStore({ api: () => window.mantegleProject });

export function useProjectStore<T>(selector: (s: ProjectState) => T): T {
  return useStore(projectStore, selector);
}

/** The Media Bin store: probes and processes the media of the open project through window.mantegle.rpc. */
export const mediaStore = createMediaStore({
  project: projectStore,
  rpc: () => window.mantegle?.rpc,
  api: () => window.mantegleProject,
  events: () => window.mantegle?.onEvent,
});

export function useMediaStore<T>(selector: (s: MediaBinState) => T): T {
  return useStore(mediaStore, selector);
}
