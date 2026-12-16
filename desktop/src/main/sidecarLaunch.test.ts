// @vitest-environment node
import { describe, expect, it, test } from 'vitest';
import { launchEnv, resolveSidecarLaunch } from './sidecarLaunch';
import type { SidecarLaunchInput } from './sidecarLaunch';

const base: SidecarLaunchInput = {
  isPackaged: false,
  platform: 'linux',
  resourcesPath: '/opt/app/resources',
  appPath: '/repo/desktop',
  env: {},
};

test('dev_defaults_run_montage_from_repo_root', () => {
  expect(resolveSidecarLaunch(base)).toEqual({
    pythonPath: 'python',
    args: ['/repo/montage.py', '--serve'],
    cwd: '/repo',
    env: {},
  });
});

test('dev_env_overrides_python_and_repo_root', () => {
  const env = { MANTEGLE_PYTHON: '/venv/bin/python', MANTEGLE_REPO_ROOT: '/other' };
  expect(resolveSidecarLaunch({ ...base, env })).toEqual({
    pythonPath: '/venv/bin/python',
    args: ['/other/montage.py', '--serve'],
    cwd: '/other',
    env,
  });
});

test('packaged_win32_uses_engine_exe_and_engine_cwd', () => {
  const got = resolveSidecarLaunch({
    ...base,
    isPackaged: true,
    platform: 'win32',
    resourcesPath: 'C:\\Apps\\Mantegle\\resources',
    env: { MANTEGLE_PYTHON: 'ignored', MANTEGLE_REPO_ROOT: 'ignored' },
  });
  expect(got).toEqual({
    pythonPath: 'C:\\Apps\\Mantegle\\resources\\engine\\engine.exe',
    args: ['--serve'],
    cwd: 'C:\\Apps\\Mantegle\\resources\\engine',
    env: { MANTEGLE_PYTHON: 'ignored', MANTEGLE_REPO_ROOT: 'ignored' },
  });
});

test('packaged_non_win32_has_no_exe_suffix', () => {
  expect(resolveSidecarLaunch({ ...base, isPackaged: true })).toEqual({
    pythonPath: '/opt/app/resources/engine/engine',
    args: ['--serve'],
    cwd: '/opt/app/resources/engine',
    env: {},
  });
});

describe('settings overrides (P53)', () => {
  const base = {
    isPackaged: false,
    platform: 'win32' as NodeJS.Platform,
    resourcesPath: 'C:\\app\\resources',
    appPath: 'C:\\app\\out\\main',
    env: { PATH: 'C:\\Windows' },
  };

  it('passes the chosen ffmpeg, cache and models folders to the sidecar', () => {
    const launch = resolveSidecarLaunch({
      ...base,
      overrides: { ffmpegPath: 'D:\\tools\\ffmpeg\\bin', cacheDir: 'D:\\cache', modelsDir: 'D:\\models' },
    });
    expect(launch.env['MANTEGLE_FFMPEG']).toBe('D:\\tools\\ffmpeg\\bin');
    expect(launch.env['MANTEGLE_FFPROBE']).toBe('D:\\tools\\ffmpeg\\bin');
    expect(launch.env['MANTEGLE_CACHE_DIR']).toBe('D:\\cache');
    expect(launch.env['MANTEGLE_MODELS_DIR']).toBe('D:\\models');
    expect(launch.env['PATH']).toBe('C:\\Windows');
  });

  it('leaves the environment alone when nothing is overridden', () => {
    const launch = resolveSidecarLaunch({ ...base, overrides: { ffmpegPath: '', cacheDir: '   ' } });
    expect(launch.env['MANTEGLE_FFMPEG']).toBeUndefined();
    expect(launch.env['MANTEGLE_CACHE_DIR']).toBeUndefined();
    expect(launch.env['PATH']).toBe('C:\\Windows');
  });

  it('does not let an override leak into the parent environment', () => {
    const env = { PATH: 'C:\\Windows' };
    launchEnv(env, { ffmpegPath: 'D:\\ff' });
    expect(env).toEqual({ PATH: 'C:\\Windows' });
  });
});
