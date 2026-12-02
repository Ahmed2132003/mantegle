"""mt.engine.manifest_selftest_p08 - body of the P08 selftest (registered in mt/selftest.py): manifests/t1.json, t2.json, t3.json,
the derived saved-template manifest and get_manifest for ids 1-5, against the REAL normalisers (t3_cfg, t2_cfg) and the schemas."""
import inspect
import json
import re
from pathlib import Path

JOB_ROOTS = ("video", "captions", "texts", "elements", "layers", "video_layers", "output", "preview", "canvas", "video_box",
             "background", "cards")
T3_IDS = ["video", "srt", "identity", "headline", "frame", "layout", "chapters", "captions", "cards", "strip", "panel", "split",
          "extras", "output"]
T1_CORE = [("job", p) for p in ("video", "captions[].srt", "canvas", "video_box.x", "video_box.y", "video_box.w", "video_box.h",
                                "video_box.mode", "background.type", "background.divider_pct", "cards", "output")]
T2_CORE = [("template", p) for p in ("accent", "logo", "name", "subtitle", "pill", "line1", "line2", "radius", "border", "show_bg_shapes",
                                     "show_dots", "show_header", "show_pill", "show_headline", "chapters_on", "cards_on", "about_on")] + \
          [("job", p) for p in ("video_box.x", "video_box.y", "video_box.w", "video_box.h", "video_box.mode")]
ADVANCED = {1: {"cards", "texts", "elements", "layers", "video_layers"},
            2: {"about", "panel", "split", "chapters", "cards", "texts", "elements", "layers", "video_layers"},
            3: {"chapters", "cards", "captions", "layout.events", "strip.sets", "panel.thumbs", "panel.rows", "slot.blocks",
                "split.segments", "texts", "elements", "layers", "video_layers"}}
KEYS = {1: "t1", 2: "t2", 3: "t3", 5: "t4"}


