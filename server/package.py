"""The .mtproj package (P51A): one zip that carries a project and its media, so a project can move between devices.

    project.json   {"format": "mtproj", "format_version": 1, "name", "version", "template", "cfg",
                    "assets": [{"name", "size", "sha256", "path"}]}
    media/<name>   the asset bytes, at the path the manifest names

Reading is deliberately strict about the format version and about paths: a package from a newer app is refused with a
message a person can act on, and a path that tries to escape the archive is refused rather than written.
"""
import hashlib
import json
import zipfile
from pathlib import Path

FORMAT = "mtproj"
FORMAT_VERSION = 1
DOC_NAME = "project.json"
MEDIA_PREFIX = "media/"


class PackageError(Exception):
    """A package that cannot be built or read, with a stable code and a readable message."""

    def __init__(self, code, message):
        self.code, self.message = str(code), str(message)
        super().__init__(self.code, self.message)

    def __str__(self):
        return self.message


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def build(path, name, version, template, cfg, media):
    """Write a package at `path`.

    `media` is a list of filesystem paths, or of (name, path) pairs when the file on disk is called something else than the
    name the project knows it by (a stored asset is `source.mp4`, the user's file was `clip.mp4`).
    """
    entries = []
    for item in media:
        if isinstance(item, (tuple, list)):
            entries.append((str(item[0]), Path(item[1])))
        else:
            entries.append((Path(item).name, Path(item)))
    assets = []
    for asset_name, item in entries:
        if not item.is_file():
            raise PackageError("MEDIA_MISSING", "the media file does not exist: %s" % item)
        assets.append({"name": asset_name, "size": item.stat().st_size, "sha256": sha256_of(item),
                       "path": MEDIA_PREFIX + asset_name})
    document = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "name": name,
        "version": int(version),
        "template": template,
        "cfg": cfg,
        "assets": assets,
    }
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(DOC_NAME, json.dumps(document, ensure_ascii=False, indent=1))
        for (_, item), asset in zip(entries, assets):
            archive.write(item, asset["path"])
    return document


def read(path, into=None):
    """Read a package. Returns (document, {asset name: path on disk}); with `into` the media is extracted there first."""
    source = Path(path)
    if not source.is_file():
        raise PackageError("PACKAGE_MISSING", "no package at %s" % source)
    try:
        archive = zipfile.ZipFile(source)
    except zipfile.BadZipFile as exc:
        raise PackageError("PACKAGE_UNREADABLE", "this is not a zip file: %s" % exc) from exc
    with archive:
        try:
            document = json.loads(archive.read(DOC_NAME).decode("utf-8"))
        except KeyError as exc:
            raise PackageError("PACKAGE_NO_DOCUMENT", "the package has no %s" % DOC_NAME) from exc
        except ValueError as exc:
            raise PackageError("PACKAGE_BAD_DOCUMENT", "%s is not valid JSON: %s" % (DOC_NAME, exc)) from exc
        _check_document(document)
        extracted = {}
        for asset in document["assets"]:
            member = asset.get("path") or (MEDIA_PREFIX + asset["name"])
            if not member.startswith(MEDIA_PREFIX) or ".." in member or member.startswith("/"):
                raise PackageError("PACKAGE_BAD_PATH", "the package names a media path outside media/: %s" % member)
            try:
                data = archive.read(member)
            except KeyError as exc:
                raise PackageError("PACKAGE_MISSING_MEDIA", "the package promises %s but does not carry it" % member) from exc
            digest = hashlib.sha256(data).hexdigest()
            if asset.get("sha256") and digest != asset["sha256"]:
                raise PackageError("PACKAGE_BAD_MEDIA",
                                   "%s does not match its checksum (%s != %s)" % (member, digest[:12], asset["sha256"][:12]))
            if into is not None:
                target = Path(into) / asset["name"]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                extracted[asset["name"]] = str(target)
        return document, extracted


def _check_document(document):
    if not isinstance(document, dict):
        raise PackageError("PACKAGE_BAD_DOCUMENT", "%s must be a JSON object" % DOC_NAME)
    if document.get("format") != FORMAT:
        raise PackageError("PACKAGE_WRONG_FORMAT", "this is not a %s package" % FORMAT)
    version = document.get("format_version")
    if version != FORMAT_VERSION:
        raise PackageError("PACKAGE_VERSION",
                           "the package uses format %s, this app reads %s" % (version, FORMAT_VERSION))
    if not isinstance(document.get("name"), str) or not document["name"].strip():
        raise PackageError("PACKAGE_BAD_DOCUMENT", "the package has no project name")
    assets = document.get("assets")
    if not isinstance(assets, list):
        raise PackageError("PACKAGE_BAD_DOCUMENT", "the package has no asset list")
    for asset in assets:
        if not isinstance(asset, dict) or not isinstance(asset.get("name"), str):
            raise PackageError("PACKAGE_BAD_DOCUMENT", "every asset needs a name")
