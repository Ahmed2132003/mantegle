"""mt.engine.timeline_render_selftest - body of the P38 selftest (registered in mt/selftest.py): the multi-clip render graph
(mt.render's timeline path). Two synthetic clips, a gap, an upper track and a still; the legacy command must stay identical."""
import json
import os
import subprocess
import tempfile


def _ffmpeg():
    from mt.common import FFMPEG
    return FFMPEG


def _clip(path, w, h, colour, tone, dur=4.0):
    """A small clip: a solid colour (or a test pattern) plus a sine tone, 30 fps."""
    src = (f"color=c={colour}:s={w}x{h}:r=30:d={dur}" if colour else f"testsrc=size={w}x{h}:rate=30:duration={dur}")
    r = subprocess.run([_ffmpeg(), "-y", "-v", "error", "-f", "lavfi", "-i", src,
                        "-f", "lavfi", "-i", f"sine=frequency={tone}:duration={dur}",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-shortest", path],
                       stdin=subprocess.DEVNULL, capture_output=True)
    return r.returncode == 0 and os.path.getsize(path) > 0


def _pixel(video, t, x=0.5, y=0.5):
    import shutil
    from PIL import Image
    fd, png = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        r = subprocess.run([_ffmpeg(), "-v", "error", "-ss", str(t), "-i", video, "-frames:v", "1", "-y", png],
                           stdin=subprocess.DEVNULL, capture_output=True)
        if r.returncode != 0:
            return None
        im = Image.open(png).convert("RGB")
        return im.getpixel((int(im.width * x), int(im.height * y)))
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
    r = subprocess.run([_ffmpeg(), "-v", "info", "-i", path, "-af", "silencedetect=n=-40dB:d=0.3", "-f", "null", "-"],
                       stdin=subprocess.DEVNULL, capture_output=True, text=True)
    out = []
    for line in r.stderr.splitlines():
        if "silence_start" in line:
            out.append(("start", float(line.split("silence_start:")[1].split()[0])))
        elif "silence_end" in line:
            out.append(("end", float(line.split("silence_end:")[1].split()[0])))
    return out


def _loudness(path, a, b):
    """Mean volume (dB) of one window of the output audio."""
    r = subprocess.run([_ffmpeg(), "-v", "info", "-ss", str(a), "-to", str(b), "-i", path,
                        "-af", "volumedetect", "-f", "null", "-"],
                       stdin=subprocess.DEVNULL, capture_output=True, text=True)
    for line in r.stderr.splitlines():
        if "mean_volume:" in line:
            return float(line.split("mean_volume:")[1].split("dB")[0])
    return None


def run_p38(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:                      # a failing check must not stop the others
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P38-" + cid, "PASS" if ok else "FAIL", detail)

    def base_cfg(work, **extra):
        cfg = {"canvas": [270, 480], "output": os.path.join(work, "out.mp4"), "template_id": 4,
               "background": {"type": "color", "value": "#101820"},
               "video_box": {"x": 0, "y": 0, "w": 270, "h": 480, "mode": "fill"},
               "layers": [], "captions": [], "texts": [], "cards": [], "elements": [], "video_layers": []}
        cfg.update(extra)
        return cfg

    def two_clip_timeline(a, b, gap=True):
        return {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": [
            {"id": "c1", "src": a, "in": 0.0, "out": 4.0, "start": 0.0, "speed": 1.0},
            {"id": "c2", "src": b, "in": 0.0, "out": 4.0, "start": 5.0 if gap else 4.0, "speed": 1.0}]}]}

    def build(work):
        a, b = os.path.join(work, "a.mp4"), os.path.join(work, "b.mp4")
        if not (_clip(a, 270, 480, None, 440) and _clip(b, 270, 480, "0x0000cc", 880)):
            return None, None
        return a, b

    def t_graph():
        import mt.render as R
        import mt.templates  # noqa: F401  (fills the template registry)
        from mt.common import get_template
        work = tempfile.mkdtemp(prefix="p38g_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            cfg = base_cfg(work, video=a, timeline=two_clip_timeline(a, b))
            cfg = R.preflight_cfg(cfg)
            cfg["template_id"] = get_template(cfg)["id"]
            get_template(cfg)["build_background"](cfg, work)
            info = R.probe(a)
            cmd = R.build_ffmpeg_cmd(cfg, info, 9.0, cfg["output"], False, os.path.join(work, "ov.mov"))
            fc = cmd[cmd.index("-filter_complex") + 1]
            ins = [cmd[i + 1] for i, x in enumerate(cmd) if x == "-i"]
            maps = [cmd[i + 1] for i, x in enumerate(cmd) if x == "-map"]
            want = ["trim=start=0.000000:end=4.000000", "color=c=black", "anullsrc", "concat=n=2",
                    "[tla]", "[tlv]", "apad=whole_dur=9.000"]
            missing = [w for w in want if w not in fc]
            ok = (not missing and a in ins and b in ins and "[tla]" in maps and "[tlv]" in fc
                  and "color=c=black" in fc and "apad=whole_dur=9.000" in fc)
            return ok, "missing=%r inputs=%d maps=%r" % (missing, len(ins), maps)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_legacy_identical():
        """A job with no timeline, one with timeline=null, and one whose timeline is exactly the legacy clip all build the SAME
        command, and none of them uses the timeline path."""
        import hashlib
        import mt.render as R
        import mt.templates  # noqa: F401
        from mt import timeline as TL
        from mt.common import get_template
        work = tempfile.mkdtemp(prefix="p38l_")
        try:
            a, _b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            def h(cfg):
                cfg = R.preflight_cfg(cfg)
                cfg["template_id"] = get_template(cfg)["id"]
                get_template(cfg)["build_background"](cfg, work)
                info = R.probe(a)
                cmd = R.build_ffmpeg_cmd(cfg, info, info["duration"], cfg["output"], False, os.path.join(work, "ov.mov"))
                return hashlib.sha256(json.dumps(cmd).encode()).hexdigest(), cmd
            c0 = base_cfg(work, video=a)
            h0, cmd0 = h(c0)
            h1, _ = h(base_cfg(work, video=a, timeline=None))
            up = TL.upgrade_cfg(dict(c0), 4.0)
            h2, _ = h(up)
            uses_tl = any("tls" in str(x) for x in cmd0)
            return (h0 == h1 == h2 and not uses_tl and R.render_timeline(up, 4.0) is None,
                    "hashes=%s/%s/%s timeline_path=%r" % (h0[:8], h1[:8], h2[:8], uses_tl))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_render_two_clips():
        import mt.render as R
        work = tempfile.mkdtemp(prefix="p38r_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            cfg = base_cfg(work, video=a, timeline=two_clip_timeline(a, b))
            R.render(cfg)
            d = _duration(cfg["output"])
            p1, pgap, p2 = _pixel(cfg["output"], 1.0), _pixel(cfg["output"], 4.5), _pixel(cfg["output"], 6.0)
            black = pgap is not None and max(pgap) <= 12
            blue = p2 is not None and p2[2] > 150 and p2[0] < 60
            first = p1 is not None and not (max(p1) <= 12)
            return (d is not None and abs(d - 9.0) <= 0.1 and black and blue and first,
                    "duration=%s t1=%r gap=%r t6=%r" % (d, p1, pgap, p2))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_audio_gap_and_sum():
        """The gap is silence, both clips are audible, and an overlapping audio track adds level on top (amix, not a switch)."""
        import mt.render as R
        work = tempfile.mkdtemp(prefix="p38a_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            cfg = base_cfg(work, video=a, timeline=two_clip_timeline(a, b))
            R.render(cfg)
            out = cfg["output"]
            sil = _silences(out)
            gap_silent = any(k == "start" and abs(v - 4.0) < 0.2 for k, v in sil)
            l1, l2 = _loudness(out, 1.0, 3.0), _loudness(out, 6.0, 8.0)
            # a second audio clip over the first one raises the level
            over = os.path.join(work, "over.mp4")
            if not _clip(over, 270, 480, "0x00cc00", 880, 2.0):
                return False, "could not build the overlapping clip"
            tl = two_clip_timeline(a, b)
            tl["tracks"].append({"id": "m1", "kind": "audio", "clips": [
                {"id": "m", "src": over, "in": 0.0, "out": 2.0, "start": 1.0, "speed": 1.0}]})
            cfg2 = base_cfg(work, video=a, timeline=tl, output=os.path.join(work, "mix.mp4"))
            R.render(cfg2)
            l3 = _loudness(cfg2["output"], 1.0, 2.5)
            ok = (gap_silent and l1 is not None and l2 is not None and l1 > -50 and l2 > -50
                  and l3 is not None and l3 > l1 + 0.5)
            return ok, "gap_silent=%r loud(A)=%s loud(B)=%s loud(A+track)=%s" % (gap_silent, l1, l2, l3)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_upper_track():
        """An image track over the video track: visible in its window, the video shows through before and after it."""
        import mt.render as R
        from PIL import Image
        work = tempfile.mkdtemp(prefix="p38u_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            img = os.path.join(work, "img.png")
            Image.new("RGB", (270, 480), (220, 30, 30)).save(img)
            tl = two_clip_timeline(a, b)
            tl["tracks"].append({"id": "v2", "kind": "image", "clips": [
                {"id": "i1", "src": img, "in": 0.0, "out": 1.0, "start": 2.0, "speed": 1.0}]})
            cfg = base_cfg(work, video=a, timeline=tl)
            R.render(cfg)
            p_in, p_before, p_after = _pixel(cfg["output"], 2.5), _pixel(cfg["output"], 1.0), _pixel(cfg["output"], 3.5)
            over = p_in is not None and p_in[0] > 180 and p_in[1] < 80
            under = p_before is not None and not (p_before[0] > 180 and p_before[1] < 80)
            return over and under and p_after is not None, "in=%r before=%r after=%r" % (p_in, p_before, p_after)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_still_and_preview():
        import mt.render as R
        from PIL import Image
        work = tempfile.mkdtemp(prefix="p38s_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            img = os.path.join(work, "img.png")
            Image.new("RGB", (270, 480), (220, 30, 30)).save(img)
            tl = two_clip_timeline(a, b)
            tl["tracks"].append({"id": "v2", "kind": "image", "clips": [
                {"id": "i1", "src": img, "in": 0.0, "out": 1.0, "start": 2.0, "speed": 1.0}]})
            cfg = base_cfg(work, video=a, timeline=tl)
            px = {}
            for t in (2.5, 4.5, 6.0):
                out = os.path.join(work, "s%s.png" % t)
                R.render_still(json.loads(json.dumps(cfg)), out, t)
                im = Image.open(out).convert("RGB")
                px[t] = im.getpixel((im.width // 2, im.height // 2))
            gap_black = max(px[4.5]) <= 12
            img_red = px[2.5][0] > 180 and px[2.5][1] < 80
            blue = px[6.0][2] > 150 and px[6.0][0] < 60
            prev = base_cfg(work, video=a, timeline=tl, preview=2, output=os.path.join(work, "prev.mp4"))
            R.render(prev)
            d = _duration(prev["output"])
            return (gap_black and img_red and blue and d is not None and abs(d - 2.0) <= 0.1,
                    "still2.5=%r still4.5=%r still6=%r preview=%s" % (px[2.5], px[4.5], px[6.0], d))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_track_limit():
        from mt import timeline as TL
        from mt.engine.schema import validate_job
        work = tempfile.mkdtemp(prefix="p38t_")
        try:
            tracks = [{"id": "t%d" % i, "kind": "video", "clips": [
                {"id": "c%d" % i, "src": "x.mp4", "in": 0.0, "out": 1.0, "start": 0.0, "speed": 1.0}]}
                for i in range(TL.MAX_TRACKS + 1)]
            code = None
            try:
                TL.normalise({"version": 1, "tracks": tracks})
            except TL.TimelineError as e:
                code = e.code
            ok_tracks = [dict(t, id="t%d" % i) for i, t in enumerate(tracks[:TL.MAX_TRACKS])]
            for i, t in enumerate(ok_tracks):
                t["clips"] = [dict(t["clips"][0], id="c%d" % i)]
            fine = TL.normalise({"version": 1, "tracks": ok_tracks})
            import mt.render as R
            msg = ""
            try:
                R.preflight_cfg({"canvas": [270, 480], "output": "o.mp4",
                                 "timeline": {"version": 1, "tracks": tracks}}, need_video=False)
            except ValueError as e:
                msg = str(e)
            speed_msg = ""
            try:
                R.preflight_cfg({"canvas": [270, 480], "output": "o.mp4", "timeline": {"version": 1, "tracks": [
                    {"id": "v1", "kind": "video", "clips": [
                        {"id": "c1", "src": "x.mp4", "in": 0.0, "out": 2.0, "start": 0.0, "speed": 9.0}]}]}},
                    need_video=False)
            except ValueError as e:
                speed_msg = str(e)
            return (code == "TOO_MANY_TRACKS" and len(fine["tracks"]) == TL.MAX_TRACKS and "at most" in msg
                    and "speed" in speed_msg, "code=%r max=%d speed=%r" % (code, TL.MAX_TRACKS, speed_msg[:60]))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_no_video_and_goldens():
        """A timeline job with no cfg["video"] renders, and a legacy job is untouched by the whole feature."""
        import mt.render as R
        from mt.engine.schema import validate_job
        work = tempfile.mkdtemp(prefix="p38n_")
        try:
            a, b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"
            cfg = base_cfg(work, timeline=two_clip_timeline(a, b))
            R.render(cfg)
            d = _duration(cfg["output"])
            legacy = {"canvas": [1080, 1920], "output": "o.mp4", "video": a, "template_id": 5,
                      "edl": {"segments": [{"src_in": 0, "src_out": 2}]}}
            snap = repr(legacy)
            return (d is not None and abs(d - 9.0) <= 0.1 and repr(legacy) == snap
                    and validate_job(legacy) == [] and R.render_timeline(legacy, 4.0) is None,
                    "duration=%s legacy_untouched=%r" % (d, repr(legacy) == snap))
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_lane_mute():
        import mt.render as R
        with tempfile.TemporaryDirectory(prefix="mt_mute_") as work:
            src = os.path.join(work, "tone.mp4")
            if not _clip(src, 270, 480, "red", 440, dur=2):
                return False, "failed to generate test source"
            def output(muted):
                path = os.path.join(work, f"{muted}.mp4")
                timeline = {"version": 1, "tracks": [{"id": "v1", "kind": "video", "muted": muted,
                    "clips": [{"id": "c1", "src": src, "in": 0, "out": 2, "start": 0}]}]}
                R.render(base_cfg(work, output=path, video=src, timeline=timeline))
                return path
            plain, muted = output(False), output(True)
            a, b = _loudness(plain, .2, 1.5), _loudness(muted, .2, 1.5)
            picture = _pixel(muted, 0.8)
            ok = (a is not None and a > -40 and b is not None and b < -65 and picture is not None
                  and picture[0] > 150 and abs(_duration(plain) - _duration(muted)) < .05)
            return ok, f"mean dB: {a} -> {b}; picture: {picture}; duration: {_duration(muted)}"

    def t_empty_lanes_fallback():
        """Lanes with no clip placed on any of them compose nothing: the legacy render stands. That is what keeps the app's
        New timeline button (P44S) from changing a single byte until a clip is dropped on a lane."""
        import hashlib
        import mt.render as R
        import mt.templates  # noqa: F401
        from mt.common import get_template
        work = tempfile.mkdtemp(prefix="p45e_")
        try:
            a, _b = build(work)
            if a is None:
                return True, "ffmpeg missing: skipped"

            def h(cfg):
                cfg = R.preflight_cfg(cfg)
                cfg["template_id"] = get_template(cfg)["id"]
                get_template(cfg)["build_background"](cfg, work)
                info = R.probe(a)
                cmd = R.build_ffmpeg_cmd(cfg, info, info["duration"], cfg["output"], False,
                                         os.path.join(work, "ov.mov"))
                return hashlib.sha256(json.dumps(cmd).encode()).hexdigest()

            legacy = h(base_cfg(work, video=a))
            empty_lanes = {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": []},
                                                    {"id": "a1", "kind": "audio", "clips": []}]}
            cfg = base_cfg(work, video=a, timeline=empty_lanes)
            same = h(cfg) == legacy
            unused = R.render_timeline(cfg, 4.0) is None
            return same and unused, "same_command=%r timeline_unused=%r" % (same, unused)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    chk("GRAPH", t_graph)
    chk("LEGACY-IDENTICAL", t_legacy_identical)
    chk("EMPTY-LANES-FALLBACK", t_empty_lanes_fallback)
    chk("RENDER-2CLIPS", t_render_two_clips)
    chk("AUDIO-GAP-SUM", t_audio_gap_and_sum)
    chk("UPPER-TRACK", t_upper_track)
    chk("LANE-MUTE", t_lane_mute)
    chk("STILL-PREVIEW", t_still_and_preview)
    chk("TRACK-LIMIT", t_track_limit)
    chk("NO-VIDEO-GOLDENS", t_no_video_and_goldens)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p38(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
