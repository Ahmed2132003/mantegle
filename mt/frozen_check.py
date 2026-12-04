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
