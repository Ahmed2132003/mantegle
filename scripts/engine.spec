# -*- mode: python ; coding: utf-8 -*-
# P23A: onedir build of the engine sidecar. Run it through scripts/build_engine_win.ps1.
import os
import sys
from importlib import metadata
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, collect_submodules

ROOT = Path(SPECPATH).resolve().parent

datas = [(str(ROOT / d), d) for d in ("fonts", "schema", "manifests") if (ROOT / d).is_dir()]
if (ROOT / "montage_defaults.json").is_file():
    datas.append((str(ROOT / "montage_defaults.json"), "."))

hidden = collect_submodules("bidi")
for f in (ROOT / "mt").rglob("*"):
    if not f.is_file() or "__pycache__" in f.parts:
        continue
    rel = f.relative_to(ROOT)
    if f.suffix == ".py":
        parts = rel.with_suffix("").parts
        hidden.append(".".join(parts[:-1] if parts[-1] == "__init__" else parts))
    else:
        datas.append((str(f), rel.parent.as_posix()))

datas += collect_data_files("jsonschema") + collect_data_files("jsonschema_specifications")

for dist in ("pillow", "fonttools", "jsonschema", "arabic-reshaper", "python-bidi", "numpy", "pyinstaller"):
    try:
        files = metadata.files(dist) or []
    except metadata.PackageNotFoundError:
        continue
    datas += [(str(f.locate()), "licenses/" + dist) for f in files
              if f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING"))]
python_license = Path(sys.base_prefix) / "LICENSE.txt"
if python_license.is_file():
    datas.append((str(python_license), "licenses/python"))

binaries = collect_dynamic_libs("PIL")
if os.environ.get("MT_FRIBIDI_DLL"):          # Pillow's Windows wheel loads FriBiDi from the exe folder
    binaries.append((os.environ["MT_FRIBIDI_DLL"], "."))

a = Analysis([str(ROOT / "montage.py")], pathex=[str(ROOT)], binaries=binaries, datas=datas,
             hiddenimports=hidden)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="engine", console=True, upx=False,
          contents_directory=".")
coll = COLLECT(exe, a.binaries, a.datas, name="engine", upx=False)
