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
        return names == [p for p, _s in E.timed_specs(None)] == ["elements", "texts"], "%r" % (names,)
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
        return all(r == ["elements", "texts"] for r in res), "%r" % (res,)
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
        t4 = dict(E.timed_specs(4))
        paths = ("t4.nameplate", "t4.corner_list", "t4.scenes", "t4.scenes.scenes")
        others = [p for t in (1, 2, 3, 99, None) for p, _s in E.timed_specs(t) if p.startswith("t4.")]
        sp = t4["t4.nameplate"]
        ok = (all(p in t4 for p in paths) and "texts" in t4 and "elements" in t4 and not others
              and sp.spans == (("start", "end"),) and sp.holds == (("start", "hold"),) and sp.points == ("start",))
        return ok, "t4=%r others=%r" % (sorted(t4), others)
    chk("REG-T4", t_reg_t4)

    def t_cfg_t4():
        cfg = {"template_id": 4, "t4": {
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
        one = {"template_id": 4, "t4": {"scenes": {"start": 1, "end": 5, "widgets": []}}}
        grp = {"template_id": 4, "t4": {"scenes": {"on": True, "scenes": [{"start": 1, "end": 5}, {"start": 2.5, "end": 3.5}]}}}
        gone = {"template_id": 4, "t4": {"scenes": {"start": 2.5, "end": 3.5, "widgets": []},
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


def copy_of(v):
    import copy
    return copy.deepcopy(v)
