"""mt.engine.manifest - template manifests (P07): a template described as DATA, so a GUI builds its form without asking questions.

FILE  manifests/<name>.json   (template id -> file: MANIFEST_FILES; Template 4 = template id 5 -> t4.json)
  {"manifest_version": 1, "template_id": 5, "key": "t4", "name_ar": "..", "name_en": "..",
   "groups": [{"id", "number", "label_ar", "label_en", "scope": "template" | "job", "gate": <path of a bool field> (optional),
               "fields": [{"path", "type", "label_ar", "label_en", "default", "min", "max", "options", "visibleIf"}]}]}
  scope "template": field paths are dotted keys relative to cfg[<key>] ('frame.color'); 'tiles[].cols' = a key of every item of a list module.
  scope "job": paths are relative to the whole job cfg ('video', 'captions[].srt').
  type: text | number | color | enum (needs options) | bool | media | font | time | list | trigger.   default: required (null = unset).
  min / max: number / time = value range, list = item count.   gate: while that bool field is false the other fields of the group are hidden.
  visibleIf: {"path": <field path, same scope>, "eq" | "ne" | "in": value(s)} or {"all": [..]} / {"any": [..]} (nesting <= 4).
validate_manifest(m) -> list[Issue] never raises.  load_manifest(template_id) -> dict (fresh every call), raises ManifestError."""
import json
import re
from pathlib import Path

from mt.engine.schema import Issue

MANIFEST_VERSION = 1
FIELD_TYPES = ("text", "number", "color", "enum", "bool", "media", "font", "time", "list", "trigger")
SCOPES = ("template", "job")
MANIFEST_DIR = Path(__file__).resolve().parents[2] / "manifests"
MANIFEST_FILES = {1: "t1.json", 2: "t2.json", 3: "t3.json", 5: "t4.json"}   # template_id -> manifest file (Template 4 is template id 5)
TRANSITIONS_FILE = "transitions.json"          # P39: shared catalogue, not tied to a template id
_PATH = re.compile(r"^[A-Za-z_]\w*(\[\])?(\.[A-Za-z_]\w*(\[\])?)*$")
_HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
_TOP_KEYS = ("manifest_version", "template_id", "key", "name_ar", "name_en", "groups")
_GROUP_KEYS = ("id", "number", "label_ar", "label_en", "scope", "gate", "fields")
_FIELD_KEYS = ("path", "type", "label_ar", "label_en", "default", "min", "max", "options", "visibleIf", "advanced")   # advanced: "raw-json"
_OPS = ("eq", "ne", "in")


class ManifestError(Exception):
    """Manifest failure: stable code (MANIFEST_UNKNOWN_TEMPLATE | MANIFEST_MISSING | MANIFEST_UNREADABLE | MANIFEST_INVALID),
    human message, JSON-friendly details dict."""

    def __init__(self, code, message, details=None):
        self.code, self.message, self.details = str(code), str(message), dict(details or {})
        super().__init__(self.code, self.message)


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)         # a bool is never a number here


def _txt(v):
    return isinstance(v, str) and bool(v.strip())


def manifest_fields(m):
    """Yield (group, field) for every dict field of every dict group (junk entries are skipped)."""
    groups = m.get("groups") if isinstance(m, dict) else None
    for g in groups if isinstance(groups, list) else []:
        fields = g.get("fields") if isinstance(g, dict) else None
        for f in fields if isinstance(fields, list) else []:
            if isinstance(f, dict):
                yield g, f


def validate_manifest(m):
    """-> list[Issue]: severity 'error' for anything a GUI could not build from, 'warning' for unknown keys. Never raises."""
    out = []

    def add(path, code, msg, sev="error"):
        out.append(Issue(path, code, msg, sev))
    try:
        _validate(m, add)
    except Exception as e:                                                 # pragma: no cover - defensive
        add("", "MANIFEST_INTERNAL", "validator failed: %s: %s" % (type(e).__name__, e))
    return out


