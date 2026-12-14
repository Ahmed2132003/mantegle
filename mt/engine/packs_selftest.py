"""mt.engine.packs_selftest - body of the P52 selftest (registered in mt/selftest.py).

Three things the part exists for, checked against the repo's real manifests: a brand kit lands on the keys a template
really has, a pack survives a round trip with its fonts and images, and a pack cannot write outside itself.
"""
import json
import tempfile
import zipfile
from pathlib import Path

from mt.engine import packs

MANIFESTS = Path(__file__).resolve().parents[2] / "manifests"


def _manifest(name):
    return json.loads((MANIFESTS / name).read_text(encoding="utf-8"))


def _brand(**overrides):
    document = {"format": "mtbrand", "format_version": 1, "name": "Ahmed", "role": "Developer",
                "tagline": "I build things", "colours": {"accent": "#123456"}, "fonts": {}}
    document.update(overrides)
    return document


def run_p52(rec):
    work = Path(tempfile.mkdtemp(prefix="p52_"))

    # ---- a brand lands on the template's own keys, and leaves the job it was given alone
    job = {"template": 3, "t3": {"accent": "#000000"}}
    before = json.dumps(job, sort_keys=True)
    applied = packs.apply_brand_kit(job, _brand(), _manifest("t3.json"))
    accent = applied["job"]["t3"].get("accent")
    ok = accent == "#123456" and json.dumps(job, sort_keys=True) == before
    rec("P52 brand: a colour token reaches the template's accent key", "PASS" if ok else "FAIL",
        "accent=%s, caller's job untouched=%s" % (accent, json.dumps(job, sort_keys=True) == before))
    named = [item for item in applied["applied"] if item["token"] == "name"]
    rec("P52 brand: the person's name reaches a text field", "PASS" if named else "FAIL",
        "applied=%s skipped=%s" % (named, applied["skipped"]))

    # ---- a template without that token reports it instead of guessing
    t4 = packs.apply_brand_kit({"template": 5, "t4": {}}, _brand(), _manifest("t4.json"))
    roles = [item for item in t4["applied"] if item["token"] == "role"]
    ok = bool(roles) and roles[0]["path"] == "nameplate.role" and "accent" in t4["skipped"]
    rec("P52 brand: T4 takes name and role, and says which tokens it has no field for", "PASS" if ok else "FAIL",
        "applied=%s skipped=%s" % ([(i["token"], i["path"]) for i in t4["applied"]], t4["skipped"]))

    # ---- the engine-level entry point uses the job's own template
    from mt.engine.api import apply_brand
    via_api = apply_brand({"template": 3, "t3": {}}, _brand())
    ok = via_api["job"]["t3"].get("accent") == "#123456"
    rec("P52 brand: apply_brand picks the manifest from the job's template", "PASS" if ok else "FAIL",
        "accent=%s skipped=%s" % (via_api["job"].get("t3", {}).get("accent"), via_api["skipped"]))

    # ---- a bad brand kit is refused with a readable code
    try:
        packs.validate_brand_kit(_brand(colours={"accent": "orange"}))
        rec("P52 brand: a colour that is not hex is refused", "FAIL", "no error raised")
    except packs.PackError as exc:
        rec("P52 brand: a colour that is not hex is refused", "PASS" if exc.code == "BRAND_BAD_COLOUR" else "FAIL",
            "%s: %s" % (exc.code, exc.message))

    # ---- a pack round trip, with a font and an image
    font = work / "Cairo-Bold.ttf"
    font.write_bytes(b"font-bytes" * 10)
    image = work / "logo.png"
    image.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
    pack = work / "pack.mtpack"
    packs.export_pack(pack, "Ahmed pack", [{"name": "Orange", "template": 3, "cfg": {"accent": "#F56D1F"}}],
                      fonts=[font], images=[image], license="CC-BY-4.0")
    back = packs.read_pack(pack, into=work / "out")
    font_back = (work / "out" / "fonts" / "Cairo-Bold.ttf").read_bytes()
    image_back = (work / "out" / "images" / "logo.png").read_bytes()
    ok = (list(back["styles"]) == ["Orange"] and back["styles"]["Orange"]["cfg"]["accent"] == "#F56D1F"
          and font_back == font.read_bytes() and image_back == image.read_bytes()
          and back["document"]["license"] == "CC-BY-4.0")
    rec("P52 pack: styles, fonts and images survive a round trip", "PASS" if ok else "FAIL",
        "styles=%s files=%s" % (list(back["styles"]), sorted(back["files"])))

    # ---- zip slip: a member outside styles/, fonts/ or images/ is refused, and nothing is written
    evil = work / "evil.mtpack"
    with zipfile.ZipFile(evil, "w") as archive:
        archive.writestr("pack.json", json.dumps({"format": "mtpack", "format_version": 1, "name": "x", "license": "MIT",
                                                  "styles": [{"name": "s", "path": "../escape.json"}]}))
        archive.writestr("../escape.json", b"{}")
    target = work / "escape-out"
    try:
        packs.read_pack(evil, into=target)
        rec("P52 pack: zip slip is refused", "FAIL", "the escaping member was accepted")
    except packs.PackError as exc:
        wrote = (work / "escape.json").exists()
        rec("P52 pack: zip slip is refused", "PASS" if exc.code == "PACK_BAD_PATH" and not wrote else "FAIL",
            "%s, nothing written outside=%s" % (exc.code, not wrote))

    # ---- a pack without a licence is refused both ways
    try:
        packs.export_pack(work / "nolicence.mtpack", "x", [{"name": "s", "template": 3, "cfg": {}}], license="")
        rec("P52 pack: a pack without a licence is refused", "FAIL", "export accepted an empty licence")
    except packs.PackError as exc:
        rec("P52 pack: a pack without a licence is refused", "PASS" if exc.code == "PACK_NO_LICENSE" else "FAIL",
            "%s: %s" % (exc.code, exc.message))

    # ---- a newer format is refused with both numbers
    newer = work / "newer.mtpack"
    with zipfile.ZipFile(newer, "w") as archive:
        archive.writestr("pack.json", json.dumps({"format": "mtpack", "format_version": 9, "name": "x", "license": "MIT"}))
    try:
        packs.read_pack(newer)
        rec("P52 pack: a newer pack format is refused", "FAIL", "no error raised")
    except packs.PackError as exc:
        rec("P52 pack: a newer pack format is refused", "PASS" if exc.code == "PACK_VERSION" else "FAIL",
            "%s: %s" % (exc.code, exc.message))
