"""mt.engine.composed_selftest - body of the P44C selftest (registered in mt/selftest.py): items in COMPOSED time.

A timeline's transitions overlap clips, so the composed time is shorter than the placed time. Items (texts, elements, video
layers, the template's own timed keys and the caption cues) are written in placed time, so this part remaps them onto the
composed clock - and does nothing at all when the timeline has no transition.
"""
import json
import os
import shutil
import subprocess
import tempfile


def _video(path, color="0xcc0000", dur=4.0, w=270, h=480):
    """A real clip (a solid colour with a tone), so a timeline is not emptied by the missing-source guard."""
    from mt.common import FFMPEG
    r = subprocess.run([FFMPEG, "-y", "-v", "error",
                        "-f", "lavfi", "-i", "color=c=%s:s=%dx%d:r=30:d=%s" % (color, w, h, dur),
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=%s" % dur,
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-shortest", path],
                       stdin=subprocess.DEVNULL, capture_output=True)
    return r.returncode == 0 and os.path.getsize(path) > 0


def run_p44c(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P44C-" + cid, "PASS" if ok else "FAIL", detail)

    def clip(cid, start, a=0.0, b=4.0, tr=None, src="a.mp4"):
        c = {"id": cid, "src": src, "in": a, "out": b, "start": start}
        if tr is not None:
            c["transitions"] = {"out": {"type": "fade", "duration": tr}}
        return c

    def one_track(*clips):
        return {"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": list(clips)}]}

    def cfg_for(texts=None, elements=None, layers=None):
        return {"canvas": [540, 960], "output": "/tmp/o.mp4", "template_id": 4,
                "background": {"type": "color", "value": "#000000"},
                "video_box": {"x": 0, "y": 0, "w": 540, "h": 960, "mode": "fill"},
                "layers": layers or [], "captions": [], "cards": [], "elements": elements or [],
                "video_layers": [], "texts": texts or []}

    def t_map():
        """The map is a step function: nothing shifts before the junction, everything after it is d earlier."""
        from mt import timeline as TL
        tl = TL.normalise(one_track(clip("a", 0.0, tr=1.0), clip("b", 4.0)))
        m = TL.composed_map(tl)
        plain = TL.composed_map(TL.normalise(one_track(clip("a", 0.0), clip("b", 4.0))))
        got = [round(m.src_to_out(t), 6) for t in (0.0, 3.0, 4.0, 6.0, 8.0)]
        # a junction needs touching clips: a gap keeps its length (and the transition is ignored, P39)
        gapped = TL.normalise(one_track(clip("a", 0.0, tr=0.5), clip("b", 5.0)))
        mg = TL.composed_map(gapped)
        # two junctions: the shift accumulates
        two = TL.normalise(one_track(clip("a", 0.0, tr=0.5), clip("b", 4.0, tr=1.5), clip("c", 8.0)))
        m2 = TL.composed_map(two)
        span = m.map_span(3.0, 5.0)
        ok = (got == [0.0, 3.0, 3.0, 5.0, 7.0]
              and plain.identity() and not m.identity()
              and mg.identity()
              and [round(m2.src_to_out(t), 6) for t in (0.0, 4.0, 8.0, 10.0)] == [0.0, 3.5, 6.0, 8.0]
              and span == (3.0, 4.0)
              and m.map_span(2.0, 2.0) is None)
        return ok, "map=%s plain=%s gap_identity=%s two=%s span=%s" % (
            got, plain.identity(), mg.identity(),
            [round(m2.src_to_out(t), 6) for t in (0.0, 4.0, 8.0, 10.0)], span)

    def t_cfg():
        """texts / elements / video_layers are remapped on a COPY; the caller's cfg is untouched."""
        from mt import timeline as TL
        tl = TL.normalise(one_track(clip("a", 0.0, tr=1.0), clip("b", 4.0)))
        cfg = cfg_for(texts=[{"text": "T", "start": 6.0, "end": 7.0, "pos": "top", "size": 40, "color": "#fff"}],
                      elements=[{"path": "e.png", "start": 5.0, "end": 6.0, "pos": "top"}])
        cfg["video_layers"] = [{"path": "v.mp4", "start": 5.0, "end": 6.5}]
        before = json.dumps(cfg, sort_keys=True)
        out = TL.remap_cfg_to_composed(cfg, tl)
        after = json.dumps(cfg, sort_keys=True)
        ok = ((out["texts"][0]["start"], out["texts"][0]["end"]) == (5.0, 6.0)
              and (out["elements"][0]["start"], out["elements"][0]["end"]) == (4.0, 5.0)
              and (out["video_layers"][0]["start"], out["video_layers"][0]["end"]) == (4.0, 5.5)
              and after == before)
        return ok, "text=%s element=%s layer=%s cfg_untouched=%s" % (
            (out["texts"][0]["start"], out["texts"][0]["end"]),
            (out["elements"][0]["start"], out["elements"][0]["end"]),
            (out["video_layers"][0]["start"], out["video_layers"][0]["end"]), after == before)

    def t_identity():
        """A timeline with no transition returns the SAME cfg and builds the same items: nothing changes for old jobs."""
        import mt.render as R
        from mt import timeline as TL
        cfg = R.preflight_cfg(cfg_for(texts=[{"text": "T", "start": 1.0, "end": 2.0, "pos": "top", "size": 40,
                                             "color": "#fff"}]), need_video=False)
        same, tmp = R.composed_cfg(cfg, TL.normalise(one_track(clip("a", 0.0), clip("b", 4.0))))
        a = [(round(i.start, 6), round(i.end, 6)) for i in R.build_items(cfg, 8.0)]
        b = [(round(i.start, 6), round(i.end, 6)) for i in R.build_items(same, 8.0)]
        ok = same is cfg and tmp is None and a == b
        return ok, "same_object=%s tmp=%s items=%s" % (same is cfg, tmp, a)

    def t_items():
        """With a transition the items are built at their COMPOSED times, and the untouched cfg shows the old (placed) ones."""
        import mt.render as R
        from mt import timeline as TL
        tl = TL.normalise(one_track(clip("a", 0.0, tr=1.0), clip("b", 4.0)))
        cfg = R.preflight_cfg(cfg_for(texts=[
            {"text": "T", "start": 6.0, "end": 7.0, "pos": "top", "size": 40, "color": "#fff"},
            {"text": "U", "start": 5.0, "end": 6.0, "pos": "bottom", "size": 40, "color": "#fff"}]),
            need_video=False)
        icfg, tmp = R.composed_cfg(cfg, tl)
        try:
            got = sorted((round(i.start, 6), round(i.end, 6)) for i in R.build_items(icfg, TL.composed_duration(tl)))
            placed = sorted((round(i.start, 6), round(i.end, 6)) for i in R.build_items(cfg, TL.composed_duration(tl)))
        finally:
            if tmp:
                shutil.rmtree(tmp, ignore_errors=True)
        ok = ((5.0, 6.0) in got and (4.0, 5.0) in got and (6.0, 7.0) in placed and (5.0, 6.0) in placed)
        return ok, "composed=%s placed=%s" % (got, placed)

    def t_still():
        """A real still: the text is on screen at composed 5.5 s and gone at 6.5 s (it was placed at 6..7 s)."""
        import mt.render as R
        from PIL import Image
        from mt import timeline as TL
        work = tempfile.mkdtemp(prefix="p44c_")
        try:
            src = os.path.join(work, "a.mp4")
            if not _video(src):
                return False, "could not build the test clip"
            tl = TL.normalise(one_track(clip("a", 0.0, src=src, tr=1.0), clip("b", 4.0, src=src)))
            cfg = cfg_for(texts=[{"text": "ON", "start": 6.0, "end": 7.0, "pos": "top", "size": 90,
                                  "color": "#ffffff", "stroke_w": 0, "anim": "none"}])
            cfg["timeline"] = tl
            def bright(t, name):
                p = os.path.join(work, name)
                R.render_still(json.loads(json.dumps(cfg)), p, t)
                im = Image.open(p).convert("L")
                px = im.load()
                n = 0
                for y in range(0, im.height, 4):
                    for x in range(0, im.width, 4):
                        if px[x, y] > 150:
                            n += 1
                return n
            at5 = bright(5.5, "a.png")
            at6 = bright(6.5, "b.png")
            return at5 > 40 and at6 == 0, "bright at 5.5=%d at 6.5=%d" % (at5, at6)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def t_export():
        """The engine export agrees with the render: composed duration and composed item times."""
        from mt import timeline as TL
        from mt.engine import timeline as ET
        work = tempfile.mkdtemp(prefix="p44ce_")
        try:
            src = os.path.join(work, "a.mp4")
            if not _video(src):
                return False, "could not build the test clip"
            tl = TL.normalise(one_track(clip("a", 0.0, src=src, tr=1.0), clip("b", 4.0, src=src)))
            cfg = cfg_for(texts=[{"text": "T", "start": 6.0, "end": 7.0, "pos": "top", "size": 40, "color": "#fff"}])
            cfg["timeline"] = tl
            cfg["template_id"] = 4
            out = ET.export_timeline(json.loads(json.dumps(cfg)))
        finally:
            shutil.rmtree(work, ignore_errors=True)
        starts = sorted(round(float(i["start"]), 6) for i in out["items"])
        ok = abs(float(out["duration"]) - TL.composed_duration(tl)) < 1e-6 and 5.0 in starts
        return ok, "duration=%s starts=%s" % (out["duration"], starts)

    chk("MAP", t_map)
    chk("CFG", t_cfg)
    chk("IDENTITY", t_identity)
    chk("ITEMS", t_items)
    chk("STILL", t_still)
    chk("EXPORT", t_export)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p44c(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
