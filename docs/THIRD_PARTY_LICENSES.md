# Third-party software in the Mantegle engine

The licence texts shipped with each component are authoritative (`licenses/` and `bin/` next to `engine.exe`).

| Component | Use | Licence | Source |
|---|---|---|---|
| FFmpeg / FFprobe | separate programs in `bin/` | LGPL build (v2.1 or later; some build options make it v3) | https://ffmpeg.org/download.html |
| Pillow | imaging | MIT-CMU (HPND style) | https://github.com/python-pillow/Pillow |
| Raqm | complex text layout | MIT | https://github.com/HOST-Oman/libraqm |
| FriBiDi | bidirectional text, separate DLL | LGPL 2.1 or later | https://github.com/fribidi/fribidi |
| HarfBuzz | shaping | "Old MIT" | https://github.com/harfbuzz/harfbuzz |
| fonttools | font reading | MIT | https://github.com/fonttools/fonttools |
| jsonschema | job validation | MIT | https://github.com/python-jsonschema/jsonschema |
| arabic-reshaper | Arabic fallback shaping | see the bundled LICENSE files | https://github.com/mpcabd/python-arabic-reshaper |
| python-bidi | Arabic fallback ordering | see the bundled LICENSE files | https://github.com/MeirKriheli/python-bidi |
| NumPy | optional waveform speed-up | see the bundled LICENSE files | https://github.com/numpy/numpy |
| PyInstaller bootloader | packaging | GPL 2.0 with an exception for bundled apps | https://github.com/pyinstaller/pyinstaller |
| Python and its libraries | runtime | see the bundled LICENSE files | https://www.python.org |

## FFmpeg
- The distributable ffmpeg is an LGPL build without `libx264`. The engine falls back to `libopenh264`, then
  `h264_mf` (Windows Media Foundation).
- If the shipped build includes `libopenh264`, add the OpenH264 licence (BSD 2-Clause) and review H.264 patent
  obligations before release.
- Legal notes: https://ffmpeg.org/legal.html. LGPL builds are published for example at
  https://github.com/BtbN/FFmpeg-Builds (pick an `lgpl` archive).
- `bin/FFMPEG_BUILD.txt` records the exact version and configure flags of the shipped binaries.
- Obtaining source: get the FFmpeg source matching that version, plus the build provider's scripts. Before a release,
  record the exact download URL here and keep a copy of the matching source available to recipients.

## FriBiDi and fonts
- Add the licence text that came with your FriBiDi DLL to `licenses/fribidi/` before distributing.
- Fonts are whatever is in `fonts/` at build time. Ship only fonts you may redistribute, with their licence files
  (for example `OFL.txt`) in the same folder.