def _validate(m, add):
    if not isinstance(m, dict):
        add("", "MANIFEST_NOT_OBJECT", "the manifest must be a JSON object")
        return
    v = m.get("manifest_version")
    if isinstance(v, bool) or v != MANIFEST_VERSION:
        add("manifest_version", "MANIFEST_VERSION", "manifest_version must be %d" % MANIFEST_VERSION)
    tid = m.get("template_id")
    if isinstance(tid, bool) or not isinstance(tid, int):
        add("template_id", "WRONG_TYPE", "template_id must be an integer")
    for k in ("key", "name_ar", "name_en"):
        if not _txt(m.get(k)):
            add(k, "MISSING_KEY", "%s must be a non-empty string" % k)
    for k in m:
        if k not in _TOP_KEYS:
            add(k, "UNKNOWN_KEY", "unknown manifest key %r" % k, "warning")
    groups = m.get("groups")
    if not isinstance(groups, list) or not groups:
        add("groups", "MISSING_KEY", "groups must be a non-empty list")
        return
    known = {}
    for g, f in manifest_fields(m):
        if g.get("scope") in SCOPES and isinstance(f.get("path"), str):
            known.setdefault((g["scope"], f["path"]), f)
    ids, nums = set(), set()
    for gi, g in enumerate(groups):
        gp = "groups[%d]" % gi
        if not isinstance(g, dict):
            add(gp, "WRONG_TYPE", "a group must be an object")
            continue
        if not _txt(g.get("id")):
            add(gp + ".id", "MISSING_KEY", "group %d: id must be a non-empty string" % gi)
        elif g["id"] in ids:
            add(gp + ".id", "DUPLICATE_ID", "group id %r is used twice" % g["id"])
        else:
            ids.add(g["id"])
        n = g.get("number")
        if isinstance(n, bool) or not isinstance(n, int) or n < 1:
            add(gp + ".number", "WRONG_TYPE", "group %d: number must be an integer >= 1" % gi)
        elif n in nums:
            add(gp + ".number", "DUPLICATE_ID", "group number %d is used twice" % n)
        else:
            nums.add(n)
        for k in ("label_ar", "label_en"):
            if not _txt(g.get(k)):
                add(gp + "." + k, "LABEL_MISSING", "group %r: %s is missing or empty" % (g.get("id"), k))
        for k in g:
            if k not in _GROUP_KEYS:
                add(gp + "." + k, "UNKNOWN_KEY", "unknown group key %r" % k, "warning")
        scope, fields = g.get("scope"), g.get("fields")
        if scope not in SCOPES:
            add(gp + ".scope", "UNKNOWN_ENUM", "group %r: scope must be one of %s" % (g.get("id"), "/".join(SCOPES)))
        if not isinstance(fields, list) or not fields:
            add(gp + ".fields", "MISSING_KEY", "group %r needs at least one field" % g.get("id"))
            continue
        for fi, f in enumerate(fields):
            if isinstance(f, dict):
                _field(f, "%s.fields[%d]" % (gp, fi), scope, known, add)
            else:
                add("%s.fields[%d]" % (gp, fi), "WRONG_TYPE", "a field must be an object")
        gate = g.get("gate")
        if gate is not None:
            gf = known.get((scope, gate))
            if gf is None or gf.get("type") != "bool" or not any(gf is x for x in fields):
                add(gp + ".gate", "INVALID_VALUE", "group %r: gate %r must be the path of a bool field of the same group" % (g.get("id"), gate))


