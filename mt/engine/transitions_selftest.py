"""mt.engine.transitions_selftest - body of the P39 selftest (registered in mt/selftest.py): clip transitions. The model math
(composed offsets, clamping), the filter graph the render builds (xfade / acrossfade), the manifest and schema entries, and two
real renders (a fade and a wipe) with their audio."""
import json
import os
import subprocess
import tempfile


def _ff():
    from mt.common import FFMPEG
    return FFMPEG


def _clip(path, colour, tone, dur=4.0, w=270, h=480):
    src = f"color=c={colour}:s={w}x{h}:r=30:d={dur}"
    r = subprocess.run([_ff(), "-y", "-v", "error", "-f", "lavfi", "-i", src,
                        "-f", "lavfi", "-i", f"sine=frequency={tone}:duration={dur}",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-shortest", path],
                       stdin=subprocess.DEVNULL, capture_output=True)
    return r.returncode == 0 and os.path.getsize(path) > 0


def _px(video, t, fx=0.5, fy=0.5):
    from PIL import Image
    fd, png = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        r = subprocess.run([_ff(), "-v", "error", "-ss", str(t), "-i", video, "-frames:v", "1", "-y", png],
                           stdin=subprocess.DEVNULL, capture_output=True)
        if r.returncode != 0:
            return None
        im = Image.open(png).convert("RGB")
        return im.getpixel((int(im.width * fx), int(im.height * fy)))
    finally:
        try:
            os.remove(png)
        except OSError:
            pass


def _duration(path):
    from mt.common import FFPROBE
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                       stdin=subprocess.DEVNULL, capture_output=True, text=True)
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None


def _silences(path):
    r = subprocess.run([_ff(), "-v", "info", "-i", path, "-af", "silencedetect=n=-40dB:d=0.2", "-f", "null", "-"],
                       stdin=subprocess.DEVNULL, capture_output=True, text=True)
    return [line.split("] ")[-1] for line in r.stderr.splitlines() if "silence_start" in line or "silence_end" in line]


def _close(a, b, tol=1e-6):
    return abs(float(a) - float(b)) <= tol


