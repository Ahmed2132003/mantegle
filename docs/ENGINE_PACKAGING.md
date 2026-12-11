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

## H.264 and the LGPL ffmpeg
The distributed engine ships an LGPL ffmpeg, which has no `libx264`. For CPU encodes the engine uses the first encoder
that is listed by ffmpeg and passes a one-frame test: `libx264` > `libopenh264` > `h264_mf`. Source runs and local GPL
test builds therefore keep using `libx264`.

- `MT_H264=<name>` forces one of those three names (no test is run).
- `h264_mf` is the Windows Media Foundation encoder: it needs Windows.
- `libopenh264` and `h264_mf` have no preset or CRF here: quality is bitrate-based.
- The build script stops if ffmpeg lists none of the three.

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
