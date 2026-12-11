// @vitest-environment node
import { expect, test } from 'vitest';
import { resolveSidecarLaunch } from './sidecarLaunch';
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
  });
});

test('dev_env_overrides_python_and_repo_root', () => {
  const env = { MANTEGLE_PYTHON: '/venv/bin/python', MANTEGLE_REPO_ROOT: '/other' };
  expect(resolveSidecarLaunch({ ...base, env })).toEqual({
    pythonPath: '/venv/bin/python',
    args: ['/other/montage.py', '--serve'],
    cwd: '/other',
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
  });
});

test('packaged_non_win32_has_no_exe_suffix', () => {
  expect(resolveSidecarLaunch({ ...base, isPackaged: true })).toEqual({
    pythonPath: '/opt/app/resources/engine/engine',
    args: ['--serve'],
    cwd: '/opt/app/resources/engine',
  });
});
