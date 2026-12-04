# Windows installer (P23B)

## Build
Needs Windows, Node.js 20+, an activated Python venv. From the repo root:

    powershell -ExecutionPolicy Bypass -File scripts/build_win.ps1 -FfmpegDir <ffmpeg bin folder> -FribidiDll <fribidi dll> -Clean

It builds the engine (see `ENGINE_PACKAGING.md`), runs `npm ci` and `npm run build` in `desktop/`, then
electron-builder. `-AllowGplFfmpeg` is for local testing only; never distribute that output.
`npm run dist:win` alone does not build the engine or the app.

Output: `desktop/release/Mantegle-Setup-<version>.exe`.

## Smoke test

    powershell -ExecutionPolicy Bypass -File scripts/smoke_installer.ps1 -Installer desktop/release/Mantegle-Setup-0.1.0.exe

Silent install to a temp folder, engine smoke (hello, render, Arabic check), app start, silent uninstall.
It refuses to run if Mantegle is already installed. `-SkipAppStart` skips the app start. Starting the app
uses the current user's app data folder.

## Install location
Install per user ("Only for me", the default). The default folder is `%LOCALAPPDATA%\Programs\Mantegle`.
The engine is in `<install folder>\resources\engine\engine.exe`.
The engine writes saved styles and `montage_defaults.json` next to its exe, so that folder must stay writable.
The assisted installer also offers "all users" and lets the user change the folder: choosing a read-only
location such as `Program Files` makes saving fail. Upgrades or uninstall may remove files saved there.

## Code signing (not required)
The installer is unsigned, so SmartScreen warns on first run. To sign later, set the environment variables
`CSC_LINK` (path or base64 of a .pfx) and `CSC_KEY_PASSWORD` before building, or add `certificateFile`
under `win:` in `desktop/electron-builder.yml`. Never commit certificates or passwords.

## Known limits
- Use an LGPL ffmpeg that has `h264_mf` or `libopenh264` (P23A). The engine picks libx264, then libopenh264, then h264_mf, so
  CPU renders work without libx264. Set `MT_H264` to force one. Not yet exercised on Windows: build and smoke-test with such an ffmpeg.
- Default Electron icon; no auto-update; Windows only.
- The first build downloads electron-builder tools. If extracting them fails with a symbolic link error,
  enable Windows Developer Mode or use an elevated shell.
