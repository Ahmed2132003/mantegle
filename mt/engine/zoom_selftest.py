"""mt.engine.zoom_selftest - body of the P32 selftest (registered in mt/selftest.py): the spacing rule, keyframe validity,
determinism, the merge into the P31 reframe path, and the RPC. `python -m mt.engine.zoom_selftest` runs it alone."""
import json
import sys


def _w(t, a, b, text):
    return {"start": a, "end": b, "text": text}


WORDS = [
    _w(0, 0.0, 0.4, "النهارده"), _w(1, 0.4, 0.9, "هنعمل"),
    _w(2, 0.9, 1.2, "أهم"),                       # keyword, 0.9
    _w(3, 1.2, 1.5, "حاجة."),                     # sentence end
    _w(4, 1.6, 1.9, "مهم"),                       # keyword, too close to 0.9
    _w(5, 1.9, 2.2, "جديد"),                      # keyword, too close too
    _w(6, 4.5, 5.0, "خد"), _w(7, 5.0, 5.4, "بالك"),  # keyword at 4.5
    _w(8, 8.0, 8.4, "خلاص"),
]


def run_p32(rec):
    from mt.ai import zoom as Z

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P32-" + cid, bool(ok), detail)

    # ---- spacing -----------------------------------------------------------------------------------------------------------
    def spacing():
        out = {}
        for name in ("subtle", "normal", "punchy"):
            pre = Z.preset(name)
            moments = Z.emphasis_moments(WORDS, min_gap=pre["min_gap"])
            gaps = [round(b["t"] - a["t"], 3) for a, b in zip(moments, moments[1:])]
            out[name] = (len(moments), min(gaps) if gaps else None, pre["min_gap"])
            if gaps and min(gaps) < pre["min_gap"] - 1e-6:
                return (False, "gap below min_gap: %s" % (out,))
        return (True, "moments/gap: %s" % (out,))

    def spacing_keeps_the_strongest():
        # at t=0.9 and t=1.6 the keyword (weight 1.0) must win over the sentence start (0.6) when the window allows one
        moments = Z.emphasis_moments(WORDS, min_gap=1.0)
        reasons = [(m["t"], m["reason"]) for m in moments]
        return (all(m["reason"] != "sentence" or m["t"] != 1.2 for m in moments), str(reasons))

    def keyword_off():
        moments = Z.emphasis_moments(WORDS, keywords=(), min_gap=0.0)
        return (all(m["reason"] != "keyword" for m in moments), "%d moments, reasons %s"
                % (len(moments), sorted({m["reason"] for m in moments})))

    def peaks_are_moments():
        peaks = [{"t": 2.0, "rms": -12.0}, {"t": 6.0, "rms": -9.0}]
        moments = Z.emphasis_moments([], peaks, min_gap=0.5)
        return ([m["t"] for m in moments] == [2.0, 6.0] and all(m["reason"] == "peak" for m in moments),
                str([(m["t"], m["reason"]) for m in moments]))

    # ---- keyframes ---------------------------------------------------------------------------------------------------------
    def keyframe_validity():
        pre = Z.preset("punchy")
        moments = Z.emphasis_moments(WORDS, min_gap=pre["min_gap"])
        keys = Z.zoom_keyframes(moments, "punchy", duration=9.0)
        times = [k["t"] for k in keys]
        zooms = [k["zoom"] for k in keys]
        ok = (times == sorted(times) and len(set(times)) == len(times)
              and all(z >= 1.0 for z in zooms) and max(zooms) <= pre["zoom"] + 1e-9
              and abs(max(zooms) - pre["zoom"]) < 1e-9
              and abs(zooms[0] - 1.0) < 1e-9 and abs(zooms[-1] - 1.0) < 1e-9
              and all(keys[i]["zoom"] >= 1.0 for i in range(len(keys))))
        return (ok, "%d keyframes, %d moments, peak %.2f, first/last %.2f/%.2f"
                % (len(keys), len(moments), max(zooms), zooms[0], zooms[-1]))

    def keyframes_stay_inside_the_clip():
        keys = Z.zoom_keyframes([{"t": 0.05}, {"t": 4.9}], "normal", duration=5.0)
        return (keys and min(k["t"] for k in keys) >= 0.0 and max(k["t"] for k in keys) <= 5.0,
                "times %.2f .. %.2f" % (min(k["t"] for k in keys), max(k["t"] for k in keys)))

    def ramps_do_not_overlap():
        keys = Z.zoom_keyframes([{"t": 1.0}, {"t": 1.2}, {"t": 4.0}], "punchy")
        times = [k["t"] for k in keys]
        return (len(times) == len(set(times)) and times == sorted(times), "%d keyframes: %s" % (len(times), times))

    def presets_are_ordered():
        z = [Z.preset(n)["zoom"] for n in ("subtle", "normal", "punchy")]
        return (z[0] < z[1] < z[2] and 1.08 <= z[0] and z[2] <= 1.25, "zooms %s" % z)

    # ---- determinism -------------------------------------------------------------------------------------------------------
    def deterministic():
        pre = Z.preset("normal")
        a = Z.zoom_keyframes(Z.emphasis_moments(WORDS, [{"t": 3.0, "rms": -10.0}], min_gap=pre["min_gap"]), "normal")
        b = Z.zoom_keyframes(Z.emphasis_moments(list(WORDS), [{"t": 3.0, "rms": -10.0}], min_gap=pre["min_gap"]), "normal")
        c = Z.zoom_keyframes(Z.emphasis_moments(WORDS, [{"t": 3.0, "rms": -10.0}], min_gap=pre["min_gap"]), "normal")
        return (json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True) == json.dumps(c, sort_keys=True),
                "%d keyframes, identical over three runs" % len(a))

    # ---- merge into the reframe path ---------------------------------------------------------------------------------------
    def merge_into_path():
        path = [{"t": 0.0, "cx": 0.3, "cy": 0.4, "scale": 0.1},
                {"t": 4.0, "cx": 0.7, "cy": 0.4, "scale": 0.1}]
        zoom = Z.zoom_keyframes([{"t": 2.0}], "normal")
        merged = Z.merge_path_zoom(path, zoom)
        times = [k["t"] for k in merged]
        mid = [k for k in merged if abs(k["t"] - 2.0) < 1e-6]
        ok = (times == sorted(times) and len(set(times)) == len(times)
              and mid and abs(mid[0]["cx"] - 0.5) < 1e-6          # interpolated centre at t=2
              and abs(mid[0]["zoom"] - Z.preset("normal")["zoom"]) < 1e-6
              and all("zoom" in k for k in merged))
        return (ok, "%d keyframes, t=2 -> cx %.3f zoom %.3f"
                % (len(merged), mid[0]["cx"] if mid else -1, mid[0]["zoom"] if mid else -1))

    def merge_without_zoom_keeps_the_path():
        path = [{"t": 0.0, "cx": 0.2, "cy": 0.3, "scale": 0.1}]
        merged = Z.merge_path_zoom(path, [])
        return (len(merged) == 1 and merged[0]["zoom"] == 1.0 and merged[0]["cx"] == 0.2, str(merged))

    # ---- renderer + RPC ----------------------------------------------------------------------------------------------------
    def t4_zoom_expression():
        from mt.templates.t4.reframe import t4_zoom_expr
        plain = t4_zoom_expr({"path": {"keyframes": [{"t": 0, "cx": 0.5, "cy": 0.5}]}})
        zoomed = t4_zoom_expr({"path": {"keyframes": Z.merge_path_zoom(
            [{"t": 0, "cx": 0.5, "cy": 0.5}], Z.zoom_keyframes([{"t": 1.0}], "punchy"))}})
        return (plain == "1" and zoomed.startswith("if(lt(t,") and "1.25" in zoomed,
                "no zoom -> %s | zoom -> %s" % (plain, zoomed[:60]))

    def rpc_registered():
        import mt.rpc.server as S
        names = sorted(S.REGISTRY)
        return ("suggest_zoom" in names and "track_reframe" in names and "suggest_cuts" in names,
                "%d methods, suggest_zoom registered" % len(names))

    chk("SPACING", spacing)
    chk("SPACING-WEIGHT", spacing_keeps_the_strongest)
    chk("KEYWORD-OFF", keyword_off)
    chk("PEAKS", peaks_are_moments)
    chk("KEYFRAMES", keyframe_validity)
    chk("KEYFRAMES-CLIP", keyframes_stay_inside_the_clip)
    chk("RAMPS", ramps_do_not_overlap)
    chk("PRESETS", presets_are_ordered)
    chk("DETERMINISM", deterministic)
    chk("MERGE-PATH", merge_into_path)
    chk("MERGE-EMPTY", merge_without_zoom_keeps_the_path)
    chk("T4-ZOOM-EXPR", t4_zoom_expression)
    chk("RPC", rpc_registered)


if __name__ == "__main__":
    rows = []
    run_p32(lambda name, ok, detail="": rows.append((name, ok, detail)))
    bad = 0
    for name, ok, detail in rows:
        print(("PASS " if ok else "FAIL ") + name + "  " + str(detail)[:220])
        bad += 0 if ok else 1
    sys.exit(1 if bad else 0)
