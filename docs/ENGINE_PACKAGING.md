# Engine sidecar packaging (Windows, P23A)

## Build
Inside an activated venv, from the repo root:

    powershell -ExecutionPolicy Bypass -File scripts/build_engine_win.ps1 -FfmpegDir <ffmpeg bin folder> -FribidiDll <fribidi dll> -Clean

- `-FfmpegDir`: folder with `ffmpeg.exe` and `ffprobe.exe` (plus their DLLs for a shared build).
- `-FribidiDll`: optional when `fribidi.dll`, `fribidi-0.dll` or `libfribidi-0.dll` is on PATH. If that DLL needs other
  DLLs, copy them next to `engine.exe` too.
- `-AllowReshapeOnly`: build without FriBiDi (Arabic uses arabic-reshaper + python-bidi).
- `-AllowGplFfmpeg`: accept a GPL ffmpeg for local testing only. Never distribute that output.
- PyInstaller (6.1 or newer, below 7) is installed by the script; it is not a runtime requirement.

## Known limitation: LGPL ffmpeg and libx264
The engine's CPU encoder is `libx264`, which only exists in GPL builds of ffmpeg. With an LGPL build, CPU renders
(and therefore the smoke render) are expected to fail. This must be resolved before distribution.

## Layout and paths
Output is a one-folder build, `dist/engine/`: `engine.exe`, `fonts/`, `schema/`, `manifests/`, `bin/`, `licenses/`.
In frozen mode `mt.common.resource_root()` is `sys._MEIPASS`, which is the exe folder here. Bundled `bin/ffmpeg.exe`
wins over PATH. Saved styles (`templates/`) and `montage_defaults.json` are written into the same folder.
`montage_defaults.json` is bundled if present: check it holds nothing personal before building.
The repo's saved `templates/` folder is not bundled.

## Checks
    python scripts/smoke_engine.py --exe dist/engine/engine.exe --expect-raqm
    dist/engine/engine.exe --check-arabic

For a clean-machine test, copy `dist/engine/` to a PC without Python or ffmpeg and run `engine.exe --check-arabic`,
then send a `hello` request to `engine.exe --serve`. `--selftest` is for source checkouts, not the packaged engine.

## Size report
The build writes `dist/engine_size_report.txt` (MB per top-level entry and total). No Windows build has been measured yet.
