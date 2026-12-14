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
  /** P53: what the settings say about where things live. Empty values are left out, so the engine keeps its own search. */
  overrides?: {
    ffmpegPath?: string;
    cacheDir?: string;
    modelsDir?: string;
  };
}

export interface SidecarLaunch {
  pythonPath: string;
  args: string[];
  cwd: string;
  /** The environment the sidecar is started with: the app's own, plus whatever the settings override. */
  env: Record<string, string | undefined>;
}

/** Settings -> the variables the engine reads (mt.common._find_tool for ffmpeg, the sidecar for the two folders). */
export function launchEnv(
  env: Readonly<Record<string, string | undefined>>,
  overrides: SidecarLaunchInput['overrides'] = {},
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  const ffmpeg = overrides.ffmpegPath?.trim();
  if (ffmpeg) {
    // A folder is fine: the engine adds ffmpeg(.exe) to it.
    out['MANTEGLE_FFMPEG'] = ffmpeg;
    out['MANTEGLE_FFPROBE'] = ffmpeg;
  }
  const cache = overrides.cacheDir?.trim();
  if (cache) out['MANTEGLE_CACHE_DIR'] = cache;
  const models = overrides.modelsDir?.trim();
  if (models) out['MANTEGLE_MODELS_DIR'] = models;
  return out;
}

export function resolveSidecarLaunch(input: SidecarLaunchInput): SidecarLaunch {
  const path = input.platform === 'win32' ? win32 : posix;
  if (input.isPackaged) {
    const dir = path.join(input.resourcesPath, 'engine');
    const exe = input.platform === 'win32' ? 'engine.exe' : 'engine';
    return { pythonPath: path.join(dir, exe), args: ['--serve'], cwd: dir, env: launchEnv(input.env, input.overrides) };
  }
  const repoRoot = input.env['MANTEGLE_REPO_ROOT'] ?? path.resolve(input.appPath, '..');
  return {
    pythonPath: input.env['MANTEGLE_PYTHON'] ?? 'python',
    args: [path.join(repoRoot, 'montage.py'), '--serve'],
    cwd: repoRoot,
    env: launchEnv(input.env, input.overrides),
  };
}
