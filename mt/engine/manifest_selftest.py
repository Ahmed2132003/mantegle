"""mt.engine.manifest_selftest - body of the P07 selftest (registered in mt/selftest.py): manifests/t4.json against the REAL T4
defaults (t4_cfg + the t4_*_cfg normalisers), against schema/t4.schema.json and against the manifest validator itself."""
import copy
import json
import re
import tempfile
from pathlib import Path

JOB_KEYS = ("video", "captions", "texts", "elements", "layers", "video_layers", "output")
LIST_MODULES = ("tiles", "cards", "scenes")


def t4_actual_defaults():
    """-> (t4 dict, {list module: its first normalised item}): what the T4 normalisers really produce for an empty config."""
    from mt.templates.t4.broll import t4_broll_cfg
    from mt.templates.t4.cards import t4_cards_cfg
    from mt.templates.t4.cfg import t4_cfg
    from mt.templates.t4.frame import t4_frame_cfg
    from mt.templates.t4.nameplate import t4_corner_list_cfg, t4_nameplate_cfg
    from mt.templates.t4.reframe import t4_reframe_cfg
    from mt.templates.t4.scenes import t4_scenes_cfg
    from mt.templates.t4.split import t4_split_cfg
    from mt.templates.t4.tiles import t4_tiles_cfg
    d = t4_cfg({})
    d.update(frame=t4_frame_cfg({}), nameplate=t4_nameplate_cfg({}), corner_list=t4_corner_list_cfg({}), split=t4_split_cfg({}),
             broll=t4_broll_cfg({}), reframe=t4_reframe_cfg({}))
    items = {"tiles": t4_tiles_cfg({"on": True, "groups": [{}]})[0], "cards": t4_cards_cfg({"on": True, "cards": [{}]})[0],
             "scenes": t4_scenes_cfg({"on": True, "scenes": [{}]})[0]}
    return d, items


def resolve(path, d, items):
    """Dotted manifest path -> (found, value). 'tiles[].cols' = key 'cols' of the normalised item of module 'tiles'."""
    segs = path.split(".")
    node = d
    if segs[0].endswith("[]"):
        node, segs = items.get(segs[0][:-2]), segs[1:]
    for s in segs:
        if not isinstance(node, dict) or s not in node:
            return False, None
        node = node[s]
    return True, node


def check_paths(m, d, items):
    """-> list of problems: template-scope paths that do not resolve, job-scope paths with an unknown root."""
    bad = []
    from mt.engine.manifest import manifest_fields
    for g, f in manifest_fields(m):
        p = f.get("path")
        if g.get("scope") == "job":
            if p.split(".")[0].replace("[]", "") not in JOB_KEYS:
                bad.append("%s (unknown job key)" % p)
        elif not resolve(p, d, items)[0]:
            bad.append("%s (not in the T4 defaults)" % p)
    return bad


def same(a, b):
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    if isinstance(a, str) and isinstance(b, str):
        return a.lower() == b.lower()                      # '#19D3FF' vs '#19d3ff' is the same colour
    return a == b


def strip_none(v):
    """null = unset = key absent (the schema has no null for most keys)."""
    if isinstance(v, dict):
        return {k: strip_none(x) for k, x in v.items() if x is not None}
    return [strip_none(x) for x in v] if isinstance(v, list) else v


def assemble(m):
    """Manifest template-scope defaults -> a t4 dict (list-module fields become one item)."""
    from mt.engine.manifest import manifest_fields
    t4, items = {}, {}
    for g, f in manifest_fields(m):
        if g.get("scope") != "template" or f.get("default") is None:
            continue
        segs = f["path"].split(".")
        node = t4
        if segs[0].endswith("[]"):
            node, segs = items.setdefault(segs[0][:-2], {}), segs[1:]
        for s in segs[:-1]:
            node = node.setdefault(s, {})
        node[segs[-1]] = copy.deepcopy(f["default"])
    for k, v in items.items():
        t4[k] = [v]
    return t4


def schema_node(schema, path):
    node = schema
    for seg in path.split("."):
        node = node.get("properties", {}).get(seg.replace("[]", "")) if isinstance(node, dict) else None
        if node is None:
            return None
        if seg.endswith("[]"):
            node = node.get("items")
    return node