def _field(f, p, scope, known, add):
    path, ty = f.get("path"), f.get("type")
    name = repr(path) if isinstance(path, str) else p
    if not isinstance(path, str) or not _PATH.match(path):
        add(p + ".path", "INVALID_PATH", "field %s: path must be a dotted key path such as 'frame.color' or 'tiles[].cols'" % name)
    elif known.get((scope, path)) is not f:
        add(p + ".path", "DUPLICATE_PATH", "field %s: the path is declared twice in scope %r" % (name, scope))
    if ty not in FIELD_TYPES:
        add(p + ".type", "UNKNOWN_TYPE", "field %s: type %r is not one of %s" % (name, ty, ", ".join(FIELD_TYPES)))
    for k in ("label_ar", "label_en"):
        if not _txt(f.get(k)):
            add(p + "." + k, "LABEL_MISSING", "field %s: %s is missing or empty" % (name, k))
    for k in f:
        if k not in _FIELD_KEYS:
            add(p + "." + k, "UNKNOWN_KEY", "field %s: unknown key %r" % (name, k), "warning")
    lo, hi = f.get("min"), f.get("max")
    for k in ("min", "max"):
        if k in f and (not _num(f[k]) or ty not in ("number", "time", "list")):
            add(p + "." + k, "INVALID_VALUE", "field %s: %s must be a number and only exists on number / time / list fields" % (name, k))
    if _num(lo) and _num(hi) and lo > hi:
        add(p, "INVALID_RANGE", "field %s: min %r is larger than max %r" % (name, lo, hi))
    opts = f.get("options")
    if ty == "enum":
        if not (isinstance(opts, list) and opts and all(isinstance(o, str) and o for o in opts) and len(set(opts)) == len(opts)):
            add(p + ".options", "INVALID_VALUE", "field %s: an enum needs options = a non-empty list of unique strings" % name)
    elif "options" in f:
        add(p + ".options", "INVALID_VALUE", "field %s: options only exist on enum fields" % name)
    if "default" not in f:
        add(p + ".default", "MISSING_KEY", "field %s: default is required (null = unset)" % name)
    else:
        _default(f, p, name, add)
    if "visibleIf" in f:
        _cond(f["visibleIf"], p + ".visibleIf", scope, known, path, add, 0)
    if "advanced" in f and f["advanced"] != "raw-json":
        add(p + ".advanced", "INVALID_VALUE", "field %s: advanced must be 'raw-json'" % name)


def _default(f, p, name, add):
    ty, d, lo, hi, opts = f.get("type"), f["default"], f.get("min"), f.get("max"), f.get("options")
    if d is None:
        if ty == "bool":
            add(p + ".default", "WRONG_TYPE", "field %s: a bool default must be true or false" % name)
        return
    if ty == "enum":
        if not isinstance(d, str):
            add(p + ".default", "WRONG_TYPE", "field %s: an enum default must be a string" % name)
        elif isinstance(opts, list) and d not in opts:
            add(p + ".default", "UNKNOWN_ENUM", "field %s: default %r is not one of the options %s" % (name, d, opts))
        return
    ok = {"text": isinstance(d, str), "font": isinstance(d, str), "media": isinstance(d, str), "trigger": isinstance(d, str),
          "color": isinstance(d, str) and (d == "" or bool(_HEX.match(d))), "bool": isinstance(d, bool),
          "number": _num(d), "time": _num(d), "list": isinstance(d, list)}
    if ty in ok and not ok[ty]:
        add(p + ".default", "WRONG_TYPE", "field %s: default %r does not fit the type %s" % (name, d, ty))
    elif _num(d) and ((_num(lo) and d < lo) or (_num(hi) and d > hi)):
        add(p + ".default", "OUT_OF_RANGE", "field %s: default %r is outside min/max" % (name, d))
    elif ty == "list" and _num(hi) and len(d) > hi:
        add(p + ".default", "OUT_OF_RANGE", "field %s: default has more than %r items" % (name, hi))


