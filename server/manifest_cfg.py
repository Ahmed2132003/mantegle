"""Checking a job's cfg against its template's manifest (P48B).

The manifest is the same document the app builds its form from, so this is the server's half of the same promise: if the
form showed a field, the server checks that field. It is pure Python over the manifest dict and never touches the engine,
so it answers in microseconds and works even when the engine cannot start.

Paths are the manifest's own: `video` and `captions[].srt` are job scope (relative to the whole cfg), `frame.color` is
template scope (relative to cfg[<manifest key>]), and `tiles[].cols` is a key of every item of a list module.
"""
import re

_HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
_TIME = re.compile(r"^\d+(:\d{1,2}){0,2}$")
_SEGMENT = re.compile(r"([A-Za-z_]\w*)(\[\])?")


def _issue(path, code, message, severity="error"):
    return {"path": path, "code": code, "message": message, "severity": severity}


def _parse_time(value):
    """Seconds for a number or an 'm:ss' / 'h:mm:ss' string, or None when it is not a time at all."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and _TIME.match(value.strip()):
        total = 0.0
        for part in value.strip().split(":"):
            total = total * 60 + float(part)
        return total
    return None


def walk(cfg, path):
    """(found, value) for a manifest path inside cfg. A path with `[]` visits every item of that list and returns the
    first value it finds, which is enough to type-check a field meant to have the same shape on every item."""
    return _walk(cfg, path.split("."))


def _walk(node, parts):
    if not parts:
        return True, node
    if not isinstance(node, dict):
        return False, None
    match = _SEGMENT.fullmatch(parts[0])
    if match is None:
        return False, None
    name, is_list = match.group(1), bool(match.group(2))
    if name not in node:
        return False, None
    value, rest = node[name], parts[1:]
    if not is_list:
        return _walk(value, rest)
    if not isinstance(value, list):
        return False, None
    for item in value:
        found, inner = _walk(item, rest)
        if found:
            return found, inner
    return False, None


def _check_field(field, value):
    """Issues for one present field value."""
    path = field.get("path") or ""
    kind = field.get("type")
    label = field.get("label_en") or field.get("label_ar") or path
    out = []
    if kind in ("text", "media", "font", "trigger"):
        if not isinstance(value, str):
            out.append(_issue(path, "WRONG_TYPE", "%s must be text" % label))
    elif kind == "color":
        if not isinstance(value, str) or not _HEX.match(value.strip()):
            out.append(_issue(path, "WRONG_TYPE", "%s must be a hex colour like #F56D1F" % label))
    elif kind == "enum":
        options = field.get("options") or []
        if not isinstance(value, str):
            out.append(_issue(path, "WRONG_TYPE", "%s must be text" % label))
        elif options and value not in options:
            out.append(_issue(path, "UNKNOWN_OPTION", "%s must be one of %s" % (label, ", ".join(map(str, options)))))
    elif kind == "bool":
        if not isinstance(value, bool):
            out.append(_issue(path, "WRONG_TYPE", "%s must be true or false" % label))
    elif kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            out.append(_issue(path, "WRONG_TYPE", "%s must be a number" % label))
        else:
            out.extend(_range(field, label, float(value)))
    elif kind == "time":
        seconds = _parse_time(value)
        if seconds is None:
            out.append(_issue(path, "WRONG_TYPE", "%s must be seconds or a time like 1:30" % label))
        else:
            out.extend(_range(field, label, seconds))
    elif kind == "list":
        if not isinstance(value, list):
            out.append(_issue(path, "WRONG_TYPE", "%s must be a list" % label))
        else:
            out.extend(_range(field, label, float(len(value)), unit="items"))
    return out


def _range(field, label, value, unit=None):
    out = []
    low, high = field.get("min"), field.get("max")
    if isinstance(low, (int, float)) and not isinstance(low, bool) and value < low:
        out.append(_issue(field.get("path", ""), "OUT_OF_RANGE",
                          "%s must be at least %s%s" % (label, low, (" " + unit) if unit else "")))
    if isinstance(high, (int, float)) and not isinstance(high, bool) and value > high:
        out.append(_issue(field.get("path", ""), "OUT_OF_RANGE",
                          "%s must be at most %s%s" % (label, high, (" " + unit) if unit else "")))
    return out


def issues(manifest, cfg):
    """Every problem the manifest can see in cfg. Never raises; an unknown key is a warning, a wrong value an error."""
    out = []
    if not isinstance(manifest, dict) or not isinstance(cfg, dict):
        return out
    key = manifest.get("key")
    groups = manifest.get("groups")
    if not isinstance(groups, list):
        return out
    base = cfg
    if isinstance(key, str) and key:
        inner = cfg.get(key)
        if inner is None:
            base = {}
        elif isinstance(inner, dict):
            base = inner
        else:
            out.append(_issue(key, "WRONG_TYPE", "%s must be a JSON object" % key))
            base = {}
    declared = set()
    for group in groups:
        if not isinstance(group, dict):
            continue
        scope = group.get("scope")
        for field in group.get("fields") or []:
            if not isinstance(field, dict) or not isinstance(field.get("path"), str):
                continue
            source = base if scope == "template" else cfg
            if scope == "template":
                declared.add(field["path"].split(".")[0].split("[")[0])
            found, value = walk(source, field["path"])
            if found:
                out.extend(_check_field(field, value))
    for name in base:
        if name not in declared:
            out.append(_issue(name, "UNKNOWN_FIELD",
                              "%r is not a field of this template's manifest" % name, "warning"))
    return out
