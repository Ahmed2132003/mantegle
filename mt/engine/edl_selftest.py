"""mt.engine.edl_selftest - body of the P27 selftest (registered in mt/selftest.py): the pure EDL model, cue / trigger / item
remap, the timed-key registry and the cfg["edl"] schema. No ffmpeg, no rendering."""


def _close(a, b, tol=1e-9):
    return a is not None and b is not None and abs(a - b) <= tol


def _seg(a, b, sp=1.0):
    return {"src_in": a, "src_out": b, "speed": sp}


def run_p27(rec):
    from mt import edl as E

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:                      # a failing check must not stop the others
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P27-" + cid, "PASS" if ok else "FAIL", detail)

    A = E.Edl([_seg(0, 2), _seg(4, 6)])             # two cuts' worth: keep [0,2) and [4,6), output 4 s
    B = E.Edl([_seg(0, 2, 1.0), _seg(2, 4, 2.0)])   # touching, different speeds: continuous
    C = E.Edl([_seg(0, 2, 1.0), _seg(4, 6, 2.0)])   # out_duration 3
    R = E.Edl([_seg(0.5, 2.5), _seg(4, 6, 2.0), _seg(6, 9, 0.5), _seg(12, 13)])

    def t_norm():
        n = E.Edl([{"src_in": 4, "src_out": 6}, (0, 2)])
        return n.segments == (E.Segment(0.0, 2.0, 1.0), E.Segment(4.0, 6.0, 1.0)), repr(n.segments)
    chk("EDL-NORM", t_norm)

    def t_invalid():
        raws = [[_seg(2, 1)], [_seg(1, 1)], [_seg(-1, 1)], [_seg(0, 3), _seg(2, 5)], [_seg(0, 1, 0)], [_seg(0, 1, float("nan"))],
                [_seg(0, 1, 101)], [{"src_in": True, "src_out": 2}], [{"src_in": "0", "src_out": 2}], [{"src_in": 0}],
                "abc", [5]]
        accepted = []
        for r in raws:
            try:
                E.Edl(r)
                accepted.append(r)
            except E.EdlError:
                pass
        return not accepted, "accepted=%r" % (accepted,)
    chk("EDL-INVALID", t_invalid)

    def t_merge():
        m = E.Edl([_seg(2, 4), _seg(0, 2)])
        d = E.Edl([_seg(0, 2, 1.0), _seg(2, 4, 2.0)])
        tiny = E.Edl([_seg(0, 0.01), _seg(1, 2)])
        return (m.segments == (E.Segment(0.0, 4.0, 1.0),) and _close(m.out_duration, 4.0) and len(d.segments) == 2
                and len(tiny.segments) == 1 and not E.Edl([]) and E.Edl([]).out_duration == 0.0), repr(m.segments)
    chk("EDL-MERGE", t_merge)

    def t_roundtrip():
        n, bad = 0, []
        for k in range(0, 57):
            t = k * 0.25
            o = R.src_to_out(t)
            if o is None:
                continue
            n += 1
            if not _close(R.out_to_src(o), t):
                bad.append(t)
        return n > 20 and not bad, "retained=%d bad=%r" % (n, bad)
    chk("EDL-ROUNDTRIP-SRC", t_roundtrip)

    def t_roundtrip_out():
        bad = []
        for k in range(0, 40):
            o = k * 0.25
            s = R.out_to_src(o)
            if s is None or not _close(R.src_to_out(s), o):
                bad.append(o)
        ends = _close(R.out_to_src(R.out_duration, "end"), 13.0) and _close(R.src_to_out(13.0, "end"), R.out_duration)
        return not bad and ends and R.out_to_src(R.out_duration) is None, "bad=%r out=%g" % (bad, R.out_duration)
    chk("EDL-ROUNDTRIP-OUT", t_roundtrip_out)

    def t_cut():
        ok = (_close(A.src_to_out(1), 1) and A.src_to_out(2) is None and A.src_to_out(3) is None
              and _close(A.src_to_out(2, "end"), 2) and _close(A.src_to_out(4), 2) and A.src_to_out(6) is None
              and _close(A.src_to_out(6, "end"), 4) and A.src_to_out(-1) is None and A.src_to_out(7) is None
              and _close(A.out_to_src(2), 4) and _close(A.out_to_src(3), 5) and A.out_to_src(4) is None
              and _close(A.out_to_src(4, "end"), 6) and A.out_to_src(-0.1) is None and E.Edl([]).src_to_out(0) is None)
        return ok, "dur=%g" % A.out_duration
    chk("EDL-CUT", t_cut)

    def t_speed():
        return (_close(C.out_duration, 3.0) and _close(C.src_to_out(5), 2.5) and _close(C.out_to_src(2.5), 5.0)
                and _close(E.Edl([_seg(0, 10, 0.5)]).out_duration, 20.0)), "dur=%g" % C.out_duration
    chk("EDL-SPEED", t_speed)

    def t_continuous():
        return (_close(B.out_duration, 3.0) and B.src_to_out(2) == 2.0 and B.src_to_out(2, "end") == 2.0
                and _close(B.src_to_out(3), 2.5) and _close(B.out_to_src(2.5), 3.0)), "segments=%d" % len(B.segments)
    chk("EDL-CONTINUOUS", t_continuous)

    def t_cue_cut():
        return E.remap_cues(A, [(2.5, 3.5, "x")]) == [], "removed cue dropped"
    chk("CUE-INSIDE-CUT", t_cue_cut)

    def t_cue_across():
        from mt.captions import remap_srt_cues
        r1 = remap_srt_cues([(1, 5, "x", ["tok"])], A)
        E3 = E.Edl([_seg(0, 1), _seg(2, 3), _seg(4, 5)])
        r2 = E.remap_cues(E3, [(0.5, 4.5, "m")])
        r3 = E.remap_cues(A, [[1, 5, "l"]])
        r4 = E.remap_cues(A, [{"start": 1, "end": 5, "text": "d", "k": 1}])
        ok = (r1 == [(1.0, 3.0, "x", ["tok"])] and len(r2) == 1 and _close(r2[0][0], 0.5) and _close(r2[0][1], 2.5)
              and r3 == [[1.0, 3.0, "l"]] and r4 == [{"start": 1.0, "end": 3.0, "text": "d", "k": 1}])
        return ok, "%r %r" % (r1, r2)
    chk("CUE-ACROSS-CUT", t_cue_across)

    def t_cue_speed():
        a = E.remap_cues(E.Edl([_seg(0, 4, 2.0)]), [(1, 3, "a")])
        b = E.remap_cues(B, [(1, 3, "a")])
        return a == [(0.5, 1.5, "a")] and len(b) == 1 and _close(b[0][0], 1.0) and _close(b[0][1], 2.5), "%r %r" % (a, b)
    chk("CUE-SPEED", t_cue_speed)

    def t_trigger():
        d = E.remap_triggers(A, {"a": 1, "b": 3, "c": None})
        l = E.remap_triggers(A, [1, 3, 4])
        return d == {"a": 1.0} and l == [1.0, 2.0], "%r %r" % (d, l)
    chk("TRIGGER", t_trigger)

    def t_item():
        sp = E.TimedSpec(spans=(("start", "end"),))
        src = {"start": 1, "end": 5, "text": "x", "nest": {"a": [1]}}
        keep = copy_of(src)
        r = E.remap_item(A, src, sp)
        gone = E.remap_item(A, {"start": 2.5, "end": 3.5}, sp)
        h = E.remap_item(A, {"start": 4.5, "hold": 1, "trigger": "p"}, E.TimedSpec(holds=(("start", "hold"),)))
        pt = E.TimedSpec(points=("at",))
        junk = {"start": "0:45", "end": 5}
        ok = (r == {"start": 1.0, "end": 3.0, "text": "x", "nest": {"a": [1]}} and src == keep and gone is None
              and h is not None and _close(h["start"], 2.5) and _close(h["hold"], 1.0) and h["trigger"] == "p"
              and E.remap_item(A, {"at": 3}, pt) is None and _close(E.remap_item(A, {"at": 1}, pt)["at"], 1.0)
              and E.remap_item(A, junk, sp) == junk and E.remap_items(A, [src, {"start": 2.5, "end": 3.5}], sp) == [r])
        return ok, "%r" % (r,)
    chk("ITEM", t_item)

    def t_registry():
        cfg = {"template_id": 2, "texts": [{"start": 1, "end": 5, "text": "t"}], "elements": [{"start": 2.5, "end": 3.5}],
               "t2": {"cards": [{"start": 1, "end": 5}]}}
        keep = copy_of(cfg)
        prev = E.REGISTRY.get((2, "t2.cards"))      # the real T2 registration: put it back afterwards
        E.register_timed_keys("t2.cards", spans=(("start", "end"),), template_id=2)
        try:
            r2 = E.remap_cfg_timing(A, cfg)
            r3 = E.remap_cfg_timing(A, dict(cfg, template_id=3))
            r99 = E.remap_cfg_timing(A, dict(cfg, template_id=99))
        finally:
            if prev is None:
                E.REGISTRY.pop((2, "t2.cards"), None)
            else:
                E.REGISTRY[(2, "t2.cards")] = prev
        ok = (cfg == keep and r2["texts"][0]["end"] == 3.0 and r2["elements"] == [] and r2["t2"]["cards"][0]["end"] == 3.0
              and r3["t2"]["cards"][0]["end"] == 5 and r3["texts"][0]["end"] == 3.0 and r99["t2"]["cards"][0]["end"] == 5)
        return ok, "texts=%r" % (r2["texts"],)
    chk("REGISTRY", t_registry)

    def t_unknown_template():
        names = [p for p, _s in E.timed_specs(99)]
        return names == [p for p, _s in E.timed_specs(None)] == ["elements", "texts", "video_layers"], "%r" % (names,)
    chk("REGISTRY-UNKNOWN", t_unknown_template)

    def t_schema():
        try:
            import jsonschema  # noqa: F401
        except ImportError:
            return True, "jsonschema missing: skipped"
        from mt.engine.schema import validate_job
        base = {"canvas": [1080, 1920], "output": "o.mp4"}
        off = validate_job(base)
        good = validate_job(dict(base, edl={"segments": [_seg(0, 2), _seg(4, 6, 2.0)]}))
        null = validate_job(dict(base, edl=None))
        bad = []
        for e in ({"segments": [_seg(2, 1)]}, {"segments": [{"src_in": "a", "src_out": 1}]},
                  {"segments": [_seg(0, 3), _seg(2, 5)]}, {}, {"segments": [_seg(0, 1, 0)]}, "text", {"segments": "x"}):
            iss = validate_job(dict(base, edl=e))
            paths = [i.path for i in iss if i.path.startswith("edl")]
            if not paths or len(set(paths)) != len(paths):
                bad.append(e)
        return good == off and null == off and not bad, "off=%r bad=%r" % (off, bad)
    chk("SCHEMA", t_schema)

    def t_from_cfg():
        return (E.edl_from_cfg({}) is None and E.edl_from_cfg({"edl": None}) is None
                and E.edl_from_cfg({"edl": {"segments": [_seg(0, 2)]}}).out_duration == 2.0), "feature off = None"
    chk("FROM-CFG", t_from_cfg)

    def t_reg_templates():
        want = {1: ["cards"], 2: ["t2.cards", "t2.chapters"], 3: ["t3.cards", "t3.chapters", "t3.split.segments"]}
        bad = []
        for tid, paths in want.items():
            have = [p for p, _s in E.timed_specs(tid)]
            bad += [(tid, p) for p in ["texts", "elements"] + paths if p not in have]
        bad += [(1, p) for p, _s in E.timed_specs(1) if p.startswith(("t2.", "t3."))]
        bad += [(2, p) for p, _s in E.timed_specs(2) if p.startswith("t3.") or p == "cards"]
        bad += [(3, p) for p, _s in E.timed_specs(3) if p.startswith("t2.") or p == "cards"]
        s1 = dict(E.timed_specs(1))["cards"]
        s3 = dict(E.timed_specs(3))["t3.split.segments"]
        ok = (not bad and s1.holds == (("start", "hold"),) and "start" in s1.points
              and s3.spans == (("start", "end"),) and s3.holds == (("start", "hold"),))
        return ok, "bad=%r" % (bad,)
    chk("REG-TEMPLATES", t_reg_templates)

    def t_star_only():
        res = [[p for p, _s in E.timed_specs(t)] for t in (99, None, True, "2", 2.0)]
        return all(r == ["elements", "texts", "video_layers"] for r in res), "%r" % (res,)
    chk("REG-STAR-ONLY", t_star_only)

    def t_cfg_t1():
        cfg = {"template_id": 1, "cards": [{"start": 1, "hold": 4, "slot": 1}, {"start": 2.5, "hold": 1},
                                           {"start": 4.5, "hold": 1, "label": "x"}]}
        keep = copy_of(cfg)
        c = E.remap_cfg_timing(A, cfg)["cards"]
        ok = (cfg == keep and len(c) == 2 and _close(c[0]["start"], 1.0) and _close(c[0]["hold"], 2.0) and c[0]["slot"] == 1
              and _close(c[1]["start"], 2.5) and _close(c[1]["hold"], 1.0) and c[1]["label"] == "x")
        return ok, "%r" % (c,)
    chk("CFG-T1-CARDS", t_cfg_t1)

    def t_cfg_t2():
        cfg = {"template_id": 2, "t2": {
            "chapters": [{"start": 1, "end": 5, "label": "a"}, {"start": 2.5, "end": 3.5, "label": "b"},
                         {"start": 4.5, "label": "c"}, {"start": None, "trigger": "hello", "label": "d"}],
            "cards": [{"start": 1, "hold": 4}, {"start": 2.5, "hold": 1}]}}
        keep = copy_of(cfg)
        r = E.remap_cfg_timing(A, cfg)["t2"]
        ch, cd = r["chapters"], r["cards"]
        ok = (cfg == keep and [x["label"] for x in ch] == ["a", "c", "d"] and _close(ch[0]["start"], 1.0)
              and _close(ch[0]["end"], 3.0) and _close(ch[1]["start"], 2.5) and "end" not in ch[1]
              and ch[2] == {"start": None, "trigger": "hello", "label": "d"}
              and len(cd) == 1 and _close(cd[0]["start"], 1.0) and _close(cd[0]["hold"], 2.0))
        return ok, "%r %r" % (ch, cd)
    chk("CFG-T2", t_cfg_t2)

    def t_cfg_t3():
        cfg = {"template_id": 3, "t3": {
            "chapters": [{"start": 1, "end": 5, "label": "a"}, {"start": 2.5, "end": 3.5, "label": "b"}],
            "cards": [{"start": 1, "hold": 4}, {"start": 2.5, "hold": 1}],
            "split": {"segments": [{"start": 1, "end": 5, "media": ""}, {"start": 4.5, "hold": 1, "media": "m"},
                                   {"start": 2.5, "hold": 1}]}}}
        keep = copy_of(cfg)
        r = E.remap_cfg_timing(A, cfg)["t3"]
        ch, cd, sg = r["chapters"], r["cards"], r["split"]["segments"]
        ok = (cfg == keep and len(ch) == 1 and _close(ch[0]["start"], 1.0) and _close(ch[0]["end"], 3.0)
              and len(cd) == 1 and _close(cd[0]["start"], 1.0) and _close(cd[0]["hold"], 2.0)
              and len(sg) == 2 and _close(sg[0]["start"], 1.0) and _close(sg[0]["end"], 3.0)
              and _close(sg[1]["start"], 2.5) and _close(sg[1]["hold"], 1.0) and sg[1]["media"] == "m")   # start of a hold is mapped once
        return ok, "%r %r %r" % (ch, cd, sg)
    chk("CFG-T3", t_cfg_t3)

    def t_cfg_t2_about():
        cfg = {"template_id": 2, "t2": {"about": [
            {"start": 1, "end": 5, "title": "a"}, {"start": 2.5, "end": 3.5, "title": "b"},
            {"start": None, "trigger": "hi", "title": "c"}, {"start": "0:04", "end": "0:06", "title": "d"},
            {"start": 4.5, "title": "e"}]}}
        keep = copy_of(cfg)
        ab = E.remap_cfg_timing(A, cfg)["t2"]["about"]
        spec = dict(E.timed_specs(2)).get("t2.about")
        ok = (cfg == keep and spec is not None and ("t2.about.states", 2) not in E.REGISTRY
              and [x["title"] for x in ab] == ["a", "c", "d", "e"]
              and _close(ab[0]["start"], 1.0) and _close(ab[0]["end"], 3.0)
              and ab[1] == {"start": None, "trigger": "hi", "title": "c"}
              and _close(ab[2]["start"], 2.0) and _close(ab[2]["end"], 4.0)
              and _close(ab[3]["start"], 2.5) and "end" not in ab[3])
        return ok, "%r" % (ab,)
    chk("CFG-T2-ABOUT", t_cfg_t2_about)

    def t_reg_t4():
        t4 = dict(E.timed_specs(5))
        paths = ("t4.nameplate", "t4.corner_list", "t4.scenes", "t4.scenes.scenes")
        others = [p for t in (1, 2, 3, 4, 99, None) for p, _s in E.timed_specs(t) if p.startswith("t4.")]
        sp = t4["t4.nameplate"]
        ok = (all(p in t4 for p in paths) and "texts" in t4 and "elements" in t4 and not others
              and sp.spans == (("start", "end"),) and sp.holds == (("start", "hold"),) and sp.points == ("start",))
        return ok, "t4=%r others=%r" % (sorted(t4), others)
    chk("REG-T4", t_reg_t4)

    def t_cfg_t4():
        cfg = {"template_id": 5, "t4": {
            "nameplate": {"on": True, "start": 1, "hold": 4, "name": "n"},
            "corner_list": {"on": True, "start": 2.5, "hold": 1},
            "scenes": [{"start": 1, "end": 5, "widgets": []}, {"start": 2.5, "hold": 1}, {"start": 4.5, "hold": 1, "preset": "p"},
                       {"start": None, "trigger": "hi"}]}}
        keep = copy_of(cfg)
        r = E.remap_cfg_timing(A, cfg)["t4"]
        npl, sc = r["nameplate"], r["scenes"]
        ok = (cfg == keep and npl == {"on": True, "start": 1.0, "hold": 2.0, "name": "n"} and "corner_list" not in r
              and len(sc) == 3 and _close(sc[0]["start"], 1.0) and _close(sc[0]["end"], 3.0) and sc[0]["widgets"] == []
              and _close(sc[1]["start"], 2.5) and _close(sc[1]["hold"], 1.0) and sc[1]["preset"] == "p"
              and sc[2] == {"start": None, "trigger": "hi"})
        return ok, "%r %r" % (npl, sc)
    chk("CFG-T4", t_cfg_t4)

    def t_cfg_t4_forms():
        one = {"template_id": 5, "t4": {"scenes": {"start": 1, "end": 5, "widgets": []}}}
        grp = {"template_id": 5, "t4": {"scenes": {"on": True, "scenes": [{"start": 1, "end": 5}, {"start": 2.5, "end": 3.5}]}}}
        gone = {"template_id": 5, "t4": {"scenes": {"start": 2.5, "end": 3.5, "widgets": []},
                                         "nameplate": {"start": "0:01", "hold": "0:04"}}}
        other = {"template_id": 3, "t4": {"nameplate": {"start": 1, "hold": 4}}}
        keep = copy_of([one, grp, gone, other])
        a = E.remap_cfg_timing(A, one)["t4"]["scenes"]
        b = E.remap_cfg_timing(A, grp)["t4"]["scenes"]
        c = E.remap_cfg_timing(A, gone)["t4"]
        d = E.remap_cfg_timing(A, other)
        ok = ([one, grp, gone, other] == keep and _close(a["start"], 1.0) and _close(a["end"], 3.0) and a["widgets"] == []
              and b["on"] is True and len(b["scenes"]) == 1 and _close(b["scenes"][0]["end"], 3.0)
              and "scenes" not in c and _close(c["nameplate"]["start"], 1.0) and _close(c["nameplate"]["hold"], 2.0)
              and d == other)
        return ok, "%r %r %r" % (a, b, c)
    chk("CFG-T4-FORMS", t_cfg_t4_forms)

    def t_string_keys():
        big = E.Edl([_seg(60, 70)])
        sp = E.TimedSpec(spans=(("start", "end"),), holds=(("s2", "h2"),), points=("at",))
        a = E.remap_item(A, {"start": "0:01", "end": "0:05"}, sp)
        b = E.remap_item(A, {"start": "3s", "end": "5s"}, sp)
        c = E.remap_item(big, {"at": "1:02.5"}, sp)
        d = E.remap_item(E.Edl([_seg(0, 10)]), {"s2": "1", "h2": "2"}, sp)
        e = E.remap_item(big, {"start": "1:00", "end": "1:05"}, sp)
        ok = (_close(a["start"], 1.0) and _close(a["end"], 3.0) and _close(b["start"], 2.0) and _close(b["end"], 3.0)
              and _close(c["at"], 2.5) and _close(d["s2"], 1.0) and _close(d["h2"], 2.0)
              and _close(e["start"], 0.0) and _close(e["end"], 5.0))
        return ok, "%r %r %r %r %r" % (a, b, c, d, e)
    chk("STRING-KEYS", t_string_keys)

    def t_string_junk():
        sp = E.TimedSpec(spans=(("start", "end"),), holds=(("s2", "h2"),), points=("at",))
        junk = [{"start": "abc", "end": 5}, {"start": 1, "end": "nan"}, {"start": "", "end": "0:05"}, {"s2": "nan", "h2": 2},
                {"s2": 1, "h2": "inf"}, {"at": "abc"}, {"at": "nan"}, {"at": ""}, {"at": "1:xx"}, {"at": True}]
        bad = [j for j in junk if E.remap_item(A, j, sp) != j]
        return not bad, "changed=%r" % (bad,)
    chk("STRING-JUNK", t_string_junk)

    def t_string_cfg():
        cfg = {"template_id": 1, "cards": [{"start": "0:01", "hold": "0:04"}, {"start": "abc", "hold": 4}],
               "texts": [{"start": "0:01", "end": "0:05", "text": "t"}]}
        keep = copy_of(cfg)
        r = E.remap_cfg_timing(A, cfg)
        ok = (cfg == keep and len(r["cards"]) == 2 and _close(r["cards"][0]["start"], 1.0)
              and _close(r["cards"][0]["hold"], 2.0) and r["cards"][1] == {"start": "abc", "hold": 4}
              and _close(r["texts"][0]["start"], 1.0) and _close(r["texts"][0]["end"], 3.0))
        return ok, "%r" % (r,)
    chk("STRING-CFG", t_string_cfg)
    run_p28a(rec)                                   # P28A checks ride on the P27 registration (no new selftest entry)
    run_p28b(rec)                                   # P28B: the EDL applied to the overlay / caption / still timing