def _cond(c, p, scope, known, self_path, add, depth):
    if depth > 4 or not isinstance(c, dict):
        add(p, "INVALID_CONDITION", "visibleIf must be an object (nesting <= 4)")
        return
    for comb in ("all", "any"):
        if comb in c:
            subs = c[comb]
            if len(c) != 1 or not isinstance(subs, list) or not subs:
                add(p, "INVALID_CONDITION", "'%s' must be the only key and hold a non-empty list" % comb)
                return
            for i, s in enumerate(subs):
                _cond(s, "%s.%s[%d]" % (p, comb, i), scope, known, self_path, add, depth + 1)
            return
    ops = [k for k in _OPS if k in c]
    if len(ops) != 1 or set(c) - {"path", ops[0]} or "path" not in c:
        add(p, "INVALID_CONDITION", "a condition needs 'path' and exactly one of eq / ne / in")
        return
    ref = c["path"]
    if not isinstance(ref, str) or (scope, ref) not in known:
        add(p + ".path", "UNKNOWN_REFERENCE", "visibleIf refers to %r, which is not a field path of this scope" % (ref,))
    elif ref == self_path:
        add(p + ".path", "SELF_REFERENCE", "a field cannot depend on itself (%r)" % ref)
    if ops[0] == "in" and not (isinstance(c["in"], list) and c["in"]):
        add(p + ".in", "INVALID_CONDITION", "'in' needs a non-empty list")


def load_manifest_file(path, template_id=None):
    """Read + validate one manifest file -> dict. Raises ManifestError (MANIFEST_MISSING | MANIFEST_UNREADABLE | MANIFEST_INVALID)."""
    path = Path(path)
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise ManifestError("MANIFEST_MISSING", "manifest file not found: %s" % path.name, {"path": str(path)}) from None
    except (OSError, ValueError) as e:
        raise ManifestError("MANIFEST_UNREADABLE", "cannot read %s: %s: %s" % (path.name, type(e).__name__, e), {"path": str(path)}) from None
    errs = [i for i in validate_manifest(raw) if i.severity == "error"]
    if template_id is not None and isinstance(raw, dict) and raw.get("template_id") != template_id:
        errs.append(Issue("template_id", "INVALID_VALUE", "%s describes template %r, not %r" % (path.name, raw.get("template_id"), template_id)))
    if errs:
        msg = "; ".join("%s: %s" % (i.path or "manifest", i.message) for i in errs[:3])
        raise ManifestError("MANIFEST_INVALID", "%s is not a valid manifest (%d problem(s)): %s" % (path.name, len(errs), msg),
                            {"path": str(path), "issues": [i._asdict() for i in errs]})
    return raw


def load_manifest(template_id):
    """The manifest of a built-in template id (5 = Template 4) as a fresh dict. An id without a manifest raises
    MANIFEST_UNKNOWN_TEMPLATE - it never falls back to another template's manifest."""
    if isinstance(template_id, bool) or not isinstance(template_id, int) or template_id not in MANIFEST_FILES:
        raise ManifestError("MANIFEST_UNKNOWN_TEMPLATE", "no manifest for template %r (available: %s)" % (template_id, sorted(MANIFEST_FILES)),
                            {"template_id": repr(template_id), "available": sorted(MANIFEST_FILES)})
    return load_manifest_file(MANIFEST_DIR / MANIFEST_FILES[template_id], template_id)


SAVED_NAMESPACES = {2: "t2", 3: "t3", 5: "t4"}      # template id -> namespace key inside a saved template (T1 has none)


