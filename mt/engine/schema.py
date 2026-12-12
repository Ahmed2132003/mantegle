"""mt.engine.schema - job validation and format migrations (P04).

validate_job(cfg) -> list[Issue]      never raises; junk input yields Issues
migrate(cfg) -> dict                  copy of cfg migrated to SCHEMA_VERSION (idempotent, caller dict untouched)
stamp(cfg) -> dict                    shallow copy with schema_version = SCHEMA_VERSION (used when a job is saved)
The JSON schema (schema/job.schema.json) is permissive: unknown keys are always accepted."""
import copy
import json
from pathlib import Path
from typing import NamedTuple

SCHEMA_VERSION = 1
REQUIRED_KEYS = ("canvas", "output")
SCHEMA_PATH = Path(__file__).resolve().parents[2] / "schema" / "job.schema.json"
MIGRATIONS = {}          # from_version -> fn(cfg) that edits cfg in place; migrate() bumps schema_version afterwards
_SCHEMA_CACHE = []
TEMPLATE_SCHEMAS = {1: (None, "t1.schema.json"), 2: ("t2", "t2.schema.json"),     # template_id -> (cfg key, schema file)
                    3: ("t3", "t3.schema.json"), 5: ("t4", "t4.schema.json")}     # key None: Template 1 uses the job itself
SAVED_TEMPLATE_SCHEMA = "saved_template.schema.json"
_FATAL_TEMPLATE_CODES = ("TEMPLATE_UNREADABLE", "TEMPLATE_NOT_OBJECT")
_TEMPLATE_CACHE = {}
_CODES = {"type": "WRONG_TYPE", "enum": "UNKNOWN_ENUM", "required": "MISSING_KEY", "minimum": "OUT_OF_RANGE",
          "maximum": "OUT_OF_RANGE", "exclusiveMinimum": "OUT_OF_RANGE", "exclusiveMaximum": "OUT_OF_RANGE"}


class Issue(NamedTuple):
    path: str            # "canvas", "captions[0].size", "" for the job as a whole
    code: str            # MISSING_KEY | WRONG_TYPE | INVALID_VALUE | FUTURE_SCHEMA_VERSION | JOB_NOT_OBJECT | ...
    message: str
    severity: str = "error"     # "error" | "warning"


def migration(from_version):
    """Register fn(cfg) as the step from_version -> from_version + 1."""
    def deco(fn):
        MIGRATIONS[from_version] = fn
        return fn
    return deco


@migration(0)
def _v0_to_v1(cfg):
    bg = cfg.get("background")
    if (cfg.get("template_id") == 3 and "t3" not in cfg
            and (bg.get("type") if isinstance(bg, dict) else None) != "t3"):
        cfg["template_id"] = 4      # jobs saved before S4 used id 3 for Custom; real Template 3 jobs carry cfg["t3"]


def _version(cfg):
    v = cfg.get("schema_version")
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0    # missing / junk = legacy


def migrate(cfg):
    """A migrated copy of cfg (non-dicts are returned as they are). A newer-than-supported schema_version is kept as it
    is (never downgraded): callers decide what to do with it."""
    if not isinstance(cfg, dict):
        return cfg
    out = copy.deepcopy(cfg)
    v = _version(out)
    while v < SCHEMA_VERSION:
        fn = MIGRATIONS.get(v)
        if fn:
            fn(out)
        v += 1
        out["schema_version"] = v
    return out


def stamp(cfg):
    """Shallow copy of a job dict with schema_version = SCHEMA_VERSION first (for saving)."""
    if not isinstance(cfg, dict):
        return cfg
    out = {"schema_version": SCHEMA_VERSION}
    out.update((k, v) for k, v in cfg.items() if k != "schema_version")
    return out


def _path(parts):
    out = ""
    for p in parts:
        out += f"[{p}]" if isinstance(p, int) else ("." if out else "") + str(p)
    return out


def _load_schema():
    if not _SCHEMA_CACHE:
        _SCHEMA_CACHE.append(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))
    return _SCHEMA_CACHE[0]


def _validate(cfg):
    if not isinstance(cfg, dict):
        return [Issue("", "JOB_NOT_OBJECT", f"a job must be a JSON object, got {type(cfg).__name__}")]
    issues = [Issue(k, "MISSING_KEY", f"required key '{k}' is missing") for k in REQUIRED_KEYS if k not in cfg]
    v = cfg.get("schema_version")
    if isinstance(v, int) and not isinstance(v, bool) and v > SCHEMA_VERSION:
        issues.append(Issue("schema_version", "FUTURE_SCHEMA_VERSION",
                            f"schema_version {v} is newer than the supported {SCHEMA_VERSION}"))
    try:
        import jsonschema
    except ImportError:
        return issues + [Issue("", "JSONSCHEMA_MISSING", "jsonschema is not installed: only the required keys were checked",
                               "warning")]
    try:
        validator = jsonschema.Draft7Validator(_load_schema())
    except (OSError, ValueError) as e:
        return issues + [Issue("", "SCHEMA_UNAVAILABLE", f"cannot load {SCHEMA_PATH.name}: {e}")]
    for err in sorted(validator.iter_errors(cfg), key=lambda e: _path(e.absolute_path)):
        if err.validator == "required":         # reported above as MISSING_KEY
            continue
        msg = err.message if len(err.message) <= 200 else err.message[:197] + "..."
        issues.append(Issue(_path(err.absolute_path), {"type": "WRONG_TYPE"}.get(err.validator, "INVALID_VALUE"), msg))
    issues = issues + _template_issues(cfg, jsonschema)
    seen = {i.path for i in issues}
    return issues + _edl_issues(cfg, seen) + _timeline_issues(cfg, seen)


