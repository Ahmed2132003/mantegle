"""mt.frozen_check - P23A: `--check-arabic` report, used to verify packaged builds."""
import json
import os
from pathlib import Path

SAMPLE = "\u0633\u0644\u0627\u0645"


def _fonts():
    from mt.common import FONTS_DIR
    local = sorted(p for p in FONTS_DIR.glob("*") if p.suffix.lower() in (".ttf", ".otf"))
    win = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    return local + [win / "arial.ttf", win / "segoeui.ttf", win / "tahoma.ttf",
                    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")]


def _covers(path):
    try:
        from fontTools.ttLib import TTFont
        cmap = TTFont(str(path), fontNumber=0).getBestCmap()
        return all(ord(c) in cmap for c in SAMPLE)
    except Exception:
        return False


def _pixels(path, engine, text):
    from PIL import Image, ImageDraw, ImageFont
    font = ImageFont.truetype(str(path), 64, layout_engine=engine)
    img = Image.new("L", (640, 160), 0)
    ImageDraw.Draw(img).text((40, 30), text, font=font, fill=255)
    return img.tobytes()


def arabic_report():
    from PIL import ImageFont, features
    from mt import fonts
    mode = fonts.setup_arabic_mode("auto")
    rep = {"mode": mode}
    for name in ("raqm", "fribidi", "harfbuzz"):
        rep[name] = bool(features.check(name))
    rep["rtl"] = fonts.is_rtl_text(SAMPLE)
    rep["reshape_shaped"] = fonts._reshaper.reshape(SAMPLE) != SAMPLE
    rep["raqm_shaped"] = False
    rep["font"] = None
    if mode == "raqm":
        for path in _fonts():
            if path.is_file() and _covers(path):
                rep["font"] = str(path)
                shaped = _pixels(path, ImageFont.Layout.RAQM, SAMPLE)
                # joined output differs from isolated letters in logical AND in visual order
                rep["raqm_shaped"] = all(shaped != _pixels(path, ImageFont.Layout.BASIC, t)
                                         for t in (SAMPLE, SAMPLE[::-1]))
                break
    rep["ok"] = bool(rep["rtl"] and rep["reshape_shaped"] and (mode != "raqm" or rep["raqm_shaped"]))
    return rep


def check_arabic_main():
    rep = arabic_report()
    print(json.dumps(rep))
    return 0 if rep["ok"] else 1


def _std_handles_problem():
    """Windows: None when every OS standard handle can be duplicated (what subprocess does for a std stream it is not
    given), else a short description. POSIX: None."""
    if os.name != "nt":
        return None
    import _winapi
    proc, bad = _winapi.GetCurrentProcess(), []
    for name, which in (("stdin", _winapi.STD_INPUT_HANDLE), ("stdout", _winapi.STD_OUTPUT_HANDLE),
                        ("stderr", _winapi.STD_ERROR_HANDLE)):
        try:
            h = _winapi.GetStdHandle(which)
            if not h:
                bad.append(f"{name}: no handle")
                continue
            _winapi.CloseHandle(_winapi.DuplicateHandle(proc, h, proc, 0, 0, _winapi.DUPLICATE_SAME_ACCESS))
        except OSError as e:
            bad.append(f"{name}: {e}")
    return "; ".join(bad) or None


def check_spawn_main():
    """P23A: `--check-spawn` - redirect the std handles exactly like `--serve`, then spawn `ffprobe -version`.
    One JSON line on the protocol handle: {ok, ffprobe, returncode, stdout_head, error}. Exit 0 = ok."""
    from mt.rpc.server import _redirect_std
    out_fd, in_fd = _redirect_std()
    try:
        os.close(in_fd)
    except OSError:
        pass
    out = os.fdopen(out_fd, "w", encoding="utf-8", errors="replace", newline="\n")
    rep = {"ok": False, "ffprobe": "", "returncode": -1, "stdout_head": "", "error": None}
    try:
        import subprocess
        from mt import common
        exe = common.FFPROBE or common.FFMPEG
        rep["ffprobe"] = str(exe or "")
        if not exe:
            rep["error"] = "ffprobe / ffmpeg not found"
        else:
            r = subprocess.run([exe, "-version"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, timeout=60)
            rep["returncode"] = r.returncode
            lines = r.stdout.decode("utf-8", "replace").strip().splitlines()
            rep["stdout_head"] = lines[0][:200] if lines else ""
            problem = _std_handles_problem()
            if r.returncode != 0:
                rep["error"] = r.stderr.decode("utf-8", "replace").strip()[-300:] or f"exit code {r.returncode}"
            elif not rep["stdout_head"]:
                rep["error"] = "no output from -version"
            elif problem:
                rep["error"] = "stale OS std handles: " + problem
            else:
                rep["ok"] = True
    except Exception as e:
        rep["error"] = f"{type(e).__name__}: {e}"
    out.write(json.dumps(rep) + "\n")
    out.flush()
    out.close()
    return 0 if rep["ok"] else 1
