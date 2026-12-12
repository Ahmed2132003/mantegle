"""mt.engine.timeline2_selftest - body of the P37 selftest (registered in mt/selftest.py): the multi-track timeline model
(mt.timeline), its operations, the legacy single-video wrap, the migration and the cfg["timeline"] schema. Pure data: no
ffmpeg, no rendering, no files."""
import random


def _tl(*tracks):
    return {"version": 1, "tracks": list(tracks)}


def _track(tid, kind, *clips):
    return {"id": tid, "kind": kind, "clips": list(clips)}


def _clip(cid, src, a, b, start, speed=1.0):
    return {"id": cid, "src": src, "in": a, "out": b, "start": start, "speed": speed}


def _close(a, b, tol=1e-6):
    return abs(float(a) - float(b)) <= tol


def _invariants_hold(tl):
    """What normalise() promises: it accepts the timeline, clips are sorted and non-overlapping per track, ids unique."""
    T = _T()
    n = T.normalise(tl)
    ids = [c["id"] for t in n["tracks"] for c in t["clips"]]
    if len(ids) != len(set(ids)):
        return False
    for t in n["tracks"]:
        starts = [c["start"] for c in t["clips"]]
        if starts != sorted(starts):
            return False
        for a, b in zip(t["clips"], t["clips"][1:]):
            if b["start"] < T.clip_end(a) - T.EPS:
                return False
        for c in t["clips"]:
            if c["out"] - c["in"] < T.MIN_CLIP - T.EPS or c["speed"] <= 0 or c["start"] < -T.EPS:
                return False
    return True


def _T():
    from mt import timeline
    return timeline


