import { useStore } from 'zustand';
import { createProjectStore } from './projectStore';
import type { ProjectState } from './projectStore';

export * from './commandStack';
export * from './projectStore';
export * from './menuCommands';

/** The app-wide project store; talks to the main process through window.mantegleProject. */
export const projectStore = createProjectStore({ api: () => window.mantegleProject });

export function useProjectStore<T>(selector: (s: ProjectState) => T): T {
  return useStore(projectStore, selector);
}
