"""mt.engine.packs - brand kits and shareable template packs (P52).

A BRAND KIT is one small JSON file: who the person is (name, role, tagline), their colours, their fonts and a logo.
`apply_brand_kit` puts those through the template's own manifest, so a brand is applied to the keys a template actually has
rather than to a hard-coded list that goes stale the moment a template changes.

    {"format": "mtbrand", "format_version": 1, "name": "Ahmed", "role": "Developer",
     "tagline": "I build things", "colours": {"accent": "#F56D1F", "background": "#101820", "text": "#FFFFFF"},
     "fonts": {"heading": "Cairo-Bold.ttf", "body": "Cairo-Regular.ttf"}, "logo": "logo.png"}

A PACK is a zip of saved styles, fonts and images with a manifest, a version and a licence:

    pack.json            {"format": "mtpack", "format_version", "name", "version", "license", "styles": [...],
                          "fonts": [...], "images": [...], "notes"}
    styles/<name>.json   a saved template (the same files templates/*.json holds)
    fonts/<file>, images/<file>

Reading a pack is strict: the format version, the licence being present, every member living under styles/, fonts/ or
images/ (no absolute paths, no '..'), and every file the manifest promises being there.
"""
import json
import re
import zipfile
from pathlib import Path

BRAND_FORMAT = "mtbrand"
BRAND_VERSION = 1
PACK_FORMAT = "mtpack"
PACK_VERSION = 1
PACK_DOC = "pack.json"
PACK_DIRS = ("styles", "fonts", "images")

# Which manifest field a brand token belongs to: aliases are matched against every segment of the field's path.
COLOUR_ALIASES = {
    "accent": ("accent", "highlight", "primary"),
    "background": ("background", "bg", "backdrop"),
    "text": ("text", "fg", "foreground"),
}
FONT_ALIASES = {"heading": ("heading", "title", "name", "header"), "body": ("body", "text", "caption")}
TEXT_ALIASES = {"name": "name", "role": "role", "tagline": "tagline"}

_HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")


class PackError(Exception):
    """A brand kit or pack that cannot be used: stable code, message a person can act on."""

    def __init__(self, code, message):
        self.code, self.message = str(code), str(message)
        super().__init__(self.code, self.message)

    def __str__(self):
        return self.message


# ----------------------------------------------------------------------------------------------------------- brand kit
def validate_brand_kit(document):
    """-> the document. Raises PackError on anything a template could not use."""
    if not isinstance(document, dict):
        raise PackError("BRAND_NOT_OBJECT", "a brand kit must be a JSON object")
    if document.get("format") != BRAND_FORMAT:
        raise PackError("BRAND_WRONG_FORMAT", "this is not a %s file" % BRAND_FORMAT)
    if document.get("format_version") != BRAND_VERSION:
        raise PackError("BRAND_VERSION", "the brand kit uses format %s, this app reads %s"
                        % (document.get("format_version"), BRAND_VERSION))
    if not isinstance(document.get("name"), str) or not document["name"].strip():
        raise PackError("BRAND_NO_NAME", "the brand kit needs a name")
    colours = document.get("colours") or {}
    if not isinstance(colours, dict):
        raise PackError("BRAND_BAD_COLOURS", "colours must be an object of name -> hex value")
    for role, value in colours.items():
        if not isinstance(value, str) or not _HEX.match(value.strip()):
            raise PackError("BRAND_BAD_COLOUR", "%s must be a hex colour like #F56D1F" % role)
    fonts = document.get("fonts") or {}
    if not isinstance(fonts, dict):
        raise PackError("BRAND_BAD_FONTS", "fonts must be an object of role -> file name")
    return document