def run_p37(rec):
    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:                      # a failing check must not stop the others
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P37-" + cid, "PASS" if ok else "FAIL", detail)

    def t_wrap():
        T = _T()
        cfg = {"video": "in.mp4", "output": "o.mp4", "canvas": {"w": 1080, "h": 1920}}
        before = repr(cfg)
        tl = T.from_cfg(cfg, 12.0)
        after = repr(cfg)
        wrapped = (T.is_legacy(cfg) and len(tl["tracks"]) == 1 and tl["tracks"][0]["kind"] == "video"
                   and tl["tracks"][0]["clips"][0]["out"] == 12.0 and tl["tracks"][0]["clips"][0]["in"] == 0.0)
        rt = T.to_cfg(tl) == tl
        # a job that already carries a timeline is used as-is, and a job with no video is empty
        own = T.from_cfg({"timeline": _tl(_track("a", "audio", _clip("c", "s.wav", 0, 2, 0)))}, 99.0)
        empty = T.from_cfg({"output": "o.mp4"}, 5.0)
        return (wrapped and rt and before == after and own["tracks"][0]["kind"] == "audio" and empty["tracks"] == [],
                "wrap=%r roundtrip=%r cfg_untouched=%r own=%d empty=%d" % (wrapped, rt, before == after,
                                                                           len(own["tracks"]), len(empty["tracks"])))

    def t_migration():
        T = _T()
        cfg = {"video": "in.mp4", "output": "o.mp4", "edl": {"segments": [{"src_in": 0, "src_out": 2}]}}
        once = T.upgrade_cfg(cfg, 8.0)
        twice = T.upgrade_cfg(once, 8.0)
        thrice = T.upgrade_cfg(twice, 8.0)
        keeps_edl = once.get("edl") == cfg["edl"]
        no_video = T.upgrade_cfg({"output": "o.mp4"}, 8.0)
        no_dur = T.upgrade_cfg({"video": "in.mp4"}, None)
        untouched = "timeline" not in cfg
        return (once == twice == thrice and once["timeline"]["tracks"][0]["clips"][0]["out"] == 8.0 and keeps_edl
                and "timeline" not in no_video and "timeline" not in no_dur and untouched,
                "idempotent=%r edl_kept=%r no_video=%r no_duration=%r" % (once == twice == thrice, keeps_edl,
                                                                          "timeline" not in no_video,
                                                                          "timeline" not in no_dur))

    def t_place():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0)))
        tl2 = T.place(tl, "v1", _clip("b", "s.mp4", 2, 4, 2.5))
        gap_ok = [c["id"] for c in tl2["tracks"][0]["clips"]] == ["a", "b"]
        clash = None
        try:
            T.place(tl, "v1", _clip("b", "s.mp4", 2, 4, 1.0))
        except T.TimelineError as e:
            clash = e.code
        unchanged = [c["id"] for c in tl["tracks"][0]["clips"]] == ["a"]      # pure: the input is not edited
        return gap_ok and clash == "OVERLAP" and unchanged, "placed=%r clash=%r input_untouched=%r" % (gap_ok, clash,
                                                                                                      unchanged)

    def t_trim():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 4, 0.0), _clip("b", "s.mp4", 4, 6, 4.0)))
        head = T.trim(tl, "a", "in", 0.5)          # 0.5 s of the head gone: the clip starts 0.5 s later, same end
        a1 = T.find_clip(head, "a")[1]
        tail = T.trim(tl, "a", "out", 0.5)         # 0.5 s off the tail: the clip gets shorter, start unchanged
        a2 = T.find_clip(tail, "a")[1]
        tooshort = None
        try:
            T.trim(tl, "a", "out", 10.0)
        except T.TimelineError as e:
            tooshort = e.code
        badside = None
        try:
            T.trim(tl, "a", "middle", 0.1)
        except T.TimelineError as e:
            badside = e.code
        ok = (_close(a1["in"], 0.5) and _close(a1["start"], 0.5) and _close(a1["out"], 4.0)
              and _close(a2["out"], 3.5) and _close(a2["start"], 0.0) and tooshort == "TOO_SHORT"
              and badside == "BAD_SIDE" and _close(T.duration(head), 6.0))
        return ok, "head=(in %.2f start %.2f) tail=(out %.2f) errors=%r/%r" % (a1["in"], a1["start"], a2["out"],
                                                                              tooshort, badside)

    def t_split():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 2.0, 10.0, 1.0)))
        sp = T.split(tl, "a", 4.0)                 # 4 s in = 5 s of source
        left, right = T.find_clip(sp, "a")[1], T.find_clip(sp, "a.2")[1]
        joined = _close(left["out"], right["in"]) and _close(left["out"], 5.0)
        spans = _close(left["start"], 1.0) and _close(right["start"], 4.0) and _close(T.duration(sp), 9.0)
        # a split at 2x speed lands on the right source frame
        fast = T.split(_tl(_track("v1", "video", _clip("f", "s.mp4", 0.0, 8.0, 0.0, 2.0))), "f", 1.0)
        fastcut = T.find_clip(fast, "f.2")[1]["in"]
        outside = None
        try:
            T.split(tl, "a", 100.0)
        except T.TimelineError as e:
            outside = e.code
        # a split whose id is taken gets a free one
        clash = T.split(_tl(_track("v1", "video", _clip("a", "s.mp4", 0, 4, 0), _clip("a.2", "s.mp4", 0, 4, 5))),
                        "a", 1.0)
        ids = [c["id"] for c in clash["tracks"][0]["clips"]]
        return (joined and spans and _close(fastcut, 2.0) and outside == "OUT_OF_RANGE"
                and len(ids) == len(set(ids)) == 3, "cut=%.2f starts=(%.2f,%.2f) fast=%.2f ids=%r" % (
                    left["out"], left["start"], right["start"], fastcut, ids))

    def t_move():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0)),
                 _track("v2", "video"),
                 _track("m1", "audio"))
        across = T.move(tl, "a", 5.0, "v2")
        gone = [c["id"] for c in T.find_track(across, "v1")["clips"]] == []
        there = [c["id"] for c in T.find_track(across, "v2")["clips"]] == ["a"]
        moved = _close(T.find_clip(across, "a")[1]["start"], 5.0)
        kind = None
        try:
            T.move(tl, "a", 1.0, "m1")
        except T.TimelineError as e:
            kind = e.code
        clash = None
        try:
            T.move(_tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0), _clip("b", "s.mp4", 2, 4, 3))), "b", 1.0)
        except T.TimelineError as e:
            clash = e.code
        return gone and there and moved and kind == "KIND_MISMATCH" and clash == "OVERLAP", \
            "moved=%r kind=%r clash=%r" % (moved, kind, clash)

    def t_ripple():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0), _clip("b", "s.mp4", 2, 4, 4),
                        _clip("c", "s.mp4", 4, 6, 7)))
        closed = T.ripple(tl, "a", -2.0)           # the gap after a shrinks by 2: b and c both move back
        starts = [c["start"] for c in T.find_track(closed, "v1")["clips"]]
        opened = T.ripple(tl, "b", 1.0)            # only what starts at or after b's end moves
        starts2 = [c["start"] for c in T.find_track(opened, "v1")["clips"]]
        before = None
        try:
            T.ripple(tl, "a", -10.0)
        except T.TimelineError as e:
            before = e.code
        return starts == [0.0, 2.0, 5.0] and starts2 == [0.0, 4.0, 8.0] and before == "OUT_OF_RANGE", \
            "closed=%r opened=%r error=%r" % (starts, starts2, before)

    def t_resolve():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 4, 0), _clip("b", "s.mp4", 4, 8, 2)),
                 _track("v2", "video", _clip("x", "s.mp4", 0, 2, 0), _clip("y", "s.mp4", 0, 2, 1)))
        pushed = T.resolve_overlaps(tl)
        p1 = T.find_track(pushed, "v1")["clips"]
        trimmed = T.resolve_overlaps(tl, "trim")
        t1 = T.find_track(trimmed, "v1")["clips"]
        dropped = T.resolve_overlaps(tl, "drop")
        d2 = [c["id"] for c in T.find_track(dropped, "v2")["clips"]]
        again = T.resolve_overlaps(pushed)                       # idempotent: nothing left to resolve
        bad = None
        try:
            T.resolve_overlaps(tl, "nope")
        except T.TimelineError as e:
            bad = e.code
        ok = (_close(p1[1]["start"], 4.0) and _close(t1[0]["out"], 2.0) and _close(t1[1]["start"], 2.0)
              and d2 == ["x"] and again == pushed and bad == "BAD_STRATEGY" and _invariants_hold(pushed))
        return ok, "push=%.2f trim=(%.2f,%.2f) drop=%r idempotent=%r" % (p1[1]["start"], t1[0]["out"], t1[1]["start"],
                                                                        d2, again == pushed)

    def t_queries():
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0), _clip("b", "s.mp4", 2, 6, 3)),
                 _track("a1", "audio", _clip("m", "s.wav", 0, 3, 0, 1.5)))
        at = [(T.clip_at(tl, "v1", 1.0) or {}).get("id"), (T.clip_at(tl, "v1", 2.5) or {}).get("id"),
              (T.clip_at(tl, "v1", 3.0) or {}).get("id"), T.clip_at(tl, "v1", 9.0), T.clip_at(tl, "nope", 1.0)]
        dur = T.duration(tl)
        missing = None
        try:
            T.find_clip(tl, "zzz")
        except T.TimelineError as e:
            missing = e.code
        return at == ["a", None, "b", None, None] and _close(dur, 7.0) and missing == "NOT_FOUND", \
            "at=%r duration=%.2f missing=%r" % (at, dur, missing)

    def t_edl_view():
        T = _T()
        # placed with a gap and a speed change -> a gapless, source-time EDL, in start order
        tl = _tl(_track("v1", "video", _clip("b", "s.mp4", 6, 8, 4.0), _clip("a", "s.mp4", 0, 2, 0, 2.0)),
                 _track("a1", "audio", _clip("m", "s.wav", 1, 2, 0)))
        edl = T.edl_from_timeline(tl)                       # defaults to the first video track
        segs = [(s["src_in"], s["src_out"], s["speed"]) for s in edl["segments"]]
        aud = T.edl_from_timeline(tl, "a1")["segments"]
        empty = T.edl_from_timeline(_tl())
        # the derived view agrees with the P27 model it feeds
        from mt import edl as E
        built = E.Edl(segs)
        return (segs == [(0.0, 2.0, 2.0), (6.0, 8.0, 1.0)] and len(aud) == 1 and empty == {"segments": []}
                and _close(built.out_duration, 3.0),
                "segments=%r audio=%d empty=%r edl_out=%.2f" % (segs, len(aud), empty["segments"],
                                                                built.out_duration))

    def t_property_ops():
        """A deterministic random walk over every operation: after each step the invariants still hold and the timeline
        still normalises. This is the property test the spec asks for, without a hypothesis dependency."""
        T = _T()
        rng = random.Random(37)
        tl = T.from_cfg({"video": "s.mp4"}, 30.0)
        applied = []
        for step in range(400):
            op = rng.choice(["place", "trim", "split", "move", "ripple", "resolve"])
            try:
                if op == "place":
                    clips = [c for t in tl["tracks"] for c in t["clips"]]
                    start = rng.uniform(0, 25)
                    tl = T.place(tl, "v1", _clip("p%d" % step, "s.mp4", 0.0, rng.uniform(0.1, 2.0), start))
                elif op == "trim":
                    cid = rng.choice([c["id"] for c in T.find_track(tl, "v1")["clips"]])
                    tl = T.trim(tl, cid, rng.choice(["in", "out"]), rng.uniform(-0.2, 0.2))
                elif op == "split":
                    cid = rng.choice([c["id"] for c in T.find_track(tl, "v1")["clips"]])
                    c = T.find_clip(tl, cid)[1]
                    mid = c["start"] + T.clip_length(c) / 2.0
                    tl = T.split(tl, cid, mid)
                elif op == "move":
                    cid = rng.choice([c["id"] for c in T.find_track(tl, "v1")["clips"]])
                    tl = T.move(tl, cid, rng.uniform(0, 25))
                elif op == "ripple":
                    cid = rng.choice([c["id"] for c in T.find_track(tl, "v1")["clips"]])
                    tl = T.ripple(tl, cid, rng.uniform(-0.5, 0.5))
                else:
                    tl = T.resolve_overlaps(tl, rng.choice(["push", "trim", "drop"]))
            except T.TimelineError:
                continue                    # a rejected operation is the model doing its job; the timeline is unchanged
            if not _invariants_hold(tl):
                return False, "invariants broken after %s at step %d" % (op, step)
            if T.to_cfg(tl) != tl:
                return False, "normalise round-trip changed the timeline after %s at step %d" % (op, step)
            applied.append(op)
        ids = [c["id"] for t in tl["tracks"] for c in t["clips"]]
        return (len(applied) > 100 and len(ids) == len(set(ids)),
                "steps=%d applied=%d clips=%d duration=%.2f" % (400, len(applied), len(ids), T.duration(tl)))

    def t_schema():
        from mt.engine.schema import validate_job
        base = {"canvas": [1080, 1920], "output": "o.mp4", "video": "in.mp4"}
        good = dict(base, timeline=_tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0))))
        codes = lambda cfg: sorted({i.code for i in validate_job(cfg)})
        bad_overlap = dict(base, timeline=_tl(_track("v1", "video", _clip("a", "s.mp4", 0, 4, 0),
                                                    _clip("b", "s.mp4", 0, 4, 1))))
        bad_kind = dict(base, timeline=_tl(_track("v1", "still", _clip("a", "s.mp4", 0, 2, 0))))
        bad_range = dict(base, timeline=_tl(_track("v1", "video", _clip("a", "s.mp4", 3, 1, 0))))
        bad_type = dict(base, timeline={"version": 1, "tracks": [{"id": "v1", "kind": "video", "clips": "nope"}]})
        legacy = dict(base, edl={"segments": [{"src_in": 0, "src_out": 2}]})
        return (codes(good) == [] and "OVERLAP" in codes(bad_overlap) and "BAD_KIND" in codes(bad_kind)
                and "REVERSED" in codes(bad_range) and "WRONG_TYPE" in codes(bad_type) and codes(legacy) == [],
                "good=%r overlap=%r kind=%r range=%r type=%r legacy=%r" % (codes(good), codes(bad_overlap),
                                                                          codes(bad_kind), codes(bad_range),
                                                                          codes(bad_type), codes(legacy)))

    def t_goldens_unchanged():
        """No job that exists today carries cfg["timeline"], so the render path is untouched: the model only reads a
        job, never writes it, and a legacy job validates exactly as before."""
        from mt.engine.schema import validate_job
        T = _T()
        legacy = {"canvas": [1080, 1920], "output": "o.mp4", "video": "in.mp4", "template_id": 5,
                  "edl": {"segments": [{"src_in": 0, "src_out": 2}, {"src_in": 4, "src_out": 6}]},
                  "texts": [{"text": "hi", "start": 0.5, "end": 1.5}]}
        snapshot = repr(legacy)
        tl = T.from_cfg(legacy, 12.0)
        T.upgrade_cfg(legacy, 12.0)
        T.edl_from_timeline(tl)
        return (repr(legacy) == snapshot and validate_job(legacy) == [] and T.is_legacy(legacy),
                "job_untouched=%r validates=%r" % (repr(legacy) == snapshot, validate_job(legacy) == []))

    chk("WRAP", t_wrap)
    chk("MIGRATION", t_migration)
    chk("PLACE", t_place)
    chk("TRIM", t_trim)
    chk("SPLIT", t_split)
    chk("MOVE", t_move)
    chk("RIPPLE", t_ripple)
    chk("RESOLVE", t_resolve)
    chk("QUERIES", t_queries)
    chk("EDL-VIEW", t_edl_view)
    chk("PROPERTY-OPS", t_property_ops)
    def t_snap_and_ripple_delete():
        """P43A: the two operations the TS editor mirrors - snapping a drag to the neighbouring edges, and a delete that closes
        the gap."""
        T = _T()
        tl = _tl(_track("v1", "video", _clip("a", "s.mp4", 0, 2, 0.0), _clip("b", "s.mp4", 0, 2, 3.0),
                        _clip("c", "s.mp4", 0, 2, 6.0)))
        targets = T.snap_targets(tl, "v1")
        near = T.snap(2.9, targets, 0.15)
        far = T.snap(2.6, targets, 0.15)
        off = T.snap(2.9, targets, 0.0)
        tie = T.snap(2.5, [2.0, 3.0], 1.0)                 # a tie goes to the earlier target
        moved = T.snap_move(tl, "c", 5.05, 0.15)
        moved_start = T.find_clip(moved, "c")[1]["start"]
        deleted = T.ripple_delete(tl, "b")
        after = [(c["id"], c["start"]) for c in T.find_track(deleted, "v1")["clips"]]
        missing = None
        try:
            T.ripple_delete(tl, "zzz")
        except T.TimelineError as e:
            missing = e.code
        ok = (targets == [0.0, 2.0, 3.0, 5.0, 6.0, 8.0] and _close(near, 3.0) and _close(far, 2.6)
              and _close(off, 2.9) and _close(tie, 2.0) and _close(moved_start, 5.0)
              and after == [("a", 0.0), ("c", 4.0)] and missing == "NOT_FOUND")
        return ok, "targets=%r snap=%r/%r tie=%r moved=%.2f after_delete=%r" % (targets, near, far, tie, moved_start,
                                                                               after)

    chk("SNAP-RIPPLE-DELETE", t_snap_and_ripple_delete)
    chk("SCHEMA", t_schema)
    chk("GOLDENS-UNCHANGED", t_goldens_unchanged)


if __name__ == "__main__":
    import sys
    rows = []

    def _rec(name, status, detail=""):
        rows.append((name, status == "PASS", detail))
        print("%-5s %s | %s" % (status, name, detail))

    run_p37(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