def copy_of(v):
    import copy
    return copy.deepcopy(v)


def run_p28a(rec):
    """P28A: the EDL in the ffmpeg render command (mt.render.render_edl / edl_filter / build_ffmpeg_cmd) and the T4 tiles / cards /
    split / broll timed keys. The A/V check renders a 6 s synthetic clip with ffmpeg (skipped when ffmpeg is missing)."""
    import re
    from fractions import Fraction
    from mt import edl as E
    from mt import render as R

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P28A-" + cid, "PASS" if ok else "FAIL", detail)

    F30 = Fraction(30)
    A = E.Edl([_seg(0, 2), _seg(4, 6)])

    def info(audio=True, dur=10.0):
        return {"w": 320, "h": 180, "fps": F30, "duration": dur, "audio": audio}

    def frag(edl, audio=True, dur=10.0):
        return R.edl_filter(edl, F30, "30", audio, dur)

    def a_len(f):
        """Audio output length implied by the fragment: atrim pieces / atempo, minus one crossfade per acrossfade join."""
        tot = 0.0
        for a, b, tempo in re.findall(r"atrim=start=([0-9.]+):end=([0-9.]+),asetpts=PTS-STARTPTS((?:,atempo=[0-9.]+)*)", f):
            sp = 1.0
            for x in re.findall(r"atempo=([0-9.]+)", tempo):
                sp *= float(x)
            tot += (float(b) - float(a)) / sp
        return tot - f.count("acrossfade=") * R.EDL_XFADE

    def t_snap():
        s = E.snap_to_frames(E.Edl([_seg(0.01, 1.02), _seg(2.0, 2.02), _seg(3.0, 9.0)]), F30, 5.0)
        fr = [(round(g.src_in * 30), round(g.src_out * 30)) for g in s.segments]
        ok = (fr == [(0, 31), (90, 150)] and _close(s.out_duration, 31 / 30 + 2.0)
              and not E.snap_to_frames(E.Edl([_seg(6, 8)]), F30, 5.0) and _close(E.snap_to_frames(A, 30).out_duration, 4.0))
        return ok, "frames=%r" % (fr,)
    chk("SNAP", t_snap)

    def t_one():
        s = E.snap_to_frames(E.Edl([_seg(1, 3)]), F30, 10.0)
        f, al = frag(s)
        ok = (al == "eda" and "concat" not in f and "acrossfade" not in f and "split" not in f
              and "trim=start_frame=30:end_frame=90" in f and "atrim=start=1.000000:end=3.000000" in f
              and f.endswith("[edap]apad[eda]") and "[edv]" in f and _close(a_len(f), s.out_duration, 1e-6))
        return ok, f
    chk("ONE-SEGMENT", t_one)

    def t_multi():
        s = E.snap_to_frames(E.Edl([_seg(6, 7), _seg(1, 2), _seg(3, 4, 2.0)]), F30, 10.0)
        f, _a = frag(s)
        starts = [int(x) for x in re.findall(r"trim=start_frame=(\d+)", f)]
        ok = (starts == [30, 90, 180] and "concat=n=3:v=1:a=0[edv]" in f and f.count("acrossfade=") == 2
              and "setpts=(PTS-STARTPTS)/2"
 in f and "atempo=2.000000" in f and _close(s.out_duration, 2.5)
              and _close(a_len(f), s.out_duration, 1e-6))
        return ok, "starts=%r out=%g audio=%g" % (starts, s.out_duration, a_len(f))
    chk("MULTI-ORDER-SYNC", t_multi)

    def t_boundary():
        s = E.snap_to_frames(E.Edl([_seg(0, 2, 1.0), _seg(2, 4, 2.0), _seg(5, 6)]), F30, 6.0)
        f, _a = frag(s, dur=6.0)
        ok = (len(s.segments) == 3 and f.count("acrossfade=") == 1 and f.count("concat=n=2:v=0:a=1") == 1
              and "atrim=start=0.000000:" in f and "end=6.000000" in f and _close(s.out_duration, 4.0)
              and _close(a_len(f), s.out_duration, 1e-6))
        return ok, f
    chk("BOUNDARY", t_boundary)

    def t_empty():
        try:
            R.edl_filter(E.Edl([]), F30, "30", True, 10.0)
            raised = False
        except ValueError:
            raised = True
        gone = R.render_edl({"edl": {"segments": [_seg(20, 30)]}}, info(dur=10.0))
        off = R.render_edl({"edl": {"on": False, "segments": [_seg(0, 1)]}}, info())
        ok = raised and gone is not None and not gone and off is None and R.render_edl({}, info()) is None
        return ok, "raised=%r gone=%r" % (raised, gone)
    chk("EMPTY", t_empty)

    def t_cmd():
        base = {"canvas": [320, 180], "video_box": {"x": 0, "y": 0, "w": 320, "h": 180, "mode": "fit"},
                "background": {"type": "color", "value": "#000000"}, "video": "in.mp4", "output": "o.mp4", "template_id": 1}

        def cmd(extra, inf=None):
            return R.build_ffmpeg_cmd(dict(base, **extra), inf or info(), 2.0, "o.mp4", False, "ov.mov")
        off = cmd({})
        same = cmd({"edl": None}) == off == cmd({"edl": {"on": False, "segments": [_seg(0, 1)]}})
        on_edl = {"edl": {"segments": [_seg(0, 1), _seg(2, 3)]}}
        on = cmd(on_edl)
        ed = R.edl_filter(R.render_edl(on_edl, info()), F30, "30", True, 10.0)[0]
        fc_off, fc_on = off[off.index("-filter_complex") + 1], on[on.index("-filter_complex") + 1]
        mute = cmd({"edl": {"segments": [_seg(0, 1)]}}, info(audio=False))
        fc_mute = mute[mute.index("-filter_complex") + 1]
        ok = (same and not any("trim" in x or "[edv]" in x for x in off) and "1:a:0" in off
              and fc_on == fc_off.replace(";[1:v]fps=", ";" + ed + ";[edv]fps=", 1)
              and "1:a:0" not in on and on[on.index("[eda]") - 1] == "-map"
              and "[edv]fps=" in fc_mute and "atrim" not in fc_mute and "[eda]" not in mute)
        return ok, "same=%r" % (same,)
    chk("CMD-OFF-ON", t_cmd)

    def t_av():
        import json
        import os
        import shutil
        import subprocess
        import tempfile
        from mt.common import FFPROBE, probe
        ff = R.FFMPEG
        work = tempfile.mkdtemp(prefix="p28a_")
        run = dict(capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        try:
            src, out = os.path.join(work, "src.mp4"), os.path.join(work, "out.mp4")
            try:
                r = subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                                    "-i", "testsrc=size=160x90:rate=30:duration=6", "-f", "lavfi",
                                    "-i", "sine=frequency=440:sample_rate=48000:duration=6", "-c:v", "libx264", "-preset", "ultrafast",
                                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", src], **run)
            except (OSError, TypeError):
                return True, "ffmpeg missing: skipped"
            if r.returncode != 0:
                return False, "test clip failed: " + r.stderr[-200:]
            inf = probe(src)
            fps = inf["fps"]
            fps_s = "%d/%d" % (fps.numerator, fps.denominator) if fps.denominator != 1 else str(fps.numerator)
            edl = R.render_edl({"edl": {"segments": [_seg(0.5, 1.5), _seg(2.5, 3.0, 2.0), _seg(4.0, 5.5)]}}, inf)
            fc, al = R.edl_filter(edl, fps, fps_s, inf["audio"], inf["duration"])
            d = edl.out_duration
            r = subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                                "-i", "color=c=black:s=160x90:r=30:d=%.3f" % (d + 1.0), "-i", src,
                                "-filter_complex", fc + ";[edv]fps=%s[pv]" % fps_s, "-map", "[pv]", "-map", "[%s]" % al,
                                "-t", "%.3f" % d, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                                "-c:a", "aac", out], **run)
            if r.returncode != 0:
                return False, "edl render failed: " + r.stderr[-300:]
            j = json.loads(subprocess.run([FFPROBE, "-v", "error", "-print_format", "json", "-show_streams", out], **run).stdout)
            dv = next(float(s["duration"]) for s in j["streams"] if s.get("codec_type") == "video")
            da = next(float(s["duration"]) for s in j["streams"] if s.get("codec_type") == "audio")
            one = 1.0 / float(fps)
            return abs(dv - d) <= one and abs(da - dv) <= one, "edl=%.3f video=%.3f audio=%.3f" % (d, dv, da)
        finally:
            shutil.rmtree(work, ignore_errors=True)
    chk("AV-DURATION", t_av)

    def t_reg():
        new = ("t4.tiles", "t4.tiles.groups", "t4.cards", "t4.cards.cards", "t4.split", "t4.broll")
        t4 = dict(E.timed_specs(5))
        want = E.TimedSpec(spans=(("start", "end"),), holds=(("start", "hold"),), points=("start",))
        keys = sorted(k for k in E.REGISTRY if k[1] in new)
        others = [p for t in (1, 2, 3, 4, 99, None) for p, _s in E.timed_specs(t) if p in new]
        ok = all(t4.get(p) == want for p in new) and keys == sorted((5, p) for p in new) and not others
        return ok, "keys=%r others=%r" % (keys, others)
    chk("REG-T4-MODULES", t_reg)

    def t_cfg_mods():
        cfg = {"template_id": 5, "t4": {
            "tiles": [{"start": 1, "hold": 4, "images": ["a.png"]}, {"start": 2.5, "hold": 1, "images": []}],
            "cards": {"on": True, "cards": [{"start": 4.5, "end": 5.5, "media": "m.mp4", "seg_start": 3.0}, {"start": 2.5, "end": 3.5}]},
            "split": {"on": True, "media": "s.mp4", "start": 1, "end": 5, "seg_start": 10.0, "seg_end": 12.0},
            "broll": {"on": True, "trigger": "hello", "hold": 2, "seg_start": 7.0}}}
        keep = copy_of(cfg)
        r = E.remap_cfg_timing(A, cfg)["t4"]
        one = E.remap_cfg_timing(A, {"template_id": 5, "t4": {
            "tiles": {"start": 4.5, "hold": 1, "images": ["a"]}, "cards": {"media": "m", "start": 2.5, "hold": 1},
            "split": {"on": True, "start": 2.5, "end": 3.5, "seg_start": 1.0}, "broll": {"on": False}}})["t4"]
        tl, cd, sp, br = r["tiles"], r["cards"], r["split"], r["broll"]
        ok = (cfg == keep
              and len(tl) == 1 and _close(tl[0]["start"], 1.0) and _close(tl[0]["hold"], 2.0) and tl[0]["images"] == ["a.png"]
              and cd["on"] is True and len(cd["cards"]) == 1 and _close(cd["cards"][0]["start"], 2.5)
              and _close(cd["cards"][0]["end"], 3.5) and cd["cards"][0]["seg_start"] == 3.0
              and _close(sp["start"], 1.0) and _close(sp["end"], 3.0) and sp["seg_start"] == 10.0 and sp["seg_end"] == 12.0
              and br == {"on": True, "trigger": "hello", "hold": 2, "seg_start": 7.0}
              and _close(one["tiles"]["start"], 2.5) and _close(one["tiles"]["hold"], 1.0)
              and "cards" not in one and "split" not in one and one["broll"] == {"on": False})
        return ok, "%r" % (r,)
    chk("CFG-T4-MODULES", t_cfg_mods)


