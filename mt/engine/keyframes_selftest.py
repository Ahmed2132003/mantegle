"""mt.engine.keyframes_selftest - body of the P42 selftest (registered in mt/selftest.py): the keyframe engine. The evaluator,
the easing curves, the ffmpeg expression generator (checked numerically against the evaluator), the expression-length guard, the
Item integration, the schema/manifest and the parity vectors."""
import json
import math
import os
import re
import tempfile


def _eval_expr(expr, t):
    """Evaluate an ffmpeg expression string in Python (only the functions mt.keyframes emits)."""
    def gt(a, b):
        return 1.0 if a > b else 0.0
    def gte(a, b):
        return 1.0 if a >= b else 0.0
    def lt(a, b):
        return 1.0 if a < b else 0.0
    def lte(a, b):
        return 1.0 if a <= b else 0.0
    def powf(a, b):
        return float(a) ** float(b)
    def iff(c, a, b):
        return a if c else b
    e = re.sub(r"\bpow\(", "powf(", expr)
    e = re.sub(r"\bif\(", "iff(", e)
    return eval(e, {"t": float(t), "gt": gt, "gte": gte, "lt": lt, "lte": lte, "powf": powf, "iff": iff,
                    "__builtins__": {}})


def run_p42(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P42-" + cid, "PASS" if ok else "FAIL", detail)

    def tr(*points, prop="x"):
        return {"prop": prop, "points": [{"t": t, "v": v, "ease": e} for t, v, e in points]}

    def t_easing():
        from mt import keyframes as K
        pts = {name: round(K.ease(0.5, name), 6) for name in K.EASES}
        ends = {name: (round(K.ease(0.0, name), 6), round(K.ease(1.0, name), 6)) for name in K.EASES}
        clamp = (K.ease(-5.0, "cubic") == 0.0 and K.ease(9.0, "cubic") == 1.0)
        # the curves are monotonic except back, which overshoots above 1 near the end
        mono = all(K.ease(a / 20.0, "cubic") <= K.ease((a + 1) / 20.0, "cubic") + 1e-12 for a in range(20))
        back_over = max(K.ease(a / 40.0, "back") for a in range(41)) > 1.0
        ends_ok = all(v == (0.0, 1.0) for v in ends.values())
        ok = (pts["linear"] == 0.5 and pts["ease-in"] == 0.25 and pts["ease-out"] == 0.75
              and clamp and mono and back_over and ends_ok)
        return ok, "mid=%r ends_ok=%r clamp=%r monotonic_cubic=%r back_overshoots=%r" % (pts, ends_ok, clamp, mono,
                                                                                        back_over)

    def t_eval():
        from mt import keyframes as K
        track = K.clean_tracks([tr((0.0, 0.0, "linear"), (2.0, 200.0, "ease-in"), (4.0, 100.0, "linear"))])["x"]
        vals = [K.eval_track(track, t) for t in (-1.0, 0.0, 1.0, 2.0, 3.0, 4.0, 9.0)]
        # the ease of a point governs the segment that STARTS there, so t=1 (linear) is half way and t=3 (ease-in) is a quarter
        ok = ([round(v, 6) for v in vals] == [0.0, 0.0, 100.0, 200.0, 175.0, 100.0, 100.0])
        single = K.clean_tracks([{"prop": "opacity", "points": [{"t": 1.0, "v": 0.4}]}])["opacity"]
        ok = ok and K.eval_track(single, 0.0) == 0.4 and K.eval_track(single, 5.0) == 0.4
        return ok, "vals=%r single=%r" % ([round(v, 3) for v in vals], K.eval_track(single, 5.0))

    def t_expression_match():
        """The generated expression must agree with eval_track at every sample, including exactly on the points."""
        from mt import keyframes as K
        cases = [tr((0.0, 0.0, "linear"), (2.0, 200.0, "ease-in"), (4.0, 100.0, "linear")),
                 tr((0.5, 1.0, "cubic"), (1.5, 2.0, "back"), (2.0, 0.0, "ease-out"), prop="scale"),
                 tr((0.0, 0.0, "ease-out"), (1.0, -90.0, "linear"), prop="rotation")]
        worst, at = 0.0, None
        for raw in cases:
            track = K.clean_tracks([raw])[raw["prop"]]
            expr = K.expression(track)
            for k in range(0, 61):
                t = k * 0.08
                a, b = K.eval_track(track, t), _eval_expr(expr, t)
                if abs(a - b) > worst:
                    worst, at = abs(a - b), t
        # the junction of two segments must be counted once, not twice
        track = K.clean_tracks([cases[0]])["x"]
        junction = _eval_expr(K.expression(track), 2.0)
        return worst < 1e-9 and abs(junction - 200.0) < 1e-9, "worst_diff=%.3g at t=%r junction=%.3f" % (worst, at,
                                                                                                       junction)

    def t_length_guard():
        from mt import keyframes as K
        pts = [(i * 0.1, math.sin(i / 5.0) * 100.0, K.EASES[i % len(K.EASES)]) for i in range(200)]
        track = K.clean_tracks([tr(*pts)])["x"]
        whole = K.expression(track)
        chunks = K.chunk_terms(track, max_len=K.MAX_EXPR)
        small = K.chunk_terms(track, max_len=300)
        # every chunk is a valid expression and the SUM of the chunks equals the track everywhere
        worst = 0.0
        for k in range(0, 80):
            t = k * 0.25
            total = sum(_eval_expr(c, t) for c in small)
            worst = max(worst, abs(total - K.eval_track(track, t)))
        ok = (len(whole) > K.MAX_EXPR and len(chunks) > 1 and all(len(c) <= K.MAX_EXPR for c in chunks)
              and len(small) >= len(chunks) and all(len(c) <= 300 for c in small) and worst < 1e-6)
        return ok, "whole=%d chunks=%d max_chunk=%d small=%d worst=%.3g" % (
            len(whole), len(chunks), max(len(c) for c in chunks), len(small), worst)

    def t_clean():
        from mt import keyframes as K
        codes = {}
        for name, raw in (("prop", [{"prop": "zoom", "points": [{"t": 0, "v": 1}]}]),
                          ("ease", [{"prop": "x", "points": [{"t": 0, "v": 1, "ease": "bouncy"}]}]),
                          ("empty", [{"prop": "x", "points": []}]),
                          ("value", [{"prop": "x", "points": [{"t": 0, "v": "high"}]}])):
            try:
                K.clean_tracks(raw)
                codes[name] = None
            except K.KeyframeError as e:
                codes[name] = e.code
        # a mapping form, an unsorted list, and the last duplicate winning
        m = K.clean_tracks({"x": [{"t": 2.0, "v": 9.0}, {"t": 0.0, "v": 1.0}],
                            "opacity": [{"t": 0.0, "v": 0.5}]})
        sorted_ok = [p["t"] for p in m["x"]["points"]] == [0.0, 2.0]
        dup = K.clean_tracks([{"prop": "x", "points": [{"t": 0, "v": 1}]},
                              {"prop": "x", "points": [{"t": 0, "v": 2}]}])
        ok = (codes == {"prop": "BAD_PROP", "ease": "BAD_EASE", "empty": "EMPTY_TRACK", "value": "BAD_VALUE"}
              and sorted_ok and list(m) == ["x", "opacity"] and dup["x"]["points"][0]["v"] == 2.0)
        return ok, "codes=%r sorted=%r props=%r dup_last_wins=%r" % (codes, sorted_ok, list(m),
                                                                    dup["x"]["points"][0]["v"] == 2.0)

    def t_item_state():
        from mt import keyframes as K
        class FakeItem:
            start = 2.0
            tracks = K.clean_tracks([tr((0.0, 0.0, "linear"), (2.0, 120.0, "linear")),
                                     tr((0.0, 1.0, "linear"), (2.0, 2.0, "linear"), prop="scale"),
                                     tr((0.0, 1.0, "linear"), (2.0, 0.0, "linear"), prop="opacity")])
        base = (1.0, 0.0, 0.0, 1.0, 0.0, None)
        s0 = K.state_with_tracks(FakeItem(), 2.0, base)      # local 0
        s1 = K.state_with_tracks(FakeItem(), 3.0, base)      # local 1
        s2 = K.state_with_tracks(FakeItem(), 4.0, base)      # local 2
        none = K.state_with_tracks(FakeItem(), 3.0, base, tracks={})
        ok = (abs(s0[1]) < 1e-9 and abs(s1[1] - 60.0) < 1e-6 and abs(s2[1] - 120.0) < 1e-6
              and abs(s1[3] - 1.5) < 1e-6 and abs(s1[0] - 0.5) < 1e-6 and none == base)
        return ok, "local0=%r local1=%r local2=%r" % (s0[1], s1[1], s2[1])

    def t_render_still():
        """A text with an x track really moves between two stills."""
        import mt.render as R
        from PIL import Image
        work = tempfile.mkdtemp(prefix="p42r_")
        try:
            cfg = {"canvas": [540, 960], "output": os.path.join(work, "o.mp4"), "template_id": 4,
                   "background": {"type": "color", "value": "#000000"},
                   "video_box": {"x": 0, "y": 0, "w": 540, "h": 960, "mode": "fill"},
                   "layers": [], "captions": [], "cards": [], "elements": [], "video_layers": [],
                   "texts": [{"text": "MOVE", "start": 0.0, "end": 4.0, "pos": "top", "size": 80,
                              "color": "#ffffff", "stroke_w": 0, "anim": "none",
                              "keyframes": [{"prop": "x", "points": [{"t": 0.0, "v": -150.0, "ease": "linear"},
                                                                     {"t": 3.0, "v": 150.0, "ease": "linear"}]}]}]}
            out1 = os.path.join(work, "a.png")
            out2 = os.path.join(work, "b.png")
            R.render_still(json.loads(json.dumps(cfg)), out1, 0.2)
            R.render_still(json.loads(json.dumps(cfg)), out2, 2.8)

            def centroid(path):
                im = Image.open(path).convert("L")
                w, h = im.size
                tot = sx = 0
                px = im.load()
                for y in range(0, h, 4):
                    for x in range(0, w, 4):
                        v = px[x, y]
                        if v > 128:
                            tot += 1
                            sx += x
                return (sx / tot) if tot else None
            c1, c2 = centroid(out1), centroid(out2)
            moved = c1 is not None and c2 is not None and c2 - c1 > 40
            return moved, "centroid early=%.0f late=%.0f" % (c1 or -1, c2 or -1)
        finally:
            import shutil
            shutil.rmtree(work, ignore_errors=True)

    def t_manifest_and_schema():
        from mt import keyframes as K
        from mt.engine.schema import validate_job
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        man = json.loads(open(os.path.join(root, "manifests", "keyframes.json"), encoding="utf-8").read())
        same = man["parity"] == json.loads(K.parity_json())
        samples_ok = all(abs(s["v"] - round(K.eval_track({"points": t["points"]}, s["t"]), 6)) < 1e-9
                         for t in man["parity"]["tracks"] for s in t["samples"])
        base = {"canvas": [540, 960], "output": "o.mp4", "video": "a.mp4"}
        good = dict(base, texts=[{"text": "hi", "keyframes": [{"prop": "x", "points": [{"t": 0, "v": 0}]}]}])
        bad = dict(base, texts=[{"text": "hi", "keyframes": [{"prop": "x", "points": [{"t": 0, "v": 0, "ease": "bouncy"}]}]}])
        codes = lambda c: sorted({i.code for i in validate_job(c)})
        ok = (same and samples_ok and man["eases"] == list(K.EASES) and man["props"] == list(K.PROPS)
              and codes(good) == [] and "INVALID_VALUE" in codes(bad))
        return ok, "manifest_matches_code=%r samples=%r good=%r bad=%r" % (same, samples_ok, codes(good), codes(bad))

    chk("EASING", t_easing)
    chk("EVAL", t_eval)
    chk("EXPRESSION-MATCH", t_expression_match)
    chk("LENGTH-GUARD", t_length_guard)
    chk("CLEAN", t_clean)
    chk("ITEM-STATE", t_item_state)
    chk("RENDER-STILL", t_render_still)
    chk("MANIFEST-SCHEMA", t_manifest_and_schema)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p42(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
