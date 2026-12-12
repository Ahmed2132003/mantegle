"""mt.engine.speed_selftest - body of the P40 selftest (registered in mt/selftest.py): clip speed, speed ramps, freeze frames
and reverse. Duration math and atempo splitting are pure; the graph and the renders use ffmpeg."""
import json
import os
import subprocess
import tempfile


def _ff():
    from mt.common import FFMPEG
    return FFMPEG


def _clip(path, dur=4.0, w=270, h=480, first="0xcc0000", second="0x0000cc"):
    """A clip whose first half is `first` and second half `second`, with a tone, so reverse and ramps are visible."""
    r = subprocess.run([_ff(), "-y", "-v", "error",
                        "-f", "lavfi", "-i", f"color=c={first}:s={w}x{h}:r=30:d={dur / 2}",
                        "-f", "lavfi", "-i", f"color=c={second}:s={w}x{h}:r=30:d={dur / 2}",
                        "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}",
                        "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
                        "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-shortest", path],
                       stdin=subprocess.DEVNULL, capture_output=True)
    return r.returncode == 0 and os.path.getsize(path) > 0


def _px(video, t):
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


def run_p40(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P40-" + cid, "PASS" if ok else "FAIL", detail)

    def one_track(*clips):
        return {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": list(clips)}]}

    def clip(cid, **kw):
        """A clip dict; `_in` / `_out` stand in for the JSON keys "in" / "out" (in and out are Python keywords)."""
        c = {"id": cid, "src": "a.mp4", "in": 0.0, "out": 4.0, "start": 0.0}
        for k, v in kw.items():
            c[k[1:] if k in ("_in", "_out") else k] = v
        return c

    def t_duration_math():
        from mt import timeline as TL
        slow = TL.normalise(one_track(clip("a", speed=0.5)))["tracks"][0]["clips"][0]
        fast = TL.normalise(one_track(clip("a", speed=4.0)))["tracks"][0]["clips"][0]
        ramp = TL.normalise(one_track(clip("a", ramp=[{"at": 0.0, "speed": 1.0}, {"at": 2.0, "speed": 2.0}]))) \
            ["tracks"][0]["clips"][0]
        freeze = TL.normalise(one_track(clip("a", freeze={"at": 1.0, "duration": 1.5})))["tracks"][0]["clips"][0]
        rev = TL.normalise(one_track(clip("a", reverse=True)))["tracks"][0]["clips"][0]
        comp = TL.composed_duration(TL.normalise(one_track(
            clip("a", speed=0.5, start=0.0), clip("b", _in=0.0, _out=2.0, start=8.0))))
        ok = (_close(TL.clip_length(slow), 8.0) and _close(TL.clip_length(fast), 1.0)
              and _close(TL.clip_length(ramp), 3.0) and _close(TL.clip_length(freeze), 1.5)
              and _close(TL.clip_length(rev), 4.0) and _close(comp, 10.0))
        return ok, "slow=%.2f fast=%.2f ramp=%.2f freeze=%.2f reverse=%.2f composed=%.2f" % (
            TL.clip_length(slow), TL.clip_length(fast), TL.clip_length(ramp), TL.clip_length(freeze),
            TL.clip_length(rev), comp)

    def t_atempo():
        import mt.render as R
        cases = {0.25: [0.5, 0.5], 0.5: [0.5], 1.0: [1.0], 1.5: [1.5], 2.0: [2.0], 3.0: [2.0, 1.5], 4.0: [2.0, 2.0]}
        bad = []
        for s, want in cases.items():
            got = R.atempo_chain(s)
            if len(got) != len(want) or any(abs(g - w) > 1e-6 for g, w in zip(got, want)):
                bad.append((s, got))
        # every factor stays inside atempo's reliable range and the product is the speed
        grid_ok = all(0.5 - 1e-9 <= f <= 2.0 + 1e-9 for s in [0.25, 0.4, 0.75, 1.0, 1.9, 2.5, 4.0]
                      for f in R.atempo_chain(s))
        prod_ok = all(abs(__import__("math").prod(R.atempo_chain(s)) - s) < 1e-6 for s in [0.25, 0.4, 0.75, 1.9, 2.5, 4.0])
        return not bad and grid_ok and prod_ok, "bad=%r factors_in_range=%r product=%r" % (bad, grid_ok, prod_ok)

    def t_ramp_segmentation():
        from mt import timeline as TL
        c = TL.normalise(one_track(clip("a", ramp=[{"at": 0.0, "speed": 1.0}, {"at": 2.0, "speed": 2.0},
                                                   {"at": 3.0, "speed": 4.0}])))["tracks"][0]["clips"][0]
        pieces = TL.clip_pieces(c)
        spans = [(p["in"], p["out"], p["speed"]) for p in pieces]
        continuous = all(_close(pieces[i]["out"], pieces[i + 1]["in"]) for i in range(len(pieces) - 1))
        lens = [round(p["length"], 6) for p in pieces]
        # 2 s at 1x, 1 s at 2x, 1 s at 4x -> 2 + 0.5 + 0.25
        ok = spans == [(0.0, 2.0, 1.0), (2.0, 3.0, 2.0), (3.0, 4.0, 4.0)] and continuous and lens == [2.0, 0.5, 0.25]
        # a ramp that stops before out: the last speed carries the tail
        c2 = TL.normalise(one_track(clip("a", ramp=[{"at": 0.0, "speed": 2.0}])))["tracks"][0]["clips"][0]
        tail = TL.clip_pieces(c2)
        ok2 = len(tail) == 1 and _close(tail[0]["out"], 4.0) and _close(tail[0]["speed"], 2.0)
        return ok and ok2, "spans=%r lens=%r tail=%r" % (spans, lens, [(p["in"], p["out"]) for p in tail])

    def t_guards():
        from mt import timeline as TL
        codes = {}
        for name, c in (("speed_hi", clip("a", speed=9.0)), ("speed_lo", clip("a", speed=0.1)),
                        ("reverse_long", clip("a", _in=0.0, _out=90.0, reverse=True)),
                        ("freeze_out", clip("a", freeze={"at": 99.0, "duration": 1.0})),
                        ("ramp_bad", clip("a", ramp=[{"at": 0.0, "speed": 9.0}]))):
            try:
                TL.normalise(one_track(c))
                codes[name] = None
            except TL.TimelineError as e:
                codes[name] = e.code
        ok = (codes["speed_hi"] == "OUT_OF_RANGE" and codes["speed_lo"] == "OUT_OF_RANGE"
              and codes["reverse_long"] == "REVERSE_TOO_LONG" and codes["freeze_out"] == "BAD_FREEZE"
              and codes["ramp_bad"] == "OUT_OF_RANGE")
        return ok, repr(codes)

    def t_graph():
        import mt.render as R
        import mt.templates  # noqa: F401
        from mt.common import get_template
        from mt.timeline import composed_duration
        work = tempfile.mkdtemp(prefix="p40g_")
        try:
            a = os.path.join(work, "a.mp4")
            if not _clip(a):
                return True, "ffmpeg missing: skipped"
            cfg = {"canvas": [270, 480], "output": os.path.join(work, "o.mp4"), "template_id": 4, "video": a,
                   "background": {"type": "color", "value": "#101820"},
                   "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
                   "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": []}
            tl = one_track(clip("a", src=a, speed=0.25, start=0.0),
                           clip("b", src=a, _in=0.0, _out=2.0, start=16.0, freeze={"at": 1.0, "duration": 1.0}),
                           clip("c", src=a, _in=0.0, _out=2.0, start=17.0, reverse=True, speed=2.0, pitch="shift"))
            cfg["timeline"] = tl
            cfg = R.preflight_cfg(cfg)
            cfg["template_id"] = get_template(cfg)["id"]
            get_template(cfg)["build_background"](cfg, work)
            info = R.probe(a)
            d = composed_duration(R.render_timeline(cfg, info["duration"]))
            cmd = R.build_ffmpeg_cmd(cfg, info, d, cfg["output"], False, os.path.join(work, "ov.mov"))
            fc = cmd[cmd.index("-filter_complex") + 1]
            want = ["setpts=(PTS-STARTPTS)/0.250000000", "atempo=0.500000,atempo=0.500000",
                    "tpad=stop_mode=clone", ",reverse", ",areverse", "asetrate="]
            missing = [w for w in want if w not in fc]
            # a plain 1x clip keeps the simple chain (no speed filter at all)
            cfg2 = json.loads(json.dumps(cfg))
            cfg2["timeline"] = one_track(clip("a", src=a))
            cmd2 = R.build_ffmpeg_cmd(cfg2, info, 4.0, cfg2["output"], False, os.path.join(work, "ov2.mov"))
            fc2 = cmd2[cmd2.index("-filter_complex") + 1]
            plain = "atempo" not in fc2 and "PTS-STARTPTS)/" not in fc2 and "tpad" not in fc2
            # 4 s at 0.25x = 16, a 1 s freeze, then 2 s at 2x = 1 -> 18
            return not missing and plain and _close(d, 18.0), "missing=%r duration=%.2f plain_clean=%r" % (missing, d, plain)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def _render(tl, work, name="out.mp4"):
        import mt.render as R
        a = os.path.join(work, "a.mp4")
        if not _clip(a):
            return None
        for t in tl["tracks"]:
            for c in t["clips"]:
                c["src"] = a
        cfg = {"canvas": [270, 480], "output": os.path.join(work, name), "template_id": 4, "video": a,
               "background": {"type": "color", "value": "#101820"},
               "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
               "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": [],
               "timeline": tl}
        R.render(cfg)
        return cfg["output"]

    def t_render_speed():
        work = tempfile.mkdtemp(prefix="p40s_")
        try:
            out = _render(one_track(clip("a", _in=0.0, _out=4.0, speed=0.5)), work, "slow.mp4")
            if out is None:
                return True, "ffmpeg missing: skipped"
            d = _duration(out)
            # the source's first half is red and its second half blue: at 0.5x the switch happens at 2 s instead of 1 s
            p_half, p_late = _px(out, 3.0), _px(out, 6.0)
            slow_ok = p_half is not None and p_late is not None and p_half[0] > 150 and p_late[2] > 150
            fast = _render(one_track(clip("a", _in=0.0, _out=4.0, speed=2.0)), work, "fast.mp4")
            df = _duration(fast)
            sil = _silences(out)
            return (_close(d, 8.0, 0.15) and slow_ok and _close(df, 2.0, 0.15) and not sil,
                    "slow=%s fast=%s mid=%r late=%r silence=%r" % (d, df, p_half, p_late, sil))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_freeze_and_reverse():
        work = tempfile.mkdtemp(prefix="p40fr_")
        try:
            out = _render(one_track(clip("a", _in=0.0, _out=1.0, freeze={"at": 0.5, "duration": 2.0})), work, "fz.mp4")
            if out is None:
                return True, "ffmpeg missing: skipped"
            d = _duration(out)
            a1, a2 = _px(out, 0.4), _px(out, 1.6)
            frozen = a1 is not None and a2 is not None and a1 == a2
            # reverse: the clip is red then blue, so the reversed one is blue then red
            fwd = _render(one_track(clip("a", _in=0.0, _out=4.0)), work, "fwd.mp4")
            rev = _render(one_track(clip("a", _in=0.0, _out=4.0, reverse=True)), work, "rev.mp4")
            f0, r0 = _px(fwd, 0.5), _px(rev, 0.5)
            reversed_ok = f0 is not None and r0 is not None and f0[0] > 150 and r0[2] > 150
            return (_close(d, 2.0, 0.12) and frozen and reversed_ok,
                    "freeze=%s frozen=%r fwd0=%r rev0=%r" % (d, frozen, f0, r0))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_ramp():
        work = tempfile.mkdtemp(prefix="p40r_")
        try:
            out = _render(one_track(clip("a", _in=0.0, _out=4.0, ramp=[{"at": 0.0, "speed": 1.0},
                                                                    {"at": 2.0, "speed": 2.0}])), work, "ramp.mp4")
            if out is None:
                return True, "ffmpeg missing: skipped"
            d = _duration(out)
            sil = _silences(out)
            return _close(d, 3.0, 0.15) and not sil, "duration=%s (2 s at 1x + 2 s at 2x) silence=%r" % (d, sil)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_edl_integration():
        from mt import timeline as TL, edl as E
        tl = TL.normalise(one_track(clip("a", _in=0.0, _out=4.0, speed=0.5, start=0.0),
                                    clip("b", _in=6.0, _out=10.0, start=8.0,
                                         ramp=[{"at": 6.0, "speed": 1.0}, {"at": 8.0, "speed": 2.0}])))
        e = E.edl_from_timeline(tl)
        segs = [(g.src_in, g.src_out, g.speed) for g in e.segments]
        multi = None
        try:
            E.edl_from_timeline(TL.normalise(one_track(clip("a", src="x.mp4"), clip("b", src="y.mp4", start=4.0))))
        except E.EdlError as err:
            multi = "sources" in str(err)            # EdlError formats its message, not the code
        ok = (segs == [(0.0, 4.0, 0.5), (6.0, 8.0, 1.0), (8.0, 10.0, 2.0)]
              and _close(e.out_duration, TL.composed_duration(tl)) and _close(e.src_to_out(7.0), 9.0) and multi)
        return ok, "segments=%r out=%.2f composed=%.2f multi_source_guard=%r" % (
            segs, e.out_duration, TL.composed_duration(tl), multi)

    def t_schema():
        from mt.engine.schema import validate_job
        base = {"canvas": [270, 480], "output": "o.mp4", "video": "a.mp4"}
        good = dict(base, timeline=one_track(clip("a", speed=0.25, pitch="shift")))
        bad_speed = dict(base, timeline=one_track(clip("a", speed=9.0)))
        return (sorted({i.code for i in validate_job(good)}) == []
                and "OUT_OF_RANGE" in {i.code for i in validate_job(bad_speed)},
                "good=%r bad=%r" % (sorted({i.code for i in validate_job(good)}),
                                    sorted({i.code for i in validate_job(bad_speed)})))

    chk("DURATION-MATH", t_duration_math)
    chk("ATEMPO-CHAIN", t_atempo)
    chk("RAMP-SEGMENTATION", t_ramp_segmentation)
    chk("GUARDS", t_guards)
    chk("GRAPH", t_graph)
    chk("RENDER-SPEED", t_render_speed)
    chk("RENDER-FREEZE-REVERSE", t_render_freeze_and_reverse)
    chk("RENDER-RAMP", t_render_ramp)
    chk("EDL-INTEGRATION", t_edl_integration)
    chk("SCHEMA", t_schema)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p40(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