def run_p08(rec):
    from mt.engine import api as _api
    from mt.engine import manifest as _mf
    from mt.engine import schema as _sc
    from mt.engine.manifest_selftest import assemble, resolve, run_p07, same, schema_node

    def check(name, fn):
        try:
            ok, info = fn()
            rec(name, "PASS" if ok else "FAIL", info)
        except BaseException as e:
            rec(name, "FAIL", repr(e))

    def M(i):
        return _mf.load_manifest(i)

    def pset(m):
        return {(g["scope"], f["path"]) for g, f in _mf.manifest_fields(m)}

    def t01():
        bad = ["%s" % i for i, k in KEYS.items() if M(i)["template_id"] != i or M(i)["key"] != k]
        return bad == [] and sorted(_mf.MANIFEST_FILES) == [1, 2, 3, 5], str(bad)

    def t02():
        import mt.templates as _t
        m = M(3)
        flow = {int(x) for x in re.findall(r"\b_h(?:dr)?\((\d+),", inspect.getsource(_t._interactive_t3))}
        nums = [g["number"] for g in m["groups"]]
        ok = nums == list(range(1, 15)) and [g["id"] for g in m["groups"]] == T3_IDS and flow <= set(nums)
        return ok, "numbers %s | flow %s" % (nums, sorted(flow))

    def t03():
        miss = [x for x in T1_CORE if x not in pset(M(1))]
        return miss == [], str(miss)

    def t04():
        miss = [x for x in T2_CORE if x not in pset(M(2))]
        return miss == [], str(miss)

    def t05():
        bad = []
        for i, want in ADVANCED.items():
            got = {f["path"] for g, f in _mf.manifest_fields(M(i)) if "advanced" in f}
            if got != want:
                bad.append("%d: %s" % (i, sorted(got ^ want)))
            bad += ["%d %s" % (i, f["path"]) for g, f in _mf.manifest_fields(M(i)) if f.get("advanced") not in (None, "raw-json")]
        m = M(3)
        next(f for g, f in _mf.manifest_fields(m) if f["path"] == "cards").update(advanced="json")
        if "INVALID_VALUE" not in {i.code for i in _mf.validate_manifest(m)}:
            bad.append("bad advanced value accepted")
        return bad == [], str(bad[:4])

    def t06():
        bad = []
        tpls = [({"template_id": 2, "canvas": [1080, 1920], "video_box": {"x": 1, "y": 2, "w": 3, "h": 4, "mode": "fit"},
                  "background": {"type": "t2"}, "layers": [{"a": 1}], "t2": {}}, 2),
                ({"canvas": [1920, 1080], "background": {"type": "color", "value": "#101820"}}, 1),
                ({"t3_style": True, "template_id": 3, "canvas": [1080, 1920], "layers": []}, 3),
                ({"t3_style": True}, 3), ({}, 1), ({"template_id": 99, "canvas": "x", "video_box": 5, "layers": 7}, 1),
                ({"template_id": True}, 1), (None, 1), ("junk", 1)]
        for tpl, want in tpls:
            m = _mf.derive_saved_manifest(tpl)
            iss = _mf.validate_manifest(m)
            if iss or m["template_id"] != want:
                bad.append("%r -> id %s %s" % (tpl, m["template_id"], [i.code for i in iss][:2]))
        m = _mf.derive_saved_manifest(tpls[0][0])
        d = {f["path"]: f["default"] for g, f in _mf.manifest_fields(m)}
        if not (d["canvas"] == [1080, 1920] and d["video_box.w"] == 3 and d["video_box.mode"] == "fit" and d["layers"] == [{"a": 1}]
                and d["background"] is None and d["t2"] is None):
            bad.append("defaults do not mirror the saved template: %s" % d)
        m3 = _mf.derive_saved_manifest({"t3_style": True})
        if ("job", "t3") not in pset(m3):
            bad.append("t3 style: no t3 field")
        if _mf.derive_saved_manifest({"template_id": 1})["groups"][-1]["id"] == "saved_ns":
            bad.append("T1 has no namespace")
        return bad == [], str(bad[:3])

    def t07():
        bad = []
        for i in KEYS:
            iss = _mf.validate_manifest(M(i))
            if iss:
                bad.append("%d %s" % (i, [x.code for x in iss][:3]))
        try:
            _mf.load_manifest_file(_mf.MANIFEST_DIR / "t3.json", 2)
            bad.append("template_id mismatch accepted")
        except _mf.ManifestError as e:
            if e.code != "MANIFEST_INVALID":
                bad.append(e.code)
        return bad == [], str(bad)

    def t08():
        from mt.draw import t2_cfg
        from mt.templates.t3.static import t3_cfg
        bad = []
        for tid, d in ((3, t3_cfg({})), (2, t2_cfg({}))):
            for g, f in _mf.manifest_fields(M(tid)):
                if g["scope"] == "job":
                    continue
                found, val = resolve(f["path"], d, {})
                if not found:
                    bad.append("%d %s not in the normaliser output" % (tid, f["path"]))
                elif "advanced" not in f and f["default"] is not None and not same(f["default"], val):
                    bad.append("%d %s: manifest %r != actual %r" % (tid, f["path"], f["default"], val))
        for tid in (1, 2, 3):
            for g, f in _mf.manifest_fields(M(tid)):
                if g["scope"] == "job" and f["path"].split(".")[0].replace("[]", "") not in JOB_ROOTS:
                    bad.append("%d %s unknown job key" % (tid, f["path"]))
        return bad == [], str(bad[:6])

    def t09():
        bad = []
        base = {"canvas": [1080, 1920], "output": "o.mp4"}
        for tid in (3, 2):
            m, ns = M(tid), KEYS[tid]
            sch = json.loads((Path(_sc.SCHEMA_PATH).parent / (ns + ".schema.json")).read_text(encoding="utf-8-sig"))
            mine = {ns + "." + f["path"] for g, f in _mf.manifest_fields(m) if g["scope"] == "template"}
            for i in _sc.validate_job(dict(base, template_id=tid, **{ns: assemble(m)})):
                if re.sub(r"\[\d+\]", "[]", i.path) in mine:
                    bad.append("%s: %s %s" % (ns, i.path, i.code))
            for g, f in _mf.manifest_fields(m):
                n = schema_node(sch, f["path"]) if g["scope"] == "template" else None
                if n is None:
                    continue
                if f["type"] == "enum" and "enum" in n and sorted(n["enum"]) != sorted(f["options"]):
                    bad.append("%s %s: options differ from schema" % (ns, f["path"]))
                if isinstance(n.get("minimum"), (int, float)) and isinstance(f.get("min"), (int, float)) and f["min"] < n["minimum"]:
                    bad.append("%s %s: min below schema" % (ns, f["path"]))
                if isinstance(n.get("maximum"), (int, float)) and isinstance(f.get("max"), (int, float)) and f["max"] > n["maximum"]:
                    bad.append("%s %s: max above schema" % (ns, f["path"]))
        job = {}
        for g, f in _mf.manifest_fields(M(1)):
            if f["default"] is not None and "[]" not in f["path"]:
                node, segs = job, f["path"].split(".")
                for s in segs[:-1]:
                    node = node.setdefault(s, {})
                node[segs[-1]] = f["default"]
        job.pop("video", None)
        job["output"] = "o.mp4"
        job["template_id"] = 1
        bad += ["t1 %s %s" % (i.path, i.code) for i in _sc.validate_job(job) if i.severity == "error"]
        return bad == [], str(bad[:6])

    def t10():
        bad = []
        for i, n in ((1, 8), (2, 11), (3, 14), (5, 13)):
            a = _api.get_manifest(i)
            if len(a["groups"]) != n or a["template_id"] != i:
                bad.append("%d: %d groups" % (i, len(a["groups"])))
            a["groups"].clear()
            if len(_api.get_manifest(i)["groups"]) != n:
                bad.append("%d: not a fresh dict" % i)
        return bad == [], str(bad)

    def t11():
        bad = []
        for tid in (4, 99, 0, -1, True, False, "1", 2.0, None, [3]):
            try:
                _api.get_manifest(tid)
                bad.append("%r -> returned" % (tid,))
            except _api.EngineError as e:
                if e.code != "MANIFEST_UNKNOWN_TEMPLATE":
                    bad.append("%r -> %s" % (tid, e.code))
        return bad == [], str(bad[:4])

    def t12():
        out = []
        run_p07(lambda n, s, i: out.append((n, s, i)))
        bad = [n for n, s, i in out if s != "PASS"]
        return bad == [] and len(out) == 11, str(bad)

    check("P08-01 manifest registration (ids 1, 2, 3, 5)", t01)
    check("P08-02 T3 manifest = 14 interview steps", t02)
    check("P08-03 T1 core fields represented", t03)
    check("P08-04 T2 core fields represented", t04)
    check("P08-05 advanced settings are raw-json", t05)
    check("P08-06 saved/custom manifest derived from the saved data", t06)
    check("P08-07 every registered manifest valid", t07)
    check("P08-08 defaults match t3_cfg / t2_cfg", t08)
    check("P08-09 enums / ranges / defaults agree with the schemas", t09)
    check("P08-10 get_manifest covers ids 1, 2, 3, 5 (fresh dicts)", t10)
    check("P08-11 unknown ids raise MANIFEST_UNKNOWN_TEMPLATE", t11)
    check("P08-12 P07 T4 tests still pass", t12)
