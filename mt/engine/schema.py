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
    return issues


def validate_job(cfg):
    """Issues found in a job dict ([] = valid). Never raises."""
    try:
        return _validate(cfg)
    except Exception as e:
        return [Issue("", "VALIDATOR_ERROR", f"the validator failed: {type(e).__name__}: {e}")]