def run_p07(rec):
    from mt.engine import api as _api
    from mt.engine import manifest as _mf
    from mt.engine import schema as _sc
    st = {}

    def check(name, fn):
        try:
            ok, info = fn()
            rec(name, "PASS" if ok else "FAIL", info)
        except BaseException as e:
            rec(name, "FAIL", repr(e))

    def mani():
        if "m" not in st:
            st["m"] = _mf.load_manifest(5)
        return st["m"]

    def t01():
        m = mani()
        return m["template_id"] == 5 and m["key"] == "t4" and _mf.validate_manifest(m) == [], "%d group(s)" % len(m["groups"])

    def t02():
        m = mani()
        nums = [g["number"] for g in m["groups"]]
        src = (Path(__import__("mt.templates.t4", fromlist=["x"]).__file__).parent / "flow.py").read_text(encoding="utf-8")
        flow = sorted({int(x) for x in re.findall(r"(?:_hdr|_g_module)\((\d+),", src)})
        return len(nums) == 13 and sorted(nums) == list(range(1, 14)) == flow, "manifest %s | flow.py %s" % (sorted(nums), flow)

    def t03():
        d, items = t4_actual_defaults()
        m = mani()
        bad = check_paths(m, d, items)
        for g, f in _mf.manifest_fields(m):
            if g["scope"] == "template":
                found, val = resolve(f["path"], d, items)
                if found and not same(f["default"], val):
                    bad.append("%s: manifest default %r != actual %r" % (f["path"], f["default"], val))
        return bad == [], str(bad[:6])

    def t04():
        m = mani()
        miss = [g["id"] for g in m["groups"] if not (g.get("label_ar", "").strip() and g.get("label_en", "").strip())]
        miss += [f["path"] for g, f in _mf.manifest_fields(m) if not (f.get("label_ar", "").strip() and f.get("label_en", "").strip())]
        arabic = [f["path"] for g, f in _mf.manifest_fields(m) if not re.search("[\u0600-\u06FF]", f.get("label_ar", ""))]
        return miss == [] and arabic == [], "missing %s | label_ar without Arabic letters %s" % (miss[:4], arabic[:4])

    def t05():
        m = mani()
        bad = [f["path"] for g, f in _mf.manifest_fields(m) if f.get("type") not in _mf.FIELD_TYPES]
        used = sorted({f["type"] for g, f in _mf.manifest_fields(m)})
        return bad == [] and len(_mf.FIELD_TYPES) == 10, "used: %s" % used

    def t06():
        iss = _mf.validate_manifest(mani())
        return iss == [], str(iss[:3])

    def t07():
        m, (d, items) = mani(), t4_actual_defaults()
        sch = json.loads((Path(_sc.SCHEMA_PATH).parent / "t4.schema.json").read_text(encoding="utf-8-sig"))
        mine = {"t4." + f["path"] for g, f in _mf.manifest_fields(m) if g["scope"] == "template"}
        real = dict(d)
        real.update({k: [v] for k, v in items.items()})
        base = {"canvas": [1080, 1920], "output": "o.mp4", "template_id": 5}
        found = []
        for label, t4 in (("manifest", assemble(m)), ("normalisers", strip_none(real))):
            for i in _sc.validate_job(dict(base, t4=t4)):
                if re.sub(r"\[\d+\]", "[]", i.path) in mine:
                    found.append("%s: %s %s" % (label, i.path, i.code))
        bad = []
        for g, f in _mf.manifest_fields(m):
            if g["scope"] != "template":
                continue
            n = schema_node(sch, f["path"])
            if n is None:
                continue
            if f["type"] == "enum" and "enum" in n and sorted(n["enum"]) != sorted(f["options"]):
                bad.append("%s: options %s != schema %s" % (f["path"], f["options"], n["enum"]))
            if isinstance(n.get("minimum"), (int, float)) and isinstance(f.get("min"), (int, float)) and f["min"] < n["minimum"]:
                bad.append("%s: min below schema minimum" % f["path"])
            if isinstance(n.get("maximum"), (int, float)) and isinstance(f.get("max"), (int, float)) and f["max"] > n["maximum"]:
                bad.append("%s: max above schema maximum" % f["path"])
        return found == [] and bad == [], str((found + bad)[:6])

    def t08():
        m, (d, items) = mani(), t4_actual_defaults()

        def fld(c, path):
            return next(f for g, f in _mf.manifest_fields(c) if f["path"] == path and g["scope"] == "template")

        def codes(c):
            return {i.code for i in _mf.validate_manifest(c) if i.severity == "error"}
        cases = [("LABEL_MISSING", lambda c: fld(c, "fit").pop("label_ar")), ("LABEL_MISSING", lambda c: fld(c, "fit").update(label_en="  ")),
                 ("INVALID_PATH", lambda c: fld(c, "fit").update(path="frame..x")), ("UNKNOWN_TYPE", lambda c: fld(c, "fit").update(type="slider")),
                 ("UNKNOWN_ENUM", lambda c: fld(c, "fit").update(default="nope")), ("WRONG_TYPE", lambda c: fld(c, "backdrop.strength").update(default=True)),
                 ("INVALID_RANGE", lambda c: fld(c, "backdrop.strength").update(min=9, max=2)),
                 ("OUT_OF_RANGE", lambda c: fld(c, "backdrop.strength").update(default=99)),
                 ("UNKNOWN_REFERENCE", lambda c: fld(c, "fit").update(visibleIf={"path": "nope.x", "eq": 1})),
                 ("INVALID_CONDITION", lambda c: fld(c, "fit").update(visibleIf={"path": "canvas_mode"})),
                 ("SELF_REFERENCE", lambda c: fld(c, "fit").update(visibleIf={"path": "fit", "eq": "fit"})),
                 ("MISSING_KEY", lambda c: fld(c, "fit").pop("default")), ("INVALID_VALUE", lambda c: fld(c, "fit").pop("options")),
                 ("INVALID_VALUE", lambda c: fld(c, "frame.text").update(options=["a"])),
                 ("INVALID_VALUE", lambda c: c["groups"][4].update(gate="frame.text")),
                 ("DUPLICATE_PATH", lambda c: fld(c, "frame.text").update(path="frame.color"))]
        miss = []
        for code, fn in cases:
            c = copy.deepcopy(m)
            fn(c)
            if code not in codes(c):
                miss.append(code)
        c = copy.deepcopy(m)
        fld(c, "frame.color").update(path="frame.nope")
        if not check_paths(c, d, items):
            miss.append("unresolved path not reported")
        if "MANIFEST_NOT_OBJECT" not in {i.code for i in _mf.validate_manifest(None)} or _mf.validate_manifest("x") == []:
            miss.append("non-object manifest")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            (td / "bad.json").write_text("{nope", encoding="utf-8")
            (td / "inv.json").write_text(json.dumps({"manifest_version": 1}), encoding="utf-8")
            (td / "ok.json").write_text(json.dumps(m), encoding="utf-8")
            for name, kw, want in (("nope.json", {}, "MANIFEST_MISSING"), ("bad.json", {}, "MANIFEST_UNREADABLE"),
                                   ("inv.json", {}, "MANIFEST_INVALID"), ("ok.json", {"template_id": 3}, "MANIFEST_INVALID")):
                try:
                    _mf.load_manifest_file(td / name, **kw)
                    miss.append(want + " not raised")
                except _mf.ManifestError as e:
                    if e.code != want:
                        miss.append("%s != %s" % (e.code, want))
            if _mf.load_manifest_file(td / "ok.json", 5)["key"] != "t4":
                miss.append("valid file rejected")
        return miss == [], str(miss)

    def t09():
        a, b = _api.get_manifest(5), _api.get_manifest(5)
        a["groups"].clear()
        return b["template_id"] == 5 and len(b["groups"]) == 13 and len(_api.get_manifest(5)["groups"]) == 13, ""

    def t10():
        bad = []
        for tid in (1, 2, 3, 4, 99, 0, -1, True, False, "5", 5.0, None, [5]):
            try:
                r = _api.get_manifest(tid)
                bad.append("%r -> returned %s" % (tid, r.get("key") if isinstance(r, dict) else r))
            except _api.EngineError as e:
                if e.code != "MANIFEST_UNKNOWN_TEMPLATE":
                    bad.append("%r -> %s" % (tid, e.code))
        return bad == [], str(bad[:4])

    def t11():
        ids = [t["id"] for t in _api.list_templates()]
        base = {"canvas": [1080, 1920], "output": "o.mp4"}
        errs = [i for i in _sc.validate_job(base) if i.severity == "error"]
        ok = (ids == sorted(ids) and 5 in ids and sorted(_sc.TEMPLATE_SCHEMAS) == [1, 2, 3, 5] and errs == []
              and _sc.TEMPLATE_SCHEMAS[5] == ("t4", "t4.schema.json") and _sc.template_status([]) == "ok"
              and _sc.validate_template_file(Path("no_such_template.json"))[0].code == "TEMPLATE_UNREADABLE")
        return ok, "ids %s" % ids

    check("P07-01 T4 manifest loads", t01)
    check("P07-02 exactly 13 interview groups (match flow.py)", t02)
    check("P07-03 every field path + default matches the real T4 defaults", t03)
    check("P07-04 every group and field has ar + en labels", t04)
    check("P07-05 all field types supported", t05)
    check("P07-06 manifest structure valid", t06)
    check("P07-07 defaults / enums / ranges agree with the T4 schema", t07)
    check("P07-08 invalid paths, labels, types, conditions rejected", t08)
    check("P07-09 api.get_manifest(5) returns the T4 manifest", t09)
    check("P07-10 unsupported template ids handled", t10)
    check("P07-11 existing API / schema behaviour unchanged", t11)