def run_p28b(rec):
    """P28B: the EDL applied to the timing of everything that is not the cut video - items, caption cues, template modules and
    video layers - and to the still / preview / timeline export. Synthetic except the last check, which needs ffmpeg (skipped
    without it)."""
    import os
    import shutil
    import subprocess
    import tempfile
    from fractions import Fraction
    from pathlib import Path
    from mt import edl as E
    from mt import render as R
    from mt.fonts import default_font

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P28B-" + cid, "PASS" if ok else "FAIL", detail)

    FONT = default_font()

    A = E.Edl([_seg(0, 4), _seg(6, 10)])        # removes source [4,6): output 8 s; src 5 is gone, src 7 plays at output 5

    def base_cfg(**extra):
        cfg = {"canvas": [160, 90], "video_box": {"x": 0, "y": 0, "w": 160, "h": 90, "mode": "fit"},
               "background": {"type": "color", "value": "#000000"}, "template_id": 1,
               "video": "in.mp4", "output": "o.mp4", "layers": [], "elements": [], "texts": [], "captions": []}
        cfg.update(extra)
        return cfg

    def text(t, a, b):
        return {"text": t, "font": FONT, "size": 20, "color": "#ffffff", "pos": "center", "start": a, "end": b}

    def t_items():
        cfg = base_cfg(texts=[text("one", 1.0, 3.0), text("gone", 4.5, 5.5), text("two", 7.0, 9.0)])
        off = sorted(round(i.start, 3) for i in R.build_items(cfg, 12.0))
        on = sorted(round(i.start, 3) for i in R.build_items(cfg, 12.0, A))
        ok = off == [1.0, 4.5, 7.0] and on == [1.0, 5.0] and A.out_to_src(5.0) == 7.0
        return ok, "off=%r on=%r" % (off, on)
    chk("ITEMS-REMAP", t_items)

    def t_off_parity():
        cfg = base_cfg(texts=[text("one", 1.0, 3.0), text("two", 7.0, 9.0)],
                       video_layers=[{"path": "v.mp4", "start": 5.0, "end": 9.0}])
        a = [(round(i.start, 6), round(i.end, 6), i.cx, i.cy) for i in R.build_items(cfg, 12.0)]
        b = [(round(i.start, 6), round(i.end, 6), i.cx, i.cy) for i in R.build_items(cfg, 12.0, None)]
        c = [(round(i.start, 6), round(i.end, 6), i.cx, i.cy)
             for i in R.build_items(cfg, 12.0, E.edl_from_cfg({"edl": {"on": False, "segments": [_seg(0, 4)]}}))]
        return a == b == c and len(a) == 2, "%r" % (a,)
    chk("OFF-PARITY", t_off_parity)

    def t_captions():
        d = tempfile.mkdtemp(prefix="p28b_cap_")
        try:
            srt = os.path.join(d, "c.srt")
            Path(srt).write_text("1\n00:00:03,000 --> 00:00:07,000\none two three four\n\n"
                                 "2\n00:00:04,500 --> 00:00:05,500\ngone\n", encoding="utf-8")
            cfg = base_cfg(captions=[{"srt": srt, "font": FONT, "size": 20, "color": "#ffffff"}])
            off = R.build_items(cfg, 12.0)
            on = R.build_items(cfg, 12.0, A)
            o_lo, o_hi = min(i.start for i in off), max(i.end for i in off)
            n_lo, n_hi = min(i.start for i in on), max(i.end for i in on)
            ok = (_close(o_lo, 3.0, 1e-6) and _close(o_hi, 7.0, 1e-6) and _close(n_lo, 3.0, 1e-6)
                  and _close(n_hi, 5.0, 1e-6) and len(on) < len(off))
            return ok, "off=%.2f..%.2f(%d) on=%.2f..%.2f(%d)" % (o_lo, o_hi, len(off), n_lo, n_hi, len(on))
        finally:
            shutil.rmtree(d, ignore_errors=True)
    chk("CAPTION-JOIN", t_captions)

    def t_video_layers():
        cfg = base_cfg(video_layers=[{"path": "v.mp4", "start": 5.0, "end": 9.0, "area": "box"}])
        r = E.remap_cfg_timing(A, cfg)["video_layers"]
        return (_close(r[0]["start"], 4.0) and _close(r[0]["end"], 7.0) and r[0]["path"] == "v.mp4", "%r" % (r,))
    chk("VIDEO-LAYERS", t_video_layers)

    def t_t4():
        new = ("t4.tiles", "t4.tiles.groups", "t4.cards", "t4.cards.cards", "t4.split", "t4.broll")
        s5, s4 = dict(E.timed_specs(5)), dict(E.timed_specs(4))
        ok = all(p in s5 for p in new) and not any(p in s4 for p in new)
        return ok, "5=%r 4=%r" % (sorted(s5), sorted(s4))
    chk("T4-SPECS", t_t4)

    def t_still_export():
        from mt.engine import timeline as TL
        ff = R.FFMPEG
        work = tempfile.mkdtemp(prefix="p28b_av_")
        run = dict(capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        try:
            src = os.path.join(work, "src.mp4")
            try:
                r = subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                                    "-i", "testsrc=size=160x90:rate=30:duration=12", "-c:v", "libx264",
                                    "-preset", "ultrafast", "-pix_fmt", "yuv420p", src], **run)
            except (OSError, TypeError):
                return True, "ffmpeg missing: skipped"
            if r.returncode != 0:
                return False, "test clip failed: " + r.stderr[-200:]
            cfg = base_cfg(video=src, output=os.path.join(work, "o.mp4"), texts=[text("two", 7.0, 9.0)],
                           edl={"segments": [_seg(0, 4), _seg(6, 10)]})
            ex = TL.export_timeline(cfg, cache_dir=os.path.join(work, "cache"))
            starts = sorted(round(i["start"], 3) for i in ex["items"])
            dur = float(ex["duration"])
            p1 = R.render_still(dict(cfg), os.path.join(work, "s1.png"), 1.0)
            p5 = R.render_still(dict(cfg), os.path.join(work, "s5.png"), 5.0)
            d1, d5 = Path(p1).read_bytes(), Path(p5).read_bytes()
            ok = (_close(dur, A.out_duration, 0.05) and starts == [5.0] and d1 != d5
                  and os.path.getsize(p1) > 0 and os.path.getsize(p5) > 0)
            return ok, "duration=%.3f starts=%r still_differs=%r" % (dur, starts, d1 != d5)
        finally:
            shutil.rmtree(work, ignore_errors=True)
    chk("STILL-EXPORT", t_still_export)
