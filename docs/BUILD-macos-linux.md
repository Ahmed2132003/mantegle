# Building on macOS and Linux

Windows is the primary target (`docs/INSTALLER.md`, `docs/ENGINE_PACKAGING.md`). These are the differences that actually bite.

## Both

```
python montage.py --selftest          # engine, needs ffmpeg + Pillow
cd desktop && npm install && npm run build
```

The packaged engine is a PyInstaller onedir build (`docs/ENGINE_PACKAGING.md`); the desktop looks for it at
`<resources>/engine/engine[.exe]`. In development it runs `python montage.py --serve` from the repo root instead, and honours
`MANTEGLE_PYTHON` and `MANTEGLE_REPO_ROOT`.

## macOS

- **ffmpeg**: `brew install ffmpeg`. The bundled build wins over `PATH` when the engine is packaged.
- **Hardware encoding**: `h264_videotoolbox` is usually available; the encoder probe picks it when it works. It is faster but
  visibly softer than x264 at the same bitrate - check a short export before trusting it for a delivery.
- **Notarisation**: an unsigned `.app` opens with a Gatekeeper warning. Sign with a Developer ID and notarise before handing it
  to anyone; `electron-builder` does this from `electron-builder.yml` once the identity is in the keychain.
- **Paths**: the app's data folder is `~/Library/Application Support/Mantegle`. `crash.log` and `settings.json` live there.
- **Apple Silicon**: build the engine on the same architecture you ship; a universal Python build is the simplest way to get a
  universal app.

## Linux

- **ffmpeg**: `sudo apt install ffmpeg` (or your distribution's package).
- **Sandbox**: Electron's setuid sandbox needs `chrome-sandbox` owned by root with mode 4755, or run with
  `--no-sandbox` in development only. A packaged `.deb`/AppImage from `electron-builder` handles the ownership.
- **Display**: the app needs an X11 or Wayland session. Headless CI can run the test suites but not the window.
- **Fonts**: install at least one Arabic-capable font (`fonts-noto-core`, `fonts-kacst`) or the wizard's font check fails and
  Arabic text falls back to a font that may not have the glyphs.
- **raqm**: `libraqm` must be present for Pillow to shape Arabic; without it the engine falls back and says so.
- **Paths**: data lives in `~/.config/Mantegle`.