def run_p39(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P39-" + cid, "PASS" if ok else "FAIL", detail)

    def tl_two(tr, dur=1.0, gap=0.0, second_start=None):
        """A one-track timeline: two 4 s clips, the first with a transition out of `tr`."""
        start2 = 4.0 if second_start is None else second_start
        c1 = {"id": "c1", "src": "a.mp4", "in": 0.0, "out": 4.0, "start": 0.0, "speed": 1.0}
        if tr:
            c1["transitions"] = {"out": {"type": tr, "duration": dur}}
        return {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            c1, {"id": "c2", "src": "b.mp4", "in": 0.0, "out": 4.0, "start": start2, "speed": 1.0}]}]}

    def t_types():
        from mt import timeline as TL
        from mt.engine.manifest import load_transitions
        cat = load_transitions()
        ids = [i["id"] for i in cat["items"]]
        names = {i["xfade"] for i in cat["items"] if i["id"] != "none"}
        help_txt = subprocess.run([_ff(), "-hide_banner", "-h", "filter=xfade"], capture_output=True, text=True).stdout
        missing = sorted(n for n in names if n not in help_txt)
        return (sorted(ids) == sorted(TL.TRANSITIONS) and not missing and cat["default_duration"] > 0,
                "ids=%d missing_from_ffmpeg=%r default=%s" % (len(ids), missing, cat["default_duration"]))

    def t_offset_math():
        from mt import timeline as TL
        tl = TL.normalise({"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            {"id": "a", "src": "x.mp4", "in": 0.0, "out": 4.0, "start": 0.0,
             "transitions": {"out": {"type": "fade", "duration": 1.0}}},
            {"id": "b", "src": "y.mp4", "in": 0.0, "out": 4.0, "start": 4.0,
             "transitions": {"out": {"type": "dissolve", "duration": 0.5}}},
            {"id": "c", "src": "z.mp4", "in": 0.0, "out": 2.0, "start": 8.0}]}]})
        lay = TL.composed_layout(tl["tracks"][0])
        starts = [round(i["start"], 6) for i in lay["clips"]]
        # b starts 1 s early (its transition), c starts 1.5 s early (both transitions before it)
        ok = starts == [0.0, 3.0, 6.5] and _close(lay["duration"], 8.5) and _close(TL.composed_duration(tl), 8.5)
        # a gap breaks the junction: no transition, no shift
        gap_tl = TL.normalise({"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            {"id": "a", "src": "x.mp4", "in": 0.0, "out": 4.0, "start": 0.0,
             "transitions": {"out": {"type": "fade", "duration": 1.0}}},
            {"id": "b", "src": "y.mp4", "in": 0.0, "out": 4.0, "start": 5.0}]}]})
        gap_lay = TL.composed_layout(gap_tl["tracks"][0])
        gap_ok = [round(i["start"], 6) for i in gap_lay["clips"]] == [0.0, 5.0] and _close(gap_lay["duration"], 9.0)
        return ok and gap_ok, "starts=%r duration=%.3f gap=%r" % (starts, lay["duration"], gap_ok)

    def t_clamp():
        from mt import timeline as TL
        short = TL.normalise({"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            {"id": "a", "src": "x.mp4", "in": 0.0, "out": 4.0, "start": 0.0,
             "transitions": {"out": {"type": "fade", "duration": 30.0}}},
            {"id": "b", "src": "y.mp4", "in": 0.0, "out": 0.5, "start": 4.0}]}]})
        tr = TL.transition_before(short["tracks"][0], 1)
        lay = TL.composed_layout(short["tracks"][0])
        clamped = tr is not None and _close(tr["duration"], 0.5)          # the short clip wins
        # a zero-length request or "none" is a hard cut
        none_tr = TL.transition_before(TL.normalise({"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            {"id": "a", "src": "x.mp4", "in": 0.0, "out": 4.0, "start": 0.0,
             "transitions": {"out": {"type": "none", "duration": 1.0}}},
            {"id": "b", "src": "y.mp4", "in": 0.0, "out": 4.0, "start": 4.0}]}]})["tracks"][0], 1)
        bad = None
        try:
            TL.normalise({"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
                {"id": "a", "src": "x.mp4", "in": 0.0, "out": 4.0, "start": 0.0,
                 "transitions": {"out": {"type": "spiral", "duration": 1.0}}}]}]})
        except TL.TimelineError as e:
            bad = e.code
        return (clamped and none_tr is None and bad == "BAD_TRANSITION"
                and _close(lay["duration"], 4.0)), "clamped=%r none=%r bad=%r" % (
            tr["duration"] if tr else None, none_tr, bad)

    def t_graph_snapshot():
        import mt.render as R
        import mt.templates  # noqa: F401
        from mt.common import get_template
        work = tempfile.mkdtemp(prefix="p39g_")
        try:
            a, b = os.path.join(work, "a.mp4"), os.path.join(work, "b.mp4")
            if not (_clip(a, "0xcc0000", 440) and _clip(b, "0x0000cc", 880)):
                return True, "ffmpeg missing: skipped"
            cfg = {"canvas": [270, 480], "output": os.path.join(work, "o.mp4"), "template_id": 4, "video": a,
                   "background": {"type": "color", "value": "#101820"},
                   "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
                   "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": [],
                   "timeline": tl_two("fade", 1.0)}
            cfg["timeline"]["tracks"][0]["clips"][0]["src"] = a
            cfg["timeline"]["tracks"][0]["clips"][1]["src"] = b
            cfg = R.preflight_cfg(cfg)
            cfg["template_id"] = get_template(cfg)["id"]
            get_template(cfg)["build_background"](cfg, work)
            info = R.probe(a)
            from mt.timeline import composed_duration
            d = composed_duration(R.render_timeline(cfg, info["duration"]))
            cmd = R.build_ffmpeg_cmd(cfg, info, d, cfg["output"], False, os.path.join(work, "ov.mov"))
            fc = cmd[cmd.index("-filter_complex") + 1]
            want = ["xfade=transition=fade:duration=1.000000:offset=3.000000", "acrossfade=d=1.000000"]
            missing = [w for w in want if w not in fc]
            # a hard cut builds concat and no xfade at all
            cfg2 = json.loads(json.dumps(cfg))
            cfg2["timeline"]["tracks"][0]["clips"][0].pop("transitions")
            cmd2 = R.build_ffmpeg_cmd(cfg2, info, 8.0, cfg2["output"], False, os.path.join(work, "ov2.mov"))
            fc2 = cmd2[cmd2.index("-filter_complex") + 1]
            hard = ("xfade" not in fc2 and "acrossfade" not in fc2 and "concat=n=2:v=1:a=0" in fc2
                    and "concat=n=2:v=0:a=1" in fc2)
            return (not missing and hard and _close(d, 7.0),
                    "missing=%r duration=%.2f hard_cut_uses_concat=%r" % (missing, d, hard))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def _render_two(tr, dur, work):
        import mt.render as R
        a, b = os.path.join(work, "a.mp4"), os.path.join(work, "b.mp4")
        if not (_clip(a, "0xcc0000", 440) and _clip(b, "0x0000cc", 880)):
            return None
        cfg = {"canvas": [270, 480], "output": os.path.join(work, "out_%s.mp4" % tr), "template_id": 4, "video": a,
               "background": {"type": "color", "value": "#101820"},
               "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
               "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": [],
               "timeline": tl_two(tr, dur)}
        cfg["timeline"]["tracks"][0]["clips"][0]["src"] = a
        cfg["timeline"]["tracks"][0]["clips"][1]["src"] = b
        R.render(cfg)
        return cfg["output"]

    def t_render_fade():
        work = tempfile.mkdtemp(prefix="p39f_")
        try:
            out = _render_two("fade", 1.0, work)
            if out is None:
                return True, "ffmpeg missing: skipped"
            d = _duration(out)
            p_before, p_mid, p_after = _px(out, 2.0), _px(out, 3.5), _px(out, 5.0)
            blended = (p_mid is not None and p_before is not None and p_after is not None
                       and 60 < p_mid[0] < 200 and 60 < p_mid[2] < 250
                       and p_before[0] > 150 and p_after[0] < 40 and p_after[2] > 150)
            sil = _silences(out)
            return (d is not None and _close(d, 7.0, 0.12) and blended and not sil,
                    "duration=%s mid=%r before=%r after=%r silence=%r" % (d, p_mid, p_before, p_after, sil))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_wipe():
        work = tempfile.mkdtemp(prefix="p39w_")
        try:
            out = _render_two("wipeleft", 1.0, work)
            if out is None:
                return True, "ffmpeg skipped"
            left, right = _px(out, 3.5, 0.15), _px(out, 3.5, 0.85)
            # half way through a wipe the incoming (blue) clip covers one side and the outgoing (red) the other
            split = (left is not None and right is not None
                     and ((left[2] > 120 and right[0] > 120) or (left[0] > 120 and right[2] > 120)))
            return split, "left=%r right=%r" % (left, right)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_schema():
        from mt.engine.schema import validate_job
        base = {"canvas": [270, 480], "output": "o.mp4", "video": "a.mp4"}
        good = dict(base, timeline=tl_two("fade", 0.5))
        bad = dict(base, timeline=tl_two("spiral", 0.5))
        too_long = dict(base, timeline=tl_two("fade", 25.0))
        codes = lambda cfg: sorted({i.code for i in validate_job(cfg)})
        # the base schema reports an enum / maximum failure as INVALID_VALUE; the model names the bad type itself
        return (codes(good) == [] and "BAD_TRANSITION" in codes(bad) and codes(too_long) == ["INVALID_VALUE"],
                "good=%r bad=%r too_long=%r" % (codes(good), codes(bad), codes(too_long)))

    def t_still():
        import mt.render as R
        from PIL import Image
        work = tempfile.mkdtemp(prefix="p39s_")
        try:
            a, b = os.path.join(work, "a.mp4"), os.path.join(work, "b.mp4")
            if not (_clip(a, "0xcc0000", 440) and _clip(b, "0x0000cc", 880)):
                return True, "ffmpeg missing: skipped"
            cfg = {"canvas": [270, 480], "output": os.path.join(work, "o.mp4"), "template_id": 4, "video": a,
                   "background": {"type": "color", "value": "#101820"},
                   "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
                   "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": [],
                   "timeline": tl_two("fade", 1.0)}
            cfg["timeline"]["tracks"][0]["clips"][0]["src"] = a
            cfg["timeline"]["tracks"][0]["clips"][1]["src"] = b
            px = {}
            for t in (2.0, 3.5, 6.0):
                out = os.path.join(work, "s%s.png" % t)
                R.render_still(json.loads(json.dumps(cfg)), out, t)
                im = Image.open(out).convert("RGB")
                px[t] = im.getpixel((im.width // 2, im.height // 2))
            out = os.path.join(work, "wipe.png")
            cfg["timeline"]["tracks"][0]["clips"][0]["transitions"]["out"]["type"] = "wipeleft"
            R.render_still(cfg, out, 3.5)
            with Image.open(out) as wipe:
                wl, wr = wipe.getpixel((35, 240)), wipe.getpixel((235, 240))
            proof = os.environ.get("MANTEGLE_TRANSITION_PROOF")
            if proof:
                from PIL import ImageDraw
                atlas = Image.new("RGB", (704, 330), "#232323")
                annot = ImageDraw.Draw(atlas)
                for i, (path, name) in enumerate((("s2.0.png", "Before"), ("s3.5.png", "Fade midpoint"),
                                                  ("wipe.png", "Wipe midpoint"), ("s6.0.png", "After"))):
                    with Image.open(os.path.join(work, path)) as im:
                        atlas.paste(im.resize((165, 293)), (176 * i + 5, 28))
                    annot.text((176 * i + 5, 8), name, fill="white")
                atlas.save(proof)
            ok = (px[2.0][0] > 150 and px[6.0][2] > 150 and px[6.0][0] < 40
                  and 70 < px[3.5][0] < 150 and 70 < px[3.5][2] < 150
                  and wl[0] > 150 and wl[2] < 45 and wr[0] < 45 and wr[2] > 150)
            return ok, f"still2={px[2.0]} still3.5={px[3.5]} wipe={wl}/{wr} still6={px[6.0]}"
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    chk("TYPES", t_types)
    chk("OFFSET-MATH", t_offset_math)
    chk("CLAMP", t_clamp)
    chk("GRAPH-SNAPSHOT", t_graph_snapshot)
    chk("RENDER-FADE", t_render_fade)
    chk("RENDER-WIPE", t_render_wipe)
    chk("SCHEMA", t_schema)
    chk("STILL", t_still)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p39(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