def load_brand_kit(path):
    """Read and validate a brand kit file."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise PackError("BRAND_MISSING", "no brand kit at %s" % path) from exc
    except ValueError as exc:
        raise PackError("BRAND_UNREADABLE", "%s is not valid JSON: %s" % (path, exc)) from exc
    return validate_brand_kit(document)


def _segments(path):
    return [part.split("[")[0] for part in path.split(".")]


def _matches(field_path, aliases):
    return any(alias in segment.lower() for segment in _segments(field_path) for alias in aliases)


def _set_path(into, path, value):
    """Set a dotted manifest path inside `into`, creating the objects on the way. A `[]` segment means a one-item list."""
    current = into
    parts = path.split(".")
    for index, part in enumerate(parts):
        last = index == len(parts) - 1
        is_list = part.endswith("[]")
        name = part[:-2] if is_list else part
        if last:
            current[name] = value
            return
        if is_list:
            existing = current.get(name)
            if not isinstance(existing, list) or not existing or not isinstance(existing[0], dict):
                existing = [{}]
                current[name] = existing
            current = existing[0]
        else:
            nxt = current.get(name)
            if not isinstance(nxt, dict):
                nxt = {}
                current[name] = nxt
            current = nxt


def apply_brand_kit(job, brand, manifest):
    """Put `brand` into `job`'s template keys, using the template's manifest to find them.

    -> {"job": <a new job dict>, "applied": [{"token","path","value","scope"}], "skipped": [token, ...]}

    The job is never edited in place. A token the template has no field for is reported in `skipped` rather than guessed at,
    so a brand applied to Template 1 and then Template 4 says exactly which parts of it landed.
    """
    brand = validate_brand_kit(brand)
    if not isinstance(manifest, dict):
        raise PackError("BRAND_NO_MANIFEST", "applying a brand needs the template's manifest")
    out = json.loads(json.dumps(job))
    key = manifest.get("key")
    fields = []
    for group in manifest.get("groups") or []:
        if not isinstance(group, dict):
            continue
        for field in group.get("fields") or []:
            if isinstance(field, dict) and isinstance(field.get("path"), str):
                fields.append((group.get("scope"), field))

    applied, skipped = [], []

    def place(token, value, kind, aliases):
        target = next(((scope, field) for scope, field in fields
                       if field.get("type") == kind and _matches(field["path"], aliases)), None)
        if target is None:
            skipped.append(token)
            return
        scope, field = target
        if scope == "template" and isinstance(key, str) and key:
            _set_path(out.setdefault(key, {}), field["path"], value)
        else:
            _set_path(out, field["path"], value)
        applied.append({"token": token, "path": field["path"], "value": value, "scope": scope or "job"})

    for token, value in (brand.get("colours") or {}).items():
        place(token, value, "color", COLOUR_ALIASES.get(token, (token,)))
    for token, value in (brand.get("fonts") or {}).items():
        place(token, value, "font", FONT_ALIASES.get(token, (token,)))
    for token, alias in TEXT_ALIASES.items():
        value = brand.get(token)
        if isinstance(value, str) and value.strip():
            place(token, value, "text", (alias,))

    return {"job": out, "applied": applied, "skipped": skipped}


# ---------------------------------------------------------------------------------------------------------------- packs
def export_pack(path, name, styles, *, fonts=(), images=(), license="", version=1, notes=""):
    """Write a pack. `styles` is a list of {"name", "template", "cfg"}; fonts and images are file paths."""
    if not str(license).strip():
        raise PackError("PACK_NO_LICENSE", "a pack needs a licence field (it can say 'all rights reserved')")
    if not styles:
        raise PackError("PACK_NO_STYLES", "a pack needs at least one style")
    document = {"format": PACK_FORMAT, "format_version": PACK_VERSION, "name": name, "version": int(version),
                "license": str(license), "notes": notes, "styles": [], "fonts": [], "images": []}
    files = []
    for style in styles:
        style_name = str(style.get("name") or "style")
        safe = re.sub(r"[^A-Za-z0-9._ -]", "_", style_name).strip() or "style"
        member = "styles/%s.json" % safe
        document["styles"].append({"name": style_name, "template": style.get("template"), "path": member})
        files.append((member, json.dumps({"name": style_name, "template": style.get("template"),
                                          "cfg": style.get("cfg") or {}}, ensure_ascii=False, indent=1).encode("utf-8")))
    for kind, items in (("fonts", fonts), ("images", images)):
        for item in items:
            source = Path(item)
            if not source.is_file():
                raise PackError("PACK_MISSING_FILE", "the pack names %s but it is not there" % source)
            member = "%s/%s" % (kind, source.name)
            document[kind].append({"name": source.name, "path": member})
            files.append((member, source.read_bytes()))
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(PACK_DOC, json.dumps(document, ensure_ascii=False, indent=1))
        for member, data in files:
            archive.writestr(member, data)
    return document


def _safe_member(member):
    """A pack member must live under one of PACK_DIRS: no absolute paths, no '..', no backslashes."""
    if not isinstance(member, str) or not member:
        raise PackError("PACK_BAD_PATH", "the pack names an empty member")
    normalised = member.replace("\\", "/")
    if normalised.startswith("/") or ".." in normalised.split("/"):
        raise PackError("PACK_BAD_PATH", "the pack names a member outside itself: %s" % member)
    if not any(normalised.startswith(directory + "/") for directory in PACK_DIRS):
        raise PackError("PACK_BAD_PATH", "the pack names %s, which is not under %s"
                        % (member, ", ".join(directory + "/" for directory in PACK_DIRS)))
    return normalised


def read_pack(path, into=None):
    """Validate a pack. -> {"document", "styles": {name: {"template","cfg"}}, "files": {member: extracted path or ""}}.

    With `into` every style, font and image is written under that folder, and only after the whole pack has passed."""
    source = Path(path)
    if not source.is_file():
        raise PackError("PACK_MISSING", "no pack at %s" % source)
    try:
        archive = zipfile.ZipFile(source)
    except zipfile.BadZipFile as exc:
        raise PackError("PACK_UNREADABLE", "this is not a zip file: %s" % exc) from exc
    with archive:
        try:
            document = json.loads(archive.read(PACK_DOC).decode("utf-8"))
        except KeyError as exc:
            raise PackError("PACK_NO_DOCUMENT", "the pack has no %s" % PACK_DOC) from exc
        except ValueError as exc:
            raise PackError("PACK_BAD_DOCUMENT", "%s is not valid JSON: %s" % (PACK_DOC, exc)) from exc
        if not isinstance(document, dict):
            raise PackError("PACK_BAD_DOCUMENT", "%s must be a JSON object" % PACK_DOC)
        if document.get("format") != PACK_FORMAT:
            raise PackError("PACK_WRONG_FORMAT", "this is not a %s pack" % PACK_FORMAT)
        if document.get("format_version") != PACK_VERSION:
            raise PackError("PACK_VERSION", "the pack uses format %s, this app reads %s"
                            % (document.get("format_version"), PACK_VERSION))
        if not str(document.get("license") or "").strip():
            raise PackError("PACK_NO_LICENSE", "the pack has no licence field, so it is not safe to install")
        styles = {}
        files = {}
        writes = [(PACK_DOC, archive.read(PACK_DOC))]       # an installed pack keeps its manifest, so packs_list can read it
        for entry in document.get("styles") or []:
            if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
                raise PackError("PACK_BAD_DOCUMENT", "every style needs a path")
            member = _safe_member(entry["path"])
            try:
                data = archive.read(member)
            except KeyError as exc:
                raise PackError("PACK_MISSING_FILE", "the pack promises %s but does not carry it" % member) from exc
            try:
                style = json.loads(data.decode("utf-8"))
            except ValueError as exc:
                raise PackError("PACK_BAD_DOCUMENT", "%s is not valid JSON: %s" % (member, exc)) from exc
            styles[str(entry.get("name") or Path(member).stem)] = {
                "template": style.get("template", entry.get("template")),
                "cfg": style.get("cfg") or {},
            }
            files[member] = ""
            writes.append((member, data))
        for kind in ("fonts", "images"):
            for entry in document.get(kind) or []:
                if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
                    raise PackError("PACK_BAD_DOCUMENT", "every %s entry needs a path" % kind[:-1])
                member = _safe_member(entry["path"])
                try:
                    data = archive.read(member)
                except KeyError as exc:
                    raise PackError("PACK_MISSING_FILE", "the pack promises %s but does not carry it" % member) from exc
                files[member] = ""
                writes.append((member, data))
    # Everything above is a check; only a pack that passed all of them is written, and then all of it at once.
    if into is not None:
        base = Path(into)
        for member, data in writes:
            target = base / member
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            if member in files:
                files[member] = str(target)
    return {"document": document, "styles": styles, "files": files}
