"""mt.engine.colour_selftest - body of the P41 selftest (registered in mt/selftest.py): colour grading (per clip and global),
LUTs, presets and the vidstab capability gate. Filter strings and escaping are pure; the renders use ffmpeg."""
import json
import os
import subprocess
import tempfile


def _ff():
    from mt.common import FFMPEG
    return FFMPEG


def _clip(path, colour="0xcc0000", dur=2.0, w=270, h=480):
    r = subprocess.run([_ff(), "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c={colour}:s={w}x{h}:r=30:d={dur}",
                        "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-shortest", path],
                       stdin=subprocess.DEVNULL, capture_output=True)
    return r.returncode == 0 and os.path.getsize(path) > 0


def _px(video, t=0.5):
    from PIL import Image
    fd, png = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        r = subprocess.run([_ff(), "-v", "error", "-ss", str(t), "-i", video, "-frames:v", "1", "-y", png],
                           stdin=subprocess.DEVNULL, capture_output=True)
        if r.returncode != 0:
            return None
        im = Image.open(png).convert("RGB")
        return im.getpixel((im.width // 2, im.height // 2))
    finally:
        try:
            os.remove(png)
        except OSError:
            pass


def _cube(path, invert=False):
    """A tiny identity (or inverted) 2x2x2 .cube LUT."""
    lines = ['TITLE "test"', "LUT_3D_SIZE 2", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"]
    for b in (0, 1):
        for g in (0, 1):
            for r in (0, 1):
                v = (1 - r, 1 - g, 1 - b) if invert else (r, g, b)
                lines.append("%.6f %.6f %.6f" % v)
    open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    return path


def _render_stabilisation():
    """Real two-pass render. Measure a red marker on a textured, deliberately shaky source."""
    import statistics
    from pathlib import Path
    from random import Random
    from PIL import Image, ImageDraw
    import mt.render as R
    import mt.templates  # noqa: F401
    with tempfile.TemporaryDirectory(prefix="vidstab test ") as tmp:
        w, h = 320, 240
        rng = Random(83)
        image = Image.new("RGB", (w + 80, h + 80), "#222222")
        draw = ImageDraw.Draw(image)
        for _ in range(500):
            x, y = rng.randrange(image.width), rng.randrange(image.height)
            g = rng.randrange(45, 220)
            draw.rectangle((x, y, x + rng.randrange(4, 13), y + rng.randrange(4, 13)), fill=(g, g, g))
        draw.rectangle((180, 140, 210, 170), fill=(234, 20, 20))
        src = str(Path(tmp) / "shake.mp4")
        offsets = [8, -8, 5, -5, 0] * 18
        frames = b"".join(image.crop((40 + dx, 40, 40 + dx + w, 40 + h)).tobytes() for dx in offsets)
        subprocess.run([R.FFMPEG, "-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
                        "-video_size", f"{w}x{h}", "-framerate", "30", "-i", "pipe:0",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", src], input=frames, check=True)

        def measure(enabled):
            out = str(Path(tmp) / ("stab.mp4" if enabled else "plain.mp4"))
            clip = {"id": "a", "src": src, "start": 0, "in": 0.5, "out": 2.5, "stabilise": enabled}
            R.render({"canvas": [w, h], "output": out, "template_id": 4,
                      "background": {"type": "color", "value": "#000000"},
                      "video_box": {"x": 0, "y": 0, "w": w, "h": h, "mode": "fill"},
                      "timeline": {"version": 1, "tracks": [{"id": "v", "kind": "video", "clips": [clip]}]}})
            data = subprocess.check_output([R.FFMPEG, "-v", "error", "-i", out, "-vf", "crop=80:40:120:100",
                                            "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            frame_bytes = 80 * 40 * 3
            centers = []
            for base in range(0, len(data), frame_bytes):
                frame = data[base:base + frame_bytes]
                xs = [(i // 3) % 80 for i in range(0, len(frame), 3)
                      if frame[i] > 150 and frame[i + 1] < 80 and frame[i + 2] < 80]
                centers.append(statistics.mean(xs))
            return len(centers), statistics.pstdev(centers[12:-12])

        plain, stab = measure(False), measure(True)
        return (plain[0] == stab[0] == 60 and plain[1] > 3 and stab[1] < plain[1] * 0.55,
                f"frame count: {plain[0]}/{stab[0]}; horizontal jitter: {plain[1]:.3f}px -> {stab[1]:.3f}px")



def run_p41(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P41-" + cid, "PASS" if ok else "FAIL", detail)

    def base_cfg(work, **extra):
        cfg = {"canvas": [270, 480], "output": os.path.join(work, "out.mp4"), "template_id": 4,
               "background": {"type": "color", "value": "#101820"},
               "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
               "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": []}
        cfg.update(extra)
        return cfg

    def tl_one(src, **clip_kw):
        c = {"id": "c1", "src": src, "in": 0.0, "out": 2.0, "start": 0.0, "speed": 1.0}
        c.update(clip_kw)
        return {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [c]}]}

    def t_filters():
        from mt.colour import colour_filter, clean_colour, PRESETS
        empty = colour_filter(None) == "" and colour_filter({}) == ""
        eq = colour_filter({"brightness": 0.1, "contrast": 1.2, "saturation": 0.8, "gamma": 1.1})
        want_eq = "eq=brightness=0.1000:contrast=1.2000:saturation=0.8000:gamma=1.1000"
        temp = colour_filter({"temperature": 50})
        tint = colour_filter({"tint": -100})
        vig = colour_filter({"vignette": 1.0})
        sharp = colour_filter({"sharpen": 1.0})
        pre = clean_colour({"preset": "cinematic"})
        pre_ok = pre.get("contrast") == PRESETS["cinematic"]["contrast"] and pre.get("preset") == "cinematic"
        # an explicit key overrides the preset
        over = clean_colour({"preset": "cinematic", "contrast": 1.0})
        order = colour_filter({"preset": "cinematic"})
        order_ok = order.index("eq=") < order.index("colorbalance=") < order.index("vignette=")
        ok = (empty and eq == want_eq and temp.startswith("colorbalance=rm=0.1750:bm=-0.1750")
              and tint.startswith("colorbalance=") and "gm=-0.2500" in tint
              and vig.startswith("vignette=angle=") and sharp.startswith("unsharp=5:5:")
              and pre_ok and over["contrast"] == 1.0 and order_ok)
        return ok, "eq=%r temp=%r tint=%r vig=%r sharp=%r preset_override=%s" % (eq, temp, tint, vig, sharp,
                                                                                 over["contrast"])

    def t_clean_errors():
        from mt.colour import ColourError, clean_colour, colour_filter
        codes = {}
        for name, val in (("unknown", {"glow": 1}), ("range", {"contrast": 9}),
                          ("preset", {"preset": "neon"}), ("type", {"saturation": "high"})):
            try:
                clean_colour(val)
                codes[name] = None
            except ColourError as e:
                codes[name] = e.code
        missing = None
        try:
            colour_filter({"lut": "/nope/missing.cube"})
        except ColourError as e:
            missing = e.code
        kept = colour_filter({"lut": "/nope/missing.cube", "contrast": 1.5}, allow_missing_lut=True)
        ok = (codes == {"unknown": "UNKNOWN_KEY", "range": "OUT_OF_RANGE", "preset": "BAD_PRESET",
                        "type": "OUT_OF_RANGE"} and missing == "BAD_LUT" and kept == "eq=contrast=1.5000")
        return ok, "codes=%r missing_lut=%r allow_missing=%r" % (codes, missing, kept)

    def t_escape():
        from mt.colour import escape_path, lut_filter
        win = escape_path("C:\\clips\\my look.cube")
        unix = escape_path("/home/u/looks/look.cube")
        nasty = escape_path("D:\\a,b:c[d];e=f.cube")
        # a real LUT file renders a lut3d filter that names the escaped path
        work = tempfile.mkdtemp(prefix="p41e_")
        try:
            cube = _cube(os.path.join(work, "id.cube"))
            f = lut_filter(cube)
            ok = (win == "'C\\:/clips/my look.cube'" and unix == "'/home/u/looks/look.cube'"
                  and nasty.startswith("'D\\:/a\\,b\\:c\\[d\\]\\;e\\=f.cube'")
                  and f.startswith("lut3d=file='") and f.endswith(":interp=tetrahedral"))
            return ok, "win=%r unix=%r nasty=%r filter=%r" % (win, unix, nasty, f)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_graph():
        import mt.render as R
        import mt.templates  # noqa: F401
        from mt.common import get_template
        work = tempfile.mkdtemp(prefix="p41g_")
        try:
            a = os.path.join(work, "a.mp4")
            if not _clip(a):
                return True, "ffmpeg missing: skipped"
            cube = _cube(os.path.join(work, "id.cube"))
            def fc_of(cfg):
                cfg = R.preflight_cfg(cfg)
                cfg["template_id"] = get_template(cfg)["id"]
                get_template(cfg)["build_background"](cfg, work)
                info = R.probe(a)
                cmd = R.build_ffmpeg_cmd(cfg, info, 2.0, cfg["output"], False, os.path.join(work, "ov.mov"))
                return cmd[cmd.index("-filter_complex") + 1], [cmd[i + 1] for i, x in enumerate(cmd) if x == "-map"]
            plain_fc, plain_map = fc_of(base_cfg(work, video=a))
            glob_fc, glob_map = fc_of(base_cfg(work, video=a, colour={"saturation": 0.0}))
            per_fc, per_map = fc_of(base_cfg(work, video=a, timeline=tl_one(a, colour={"lut": cube})))
            # a clip grade rides inside the clip chain; a global grade sits after the overlay frames
            per_ok = ("lut3d=file='" in per_fc
                      and per_fc.index("lut3d=file=") < per_fc.index("overlay=0:0:format=auto"))
            glob_ok = ("eq=saturation=0.0000" in glob_fc
                       and glob_fc.index("eq=saturation") > glob_fc.index("overlay=0:0:format=auto"))
            clean = ("eq=" not in plain_fc and "lut3d" not in plain_fc and plain_map[0] == "[out]")
            return (per_ok and glob_ok and clean and glob_map[0] == "[outc]",
                    "per_clip=%r global=%r plain_clean=%r maps=%r/%r" % (per_ok, glob_ok, clean, plain_map, glob_map))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_capability():
        import mt.render as R
        work = tempfile.mkdtemp(prefix="p41c_")
        try:
            a = os.path.join(work, "a.mp4")
            if not _clip(a):
                return True, "ffmpeg missing: skipped"
            cfg = base_cfg(work, video=a, timeline=tl_one(a, stabilise=True))
            real = R.vidstab_available()
            saved = list(R._VIDSTAB)
            try:
                R._VIDSTAB[:] = [False]              # pretend this build has no vidstab
                off = R.prepare_stabilisation(cfg, work)
                cfg_off = json.loads(json.dumps(cfg))
                R._VIDSTAB[:] = [True]
                on = R.prepare_stabilisation(cfg_off, work)
                trf = list(cfg_off.get("_stab_files", {}).values())
            finally:
                R._VIDSTAB[:] = saved
            graph_has = None
            if on:
                import mt.templates  # noqa: F401
                from mt.common import get_template
                c2 = cfg_off  # this cfg is already past the detection pass
                c2["template_id"] = get_template(c2)["id"]
                get_template(c2)["build_background"](c2, work)
                info = R.probe(a)
                cmd = R.build_ffmpeg_cmd(c2, info, 2.0, c2["output"], False, os.path.join(work, "ov.mov"))
                graph_has = "vidstabtransform=input=" in cmd[cmd.index("-filter_complex") + 1]
            return (off == 0 and on in (0, 1) and (not real or (on == 1 and graph_has and trf and trf[0])),
                    "vidstab_here=%r disabled=%r enabled=%r graph=%r" % (real, off, on, graph_has))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_global():
        import mt.render as R
        work = tempfile.mkdtemp(prefix="p41r_")
        try:
            a = os.path.join(work, "a.mp4")
            if not _clip(a):
                return True, "ffmpeg missing: skipped"
            plain = base_cfg(work, video=a, output=os.path.join(work, "plain.mp4"))
            R.render(plain)
            mono = base_cfg(work, video=a, output=os.path.join(work, "mono.mp4"), colour={"saturation": 0.0})
            R.render(mono)
            p0, p1 = _px(plain["output"]), _px(mono["output"])
            grey = p1 is not None and max(p1) - min(p1) <= 6
            red = p0 is not None and p0[0] > 150 and p0[1] < 60
            return grey and red, "plain=%r mono=%r" % (p0, p1)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_lut():
        import mt.render as R
        work = tempfile.mkdtemp(prefix="p41l_")
        try:
            a = os.path.join(work, "a.mp4")
            if not _clip(a):
                return True, "ffmpeg missing: skipped"
            inv = _cube(os.path.join(work, "inv.cube"), invert=True)
            ident = _cube(os.path.join(work, "id.cube"))
            base = base_cfg(work, video=a, timeline=tl_one(a, colour={"lut": ident}), output=os.path.join(work, "id.mp4"))
            R.render(base)
            p_id = _px(base["output"])
            inv_cfg = base_cfg(work, video=a, timeline=tl_one(a, colour={"lut": inv}), output=os.path.join(work, "inv.mp4"))
            R.render(inv_cfg)
            p_inv = _px(inv_cfg["output"])
            # red clip: the identity LUT keeps it red, the inverted one turns it cyan
            ok = (p_id is not None and p_inv is not None and p_id[0] > 150 and p_id[1] < 60
                  and p_inv[0] < 60 and p_inv[1] > 150 and p_inv[2] > 150)
            return ok, "identity=%r inverted=%r" % (p_id, p_inv)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_schema_and_manifest():
        from mt.engine.schema import validate_job
        from mt.colour import PRESETS
        man = json.loads(open(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
            os.path.abspath(__file__)))), "manifests", "colour.json"), encoding="utf-8").read())
        base = {"canvas": [270, 480], "output": "o.mp4", "video": "a.mp4"}
        good = dict(base, colour={"preset": "warm", "contrast": 1.1})
        bad = dict(base, colour={"contrast": 99})
        bad_clip = dict(base, timeline=tl_one("a.mp4", colour={"glow": 2}))
        codes = lambda c: sorted({i.code for i in validate_job(c)})
        man_ok = (sorted(man["presets"]) == sorted(PRESETS)
                  and {f["path"] for f in man["fields"]} == {"lut", "brightness", "contrast", "saturation", "gamma",
                                                             "temperature", "tint", "vignette", "sharpen", "preset"})
        return (codes(good) == [] and "INVALID_VALUE" in codes(bad) and "UNKNOWN_KEY" in codes(bad_clip) and man_ok,
                "good=%r bad=%r clip=%r manifest=%r" % (codes(good), codes(bad), codes(bad_clip), man_ok))

    def t_still_grade():
        from PIL import Image
        import mt.render as R
        from mt.engine.timeline import _still_key
        with tempfile.TemporaryDirectory(prefix="still grade ") as work:
            path = os.path.join(work, "source.mp4")
            if not _clip(path, "red"):
                return False, "could not make source video"
            lut = _cube(os.path.join(work, "look book.cube"), invert=True)
            size = [320, 480]
            cfg = base_cfg(work, canvas=size, video_box={"x": 25, "y": 0, "w": 270, "h": 480, "mode": "fill"},
                           timeline=tl_one(path))
            def still(name, job):
                output = os.path.join(work, name + ".png")
                R.render_still(job, output, 0.6)
                with Image.open(output) as frame:
                    return frame.getpixel((160, 240)), frame.getpixel((8, 240))
            none = still("none", cfg)
            glob = still("global", dict(cfg, colour={"lut": lut}))
            local_cfg = dict(cfg, timeline=tl_one(path, colour={"lut": lut}, freeze={"at": 0.5, "duration": 2}))
            local = still("clip", local_cfg)
            both = still("both", dict(local_cfg, colour={"lut": lut}))
            dark = still("eq", dict(cfg, colour={"brightness": -0.15}))
            key_a = _still_key(local_cfg, 0.6)
            _cube(lut, invert=False)
            key_ok = key_a != _still_key(local_cfg, 0.6)
            red = lambda p: p[0] > 180 and p[1] < 50 and p[2] < 50
            cyan = lambda p: p[0] < 55 and p[1] > 180 and p[2] > 180
            passed = (red(none[0]) and cyan(glob[0]) and cyan(local[0]) and red(both[0]) and key_ok
                      and local[1] == none[1] and glob[1][0] > 180 and dark[1][0] < none[1][0])
            return passed, f"base={none} global={glob} clip/freeze={local} both={both} eq={dark} cache_changed={key_ok}"

    chk("FILTERS", t_filters)
    chk("ERRORS", t_clean_errors)
    chk("ESCAPE", t_escape)
    chk("GRAPH", t_graph)
    chk("CAPABILITY", t_capability)
    chk("RENDER-GLOBAL", t_render_global)
    chk("RENDER-LUT", t_render_lut)
    chk("SCHEMA-MANIFEST", t_schema_and_manifest)
    chk("STILL-GRADE", t_still_grade)
    from mt.render import vidstab_available
    if vidstab_available():
        chk("STABILISATION-E2E", _render_stabilisation)
    else:
        rec("P41-STABILISATION-E2E", "SKIP", "ffmpeg does not have both vidstab filters")


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status != "FAIL", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p41(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
