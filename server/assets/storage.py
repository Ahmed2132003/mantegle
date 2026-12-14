"""Where an asset's bytes live, and how a chunk is appended to them (P45A).

One file per asset at MEDIA_ROOT/assets/<asset id>/source<ext>. Chunks are appended in order; the offset the client sends
must equal the bytes already written, which is what makes an interrupted upload resumable instead of restartable.
"""
import hashlib
import os
import re
from pathlib import Path

from django.conf import settings

# Only a plain extension is kept from the client's file name: nothing else of it is ever used as a path.
_EXT = re.compile(r"^\.[A-Za-z0-9]{1,8}$")


def safe_ext(name):
    ext = Path(str(name)).suffix
    return ext.lower() if _EXT.match(ext) else ""


def asset_dir(asset):
    return Path(settings.MEDIA_ROOT) / "assets" / str(asset.id)


def asset_path(asset):
    return asset_dir(asset) / ("source" + safe_ext(asset.name))


def append_chunk(asset, offset, data):
    """Write `data` at `offset` and return the new byte count. The caller has already checked the offset."""
    path = asset_path(asset)
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = "r+b" if path.exists() else "wb"
    with open(path, mode) as fh:
        fh.seek(offset)
        fh.write(data)
        fh.truncate()  # a re-sent chunk replaces whatever was past it
    return offset + len(data)


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def remove(asset):
    """Delete the stored bytes (never the record). A missing file is not an error."""
    path = asset_path(asset)
    try:
        path.unlink()
    except FileNotFoundError:
        pass
    try:
        os.rmdir(asset_dir(asset))
    except OSError:
        pass