def derive_saved_manifest(tpl):
    """Manifest DERIVED from one saved/custom template dict (templates/*.json as written by maybe_save_template). Never raises; every
    key is optional: no/invalid template_id -> 1 (T1 jobs have none), t3_style true -> 3. Job-scope fields: canvas, video_box.*,
    background / layers (raw-json) and the template's own namespace (raw-json, default null) when it has one."""
    tpl = tpl if isinstance(tpl, dict) else {}
    tid = 3 if tpl.get("t3_style") is True else tpl.get("template_id")
    if isinstance(tid, bool) or not isinstance(tid, int) or not 1 <= tid <= 5:
        tid = 1
    cv = tpl.get("canvas")
    canvas = list(cv) if isinstance(cv, list) and len(cv) == 2 and all(_num(x) and x > 0 for x in cv) else [1080, 1920]
    vb = tpl.get("video_box") if isinstance(tpl.get("video_box"), dict) else {}
    layers = tpl.get("layers")

    def fld(path, ty, ar, en, default, **kw):
        return dict(path=path, type=ty, label_ar=ar, label_en=en, default=default, **kw)
    fields = [fld("canvas", "list", "حجم الكانفاس", "Canvas size", canvas, min=2, max=2)]
    for k, ar, en in (("x", "الموضع الأفقي", "Left position"), ("y", "الموضع الرأسي", "Top position"),
                      ("w", "العرض", "Width"), ("h", "الارتفاع", "Height")):
        fields.append(fld("video_box." + k, "number", ar, en, vb.get(k) if _num(vb.get(k)) else None))
    fields.append(fld("video_box.mode", "enum", "احتواء الفيديو", "Video fit", vb.get("mode") if vb.get("mode") in ("fit", "fill") else None,
                      options=["fit", "fill"]))
    fields.append(fld("background", "text", "الخلفية", "Background", None, advanced="raw-json"))
    fields.append(fld("layers", "list", "طبقات القالب", "Template layers", list(layers) if isinstance(layers, list) else [],
                      advanced="raw-json"))
    groups = [{"id": "saved_base", "number": 1, "label_ar": "القالب المحفوظ", "label_en": "Saved template", "scope": "job", "fields": fields}]
    ns = SAVED_NAMESPACES.get(tid)
    if ns:
        groups.append({"id": "saved_ns", "number": 2, "label_ar": "إعدادات القالب", "label_en": "Template settings", "scope": "job",
                       "fields": [fld(ns, "text", "إعدادات القالب (JSON)", "Template settings (JSON)", None, advanced="raw-json")]})
    return {"manifest_version": MANIFEST_VERSION, "template_id": tid, "key": "saved", "name_ar": "قالب محفوظ",
            "name_en": "Saved template", "groups": groups}


def load_transitions():
    """P39: the shared transition catalogue (manifests/transitions.json) -> {"items": [...], "default_duration": float, ...}.
    Raises ManifestError (MANIFEST_MISSING | MANIFEST_UNREADABLE | MANIFEST_INVALID) when the file is missing or does not agree
    with mt.timeline.TRANSITIONS, so the data and the code cannot drift apart silently."""
    from mt.timeline import TRANSITIONS
    path = MANIFEST_DIR / TRANSITIONS_FILE
    if not path.is_file():
        raise ManifestError("MANIFEST_MISSING", "manifest file not found: %s" % path.name, {"path": str(path)})
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise ManifestError("MANIFEST_UNREADABLE", "cannot read %s: %s: %s" % (path.name, type(e).__name__, e),
                            {"path": str(path)}) from None
    errs = []
    if not isinstance(data, dict):
        errs.append("the catalogue must be a JSON object")
    else:
        if data.get("manifest_version") != MANIFEST_VERSION:
            errs.append("manifest_version must be %d" % MANIFEST_VERSION)
        if data.get("key") != "transitions":
            errs.append("key must be 'transitions'")
        items = data.get("items")
        if not isinstance(items, list) or not items:
            errs.append("items must be a non-empty list")
        else:
            ids = [i.get("id") for i in items if isinstance(i, dict)]
            if sorted(ids) != sorted(TRANSITIONS):
                errs.append("items must list exactly the transition ids in mt.timeline.TRANSITIONS (%d listed, %d known)"
                            % (len(ids), len(TRANSITIONS)))
            for i in items:
                if not isinstance(i, dict) or not i.get("label_en") or not i.get("label_ar"):
                    errs.append("every item needs an id, label_en and label_ar")
                    break
    if errs:
        raise ManifestError("MANIFEST_INVALID", "%s is not a valid transition catalogue: %s" % (path.name, "; ".join(errs)),
                            {"path": str(path), "errors": errs})
    return data
