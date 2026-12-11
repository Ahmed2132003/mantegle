"""mt.engine.reframe_selftest - body of the P31 selftest (registered in mt/selftest.py): the smoothing rules, the ffmpeg
expression length guard, the 16:9 -> 9:16 crop helper, and a synthetic clip with a moving square followed through an injected
fake detector. `python -m mt.engine.reframe_selftest` runs it alone."""
import math
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw


def _square_detector(frames_hint=None):
    """A fake detector: the centroid of the bright pixels of the frame, as (cx, cy, scale) in 0..1. No OpenCV needed."""
    calls = {"n": 0}

    def detect(image):
        calls["n"] += 1
        small = image.convert("L").resize((80, 45))
        px = small.load()
        xs, ys, n = 0, 0, 0
        x0 = y0 = 10 ** 6
        x1 = y1 = -1
        for y in range(45):
            for x in range(80):
                if px[x, y] > 200:
                    xs += x
                    ys += y
                    n += 1
                    x0, x1 = min(x0, x), max(x1, x)
                    y0, y1 = min(y0, y), max(y1, y)
        if n < 8:
            return None
        return (xs / float(n) / 79.0, ys / float(n) / 44.0, max(0.01, (x1 - x0) / 79.0))

    detect.__name__ = "fake-square"
    detect.calls = calls
    return detect


def _make_moving_square(tmp, seconds=2.0, fps=10, size=(320, 180)):
    """A black clip with a white square travelling left -> right. Written as PNG frames, encoded with ffmpeg."""
    frames = tmp / "sq"
    frames.mkdir(exist_ok=True)
    total = int(seconds * fps)
    for i in range(total):
        img = Image.new("RGB", size, (0, 0, 0))
        d = ImageDraw.Draw(img)
        cx = 40 + (size[0] - 80) * (i / float(max(1, total - 1)))
        cy = size[1] / 2.0
        d.rectangle([cx - 14, cy - 14, cx + 14, cy + 14], fill=(255, 255, 255))
        img.save(frames / ("f%03d.png" % i))
    out = tmp / "moving_square.mp4"
    r = subprocess.run([__import__("mt.common", fromlist=["FFMPEG"]).FFMPEG, "-v", "error", "-y",
                        "-framerate", str(fps), "-i", str(frames / "f%03d.png"),
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)],
                       capture_output=True, text=True)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError("could not build the synthetic clip: " + (r.stderr or "")[-300:])
    return out


