// How to start the engine sidecar. Pure (no electron import) so it can be unit tested.
// Dev: `python montage.py --serve` from the repo root (override: MANTEGLE_PYTHON, MANTEGLE_REPO_ROOT).
// Packaged: <resources>/engine/engine[.exe] --serve (the onedir build of P23A).
import { posix, win32 } from 'node:path';

export interface SidecarLaunchInput {
  isPackaged: boolean;
  platform: NodeJS.Platform;
  resourcesPath: string;
  appPath: string;
  env: Readonly<Record<string, string | undefined>>;
}

export interface SidecarLaunch {
  pythonPath: string;
  args: string[];
  cwd: string;
}

export function resolveSidecarLaunch(input: SidecarLaunchInput): SidecarLaunch {
  const path = input.platform === 'win32' ? win32 : posix;
  if (input.isPackaged) {
    const dir = path.join(input.resourcesPath, 'engine');
    const exe = input.platform === 'win32' ? 'engine.exe' : 'engine';
    return { pythonPath: path.join(dir, exe), args: ['--serve'], cwd: dir };
  }
  const repoRoot = input.env['MANTEGLE_REPO_ROOT'] ?? path.resolve(input.appPath, '..');
  return {
    pythonPath: input.env['MANTEGLE_PYTHON'] ?? 'python',
    args: [path.join(repoRoot, 'montage.py'), '--serve'],
    cwd: repoRoot,
  };
}
