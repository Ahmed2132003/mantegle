// Routes File-menu commands (sent by the main process) to the project store.
import type { MenuCommand } from '../../shared/ipc';
import type { ProjectState } from './projectStore';

type Actions = Pick<ProjectState, 'newProject' | 'open' | 'save' | 'saveAs'>;

/** New / Open / Save As without a path make the main process open its dialog; a cancelled dialog resolves false. */
export function handleMenuCommand(
  store: { getState(): Actions },
  cmd: MenuCommand,
): Promise<boolean> {
  const s = store.getState();
  switch (cmd.command) {
    case 'newProject':
      return s.newProject();
    case 'openProject':
      return s.open();
    case 'openRecent':
      return cmd.path === undefined ? Promise.resolve(false) : s.open(cmd.path);
    case 'save':
      return s.save();
    case 'saveAs':
      return s.saveAs();
  }
}