def _validator(fname, jsonschema):
    if fname not in _TEMPLATE_CACHE:
        _TEMPLATE_CACHE[fname] = json.loads((SCHEMA_PATH.parent / fname).read_text(encoding="utf-8"))
    return jsonschema.Draft7Validator(_TEMPLATE_CACHE[fname])


def _warnings(validator, value, prefix=()):
    out = []
    for err in sorted(validator.iter_errors(value), key=lambda e: _path(e.absolute_path)):
        msg = err.message if len(err.message) <= 200 else err.message[:197] + "..."
        out.append(Issue(_path(prefix + tuple(err.absolute_path)), _CODES.get(err.validator, "INVALID_VALUE"), msg,
                         "warning"))
    return out


def _template_issues(cfg, jsonschema):
    """Template-specific issues: Template 1 job keys (template_id 1 or absent), cfg["t2"] / cfg["t3"] / cfg["t4"]
    (template_id 2 / 3 / 5). Always warnings: the normalisers accept every value (junk falls back to defaults), so a finding
    here never blocks a job. Codes: UNKNOWN_ENUM, OUT_OF_RANGE, WRONG_TYPE, MISSING_KEY, INVALID_VALUE, SCHEMA_UNAVAILABLE."""
    tid = cfg.get("template_id")
    if tid is None:
        tid = 1
    spec = TEMPLATE_SCHEMAS.get(tid) if isinstance(tid, int) and not isinstance(tid, bool) else None
    if spec is None:
        return []
    key, fname = spec
    sub = cfg.get("cards" if key is None else key)
    if sub is None:
        return []
    try:
        validator = _validator(fname, jsonschema)
    except (OSError, ValueError) as e:
        return [Issue(key or "", "SCHEMA_UNAVAILABLE", f"cannot load {fname}: {e}", "warning")]
    if key is None:
        return _warnings(validator, cfg)
    if not isinstance(sub, dict):
        return [Issue(key, "WRONG_TYPE", f"{key} must be an object, got {type(sub).__name__}", "warning")]
    return _warnings(validator, sub, (key,))


def _edl_issues(cfg, seen):
    """cfg["edl"] (P27) checks the JSON schema cannot express: missing keys, reversed / zero-length / overlapping ranges, bad
    speeds (rules: mt.edl). Errors. Absent / null edl = feature off = no issue; paths the schema already reported are skipped."""
    if cfg.get("edl") is None:
        return []
    from mt.edl import check_cfg
    out = []
    for p, code, msg in check_cfg(cfg["edl"]):
        full = "edl." + p
        if full not in seen:
            seen.add(full)
            out.append(Issue(full, code, msg))
    return out


def _timeline_issues(cfg, seen):
    """cfg["timeline"] (P37) checks the JSON schema cannot express: duplicate ids, unknown track kinds, reversed /
    too-short ranges, bad speeds and overlapping clips on a track (rules: mt.timeline). Errors. Absent / null timeline =
    the legacy single video = no issue; paths the schema already reported are skipped."""
    if cfg.get("timeline") is None:
        return []
    from mt.timeline import TimelineError, normalise
    try:
        normalise(cfg["timeline"])
    except TimelineError as e:
        path = "timeline" if e.code in ("BAD_TIMELINE", "BAD_VERSION", "BAD_TRACKS") else "timeline.tracks"
        if path in seen:
            return []
        return [Issue(path, e.code, str(e))]
    return []


def validate_job(cfg):
    """Issues found in a job dict ([] = valid). Never raises."""
    try:
        return _validate(cfg)
    except Exception as e:
        return [Issue("", "VALIDATOR_ERROR", f"the validator failed: {type(e).__name__}: {e}")]


def validate_saved_template(tpl):
    """Issues found in a saved template / style dict ([] = valid). All warnings. Never raises, never edits tpl."""
    try:
        if not isinstance(tpl, dict):
            return [Issue("", "TEMPLATE_NOT_OBJECT", f"a template must be a JSON object, got {type(tpl).__name__}",
                          "warning")]
        try:
            import jsonschema
        except ImportError:
            return [Issue("", "JSONSCHEMA_MISSING", "jsonschema is not installed: the template was not checked", "warning")]
        try:
            validator = _validator(SAVED_TEMPLATE_SCHEMA, jsonschema)
        except (OSError, ValueError) as e:
            return [Issue("", "SCHEMA_UNAVAILABLE", f"cannot load {SAVED_TEMPLATE_SCHEMA}: {e}", "warning")]
        return _warnings(validator, tpl) + _template_issues(tpl, jsonschema)
    except Exception as e:
        return [Issue("", "VALIDATOR_ERROR", f"the validator failed: {type(e).__name__}: {e}", "warning")]


def validate_template_file(path):
    """validate_saved_template() of a JSON file; a missing / unreadable / malformed file is TEMPLATE_UNREADABLE."""
    try:
        tpl = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except Exception as e:
        return [Issue("", "TEMPLATE_UNREADABLE", f"cannot read the template: {type(e).__name__}: {e}", "warning")]
    return validate_saved_template(tpl)


def template_status(issues):
    """'ok' | 'warning' | 'invalid' (unreadable or not an object) for a list of template issues."""
    if any(i.code in _FATAL_TEMPLATE_CODES or i.severity == "error" for i in issues):
        return "invalid"
    return "warning" if issues else "ok"