def run_p31(rec):
    from mt.ai import reframe_track as R

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P31-" + cid, bool(ok), detail)

    # ---- smoothing -----------------------------------------------------------------------------------------------------------
    def smooth_step():
        # A step from 0.2 to 0.8 at t=1 with 10 samples per second: the output may not jump further than max_speed * dt,
        # and it must arrive (the EMA keeps moving while the target stays put).
        samples = [(i / 10.0, 0.2 if i < 10 else 0.8, 0.5, 0.1) for i in range(30)]
        keys = R.smooth_path(samples, ema=0.5, deadzone=0.0, max_speed=0.8, min_gap=0.0)
        worst = 0.0
        for a, b in zip(keys, keys[1:]):
            dt = max(1e-3, b["t"] - a["t"])
            worst = max(worst, math.hypot(b["cx"] - a["cx"], b["cy"] - a["cy"]) / dt)
        last = keys[-1]["cx"]
        return (worst <= 0.8 + 1e-6 and abs(last - 0.8) < 0.05,
                "max speed %.3f/s (cap 0.8), last cx %.3f (target 0.8)" % (worst, last))

    def smooth_deadzone():
        # A 0.004 wobble around 0.5 is inside the 0.015 deadzone: the path must stay put.
        samples = []
        for i in range(40):
            samples.append((i / 10.0, 0.5 + (0.004 if i % 2 else -0.004), 0.5, 0.1))
        keys = R.smooth_path(samples, ema=0.9, deadzone=0.015, max_speed=5.0, min_gap=0.0)
        spread = max(k["cx"] for k in keys) - min(k["cx"] for k in keys)
        return (spread <= 0.016, "spread %.4f over %d keyframes" % (spread, len(keys)))

    def smooth_hold_on_miss():
        samples = [(0.0, 0.3, 0.4, 0.1), (0.1, None, None, None), (0.2, None, None, None), (0.3, 0.31, 0.4, 0.1)]
        keys = R.smooth_path(samples, ema=1.0, deadzone=0.0, max_speed=10.0, min_gap=0.0)
        return (len(keys) >= 2 and all(abs(k["cx"] - 0.3) < 0.02 for k in keys[:-1]),
                "keys %s" % [(round(k["t"], 2), round(k["cx"], 3)) for k in keys])

    # ---- expression length guard ---------------------------------------------------------------------------------------------
    def expr_guard():
        keys = [{"t": i * 0.1, "cx": 0.5 + 0.4 * math.sin(i / 7.0), "cy": 0.5, "scale": 0.1} for i in range(400)]
        expr, used = R.focus_expr(keys, "x", max_len=1200)
        balanced = expr.count("(") == expr.count(")")
        # the first and the last keyframe survive the decimation
        first = "%.6g" % keys[0]["cx"]
        return (len(expr) <= 1200 and used < len(keys) and balanced and first in expr and used >= 2,
                "len %d (cap 1200), %d/%d keyframes, balanced=%s" % (len(expr), used, len(keys), balanced))

    def expr_short_is_exact():
        keys = [{"t": 0.0, "cx": 0.2, "cy": 0.5}, {"t": 2.0, "cx": 0.8, "cy": 0.5}]
        expr, used = R.focus_expr(keys, "x")
        # ffmpeg would evaluate if(lt(t,2),0.2+(0.6)*min(max((t-0)/2,0),1),0.8): check the numbers are all there
        ok = used == 2 and "0.2" in expr and "0.8" in expr and expr.startswith("if(lt(t,2)")
        return (ok, expr)

    # ---- 16:9 -> 9:16 --------------------------------------------------------------------------------------------------------
    def crop_helper():
        x, y, w, h = R.aspect_crop(1920, 1080, 0.5, 0.5)
        even = w % 2 == 0 and h % 2 == 0
        centred = abs((x + w / 2.0) - 960) <= 1
        edge_x, _, _, _ = R.aspect_crop(1920, 1080, 0.0, 0.5)
        edge2, _, _, _ = R.aspect_crop(1920, 1080, 1.0, 0.5)
        inside = edge_x == 0 and edge2 == 1920 - w
        return (w == 608 and h == 1080 and even and centred and inside,
                "%dx%d at (%d,%d); edges %d / %d" % (w, h, x, y, edge_x, edge2))

    # ---- synthetic clip with an injected detector ---------------------------------------------------------------------------
    def synthetic_track():
        tmp = Path(tempfile.mkdtemp(prefix="p31_"))
        clip = _make_moving_square(tmp)
        det = _square_detector()
        res = R.track_reframe(clip, detector=det, sample_fps=5.0, width=160, smooth={"deadzone": 0.0})
        keys = res["keyframes"]
        moving = len(keys) >= 4 and keys[-1]["cx"] - keys[0]["cx"] > 0.4
        monotone = all(b["cx"] >= a["cx"] - 0.02 for a, b in zip(keys, keys[1:]))
        # the 9:16 crop at the last keyframe still contains the tracked centre
        x, y, w, h = R.aspect_crop(res["w"], res["h"], keys[-1]["cx"], keys[-1]["cy"])
        cx_px = keys[-1]["cx"] * res["w"]
        contained = x <= cx_px <= x + w
        return (res["hits"] == res["samples"] and moving and monotone and contained,
                "%d/%d hits, cx %.2f -> %.2f, crop %dx%d at %d contains %.0f"
                % (res["hits"], res["samples"], keys[0]["cx"], keys[-1]["cx"], w, h, x, cx_px))

    def track_without_detector():
        tmp = Path(tempfile.mkdtemp(prefix="p31b_"))
        clip = _make_moving_square(tmp, seconds=0.6)
        res = R.track_reframe(clip, detector=lambda img: None, sample_fps=5.0, width=120)
        keys = res["keyframes"]
        centred = all(abs(k["cx"] - 0.5) < 1e-6 and abs(k["cy"] - 0.5) < 1e-6 for k in keys)
        return (res["hits"] == 0 and centred and len(keys) >= 1,
                "no detector -> %d hits, %d keyframes centred" % (res["hits"], len(keys)))

    # ---- keyframes -> cfg -> EDL ---------------------------------------------------------------------------------------------
    def remap_through_edl():
        from mt.edl import Edl
        edl = Edl.from_cfg({"segments": [{"src_in": 0.0, "src_out": 1.0}, {"src_in": 2.0, "src_out": 3.0}]})
        keys = [{"t": 0.5, "cx": 0.2, "cy": 0.5}, {"t": 1.5, "cx": 0.5, "cy": 0.5}, {"t": 2.5, "cx": 0.9, "cy": 0.5}]
        out = R.remap_keyframes(keys, edl)
        return ([k["t"] for k in out] == [0.5, 1.5] and [k["cx"] for k in out] == [0.2, 0.9],
                "removed-range keyframe dropped, output times %s" % [k["t"] for k in out])

    def path_cfg_forms():
        one = R.path_keyframes({"keyframes": [{"t": 0, "cx": 0.1, "cy": 0.2}]})
        two = R.path_keyframes([{"t": 1, "cx": "junk", "cy": 0.2}, {"t": 0.5, "cx": 0.3, "cy": 0.4}])
        return (len(one) == 1 and len(two) == 1 and two[0]["t"] == 0.5, "%d / %d keyframes" % (len(one), len(two)))

    chk("SMOOTH-STEP", smooth_step)
    chk("SMOOTH-DEADZONE", smooth_deadzone)
    chk("SMOOTH-MISS", smooth_hold_on_miss)
    chk("EXPR-GUARD", expr_guard)
    chk("EXPR-EXACT", expr_short_is_exact)
    chk("CROP-916", crop_helper)
    chk("SYNTHETIC-TRACK", synthetic_track)
    chk("NO-DETECTOR", track_without_detector)
    chk("EDL-REMAP", remap_through_edl)
    chk("PATH-CFG", path_cfg_forms)

    # ---- cfg reframe path -> t4 filter focus expressions -------------------------------------------------------------------
    def t4_path_focus():
        from mt.templates.t4.reframe import t4_focus_exprs, t4_reframe_cfg
        rc = t4_reframe_cfg({"on": True, "focus_x": 0.4, "focus_y": 0.3,
                             "path": {"keyframes": [{"t": 0.0, "cx": 0.2, "cy": 0.3},
                                                    {"t": 2.0, "cx": 0.8, "cy": 0.4}]}})
        fx, fy = t4_focus_exprs(rc)
        static = t4_reframe_cfg({"on": True, "focus_x": 0.4, "focus_y": 0.3})
        sx, sy = t4_focus_exprs(static)
        return (isinstance(fx, str) and fx.startswith("if(lt(t,") and isinstance(fy, str)
                and sx == 0.4 and sy == 0.3 and "path" in rc,
                "path -> %s | static -> %s/%s" % (fx[:40], sx, sy))

    def t4_path_through_edl():
        from mt.edl import Edl
        from mt.templates.t4.reframe import t4_focus_exprs
        edl = Edl.from_cfg({"segments": [{"src_in": 0.0, "src_out": 1.0}, {"src_in": 2.0, "src_out": 3.0}]})
        rc = {"focus_x": 0.5, "focus_y": 0.5,
              "path": [{"t": 0.5, "cx": 0.1, "cy": 0.5}, {"t": 1.5, "cx": 0.9, "cy": 0.5},
                       {"t": 2.5, "cx": 0.95, "cy": 0.5}]}
        fx, _ = t4_focus_exprs(rc, edl)
        # the middle keyframe sat in the removed range: the path runs 0.5 s -> 1.5 s of OUTPUT time with cx 0.1 -> 0.95
        ok = "if(lt(t,1.5)" in fx and "0.1" in fx and "0.95" in fx and "0.5" in fx
        return (ok, fx[:90])

    chk("T4-PATH-FOCUS", t4_path_focus)
    chk("T4-PATH-EDL", t4_path_through_edl)


if __name__ == "__main__":
    rows = []
    run_p31(lambda name, ok, detail="": rows.append((name, ok, detail)))
    bad = 0
    for name, ok, detail in rows:
        print(("PASS " if ok else "FAIL ") + name + "  " + str(detail)[:200])
        bad += 0 if ok else 1
    sys.exit(1 if bad else 0)
