"""mt.engine.packs_rpc_selftest - body of the P52B selftest (registered in mt/selftest.py).

The desktop panel does not touch packs.py: it goes through the sidecar's own handlers. This checks those handlers the way
the app calls them - brand_read, apply_brand, packs_list, packs_install, packs_export - including that a refused pack
leaves nothing behind and that an installed pack reads back with its licence.
"""
import json
import shutil
import tempfile
import zipfile
from pathlib import Path

from mt.engine.api import EngineError
from mt.rpc import server

MANIFESTS = Path(__file__).resolve().parents[2] / "manifests"


class FakeServer:
    """The handlers never use the server object; this stands in for it (as tools/mt_p16_rpc_check.py does)."""


def _call(method, params=None):
    return server.REGISTRY[method][0](FakeServer(), params or {})


def _code(method, params):
    try:
        _call(method, params)
    except EngineError as exc:
        return exc.code
    return None


def _brand(**overrides):
    document = {"format": "mtbrand", "format_version": 1, "name": "Ahmed", "role": "Developer",
                "tagline": "I build things", "colours": {"accent": "#123456"}, "fonts": {}}
    document.update(overrides)
    return document


def _manifest(name):
    return json.loads((MANIFESTS / name).read_text(encoding="utf-8"))


def run_p52b(rec):
    work = Path(tempfile.mkdtemp(prefix="p52b_"))
    from mt import ask
    keep = ask.TEMPLATES_DIR
    templates = work / "templates"
    templates.mkdir()
    ask.TEMPLATES_DIR = templates
    try:
        # ---- the four handlers exist and are advertised by hello
        methods = ("brand_read", "apply_brand", "packs_list", "packs_install", "packs_export", "packs_save_style")
        listed = [m for m in methods if m in server.REGISTRY]
        rec("P52B rpc: every brand and pack method is registered", "PASS" if len(listed) == len(methods) else "FAIL",
            "registered=%s" % listed)

        # ---- a brand kit file is read and validated through the handler
        kit = work / "ahmed.mtbrand"
        kit.write_text(json.dumps(_brand()), encoding="utf-8")
        read = _call("brand_read", {"path": str(kit)})
        rec("P52B rpc: brand_read returns the validated kit", "PASS" if read["brand"]["name"] == "Ahmed" else "FAIL",
            "name=%s path=%s" % (read["brand"].get("name"), read.get("path")))
        bad = work / "bad.mtbrand"
        bad.write_text(json.dumps(_brand(colours={"accent": "orange"})), encoding="utf-8")
        rec("P52B rpc: brand_read refuses a colour that is not hex",
            "PASS" if _code("brand_read", {"path": str(bad)}) == "BRAND_BAD_COLOUR" else "FAIL",
            "%s" % _code("brand_read", {"path": str(bad)}))

        # ---- applying a brand through the handler uses the job's own template, and reports what it could not place
        applied = _call("apply_brand", {"job": {"template": 3, "t3": {}}, "brand": str(kit)})
        accent = applied["job"].get("t3", {}).get("accent")
        ok = accent == "#123456" and applied["brand_path"] == str(kit)
        rec("P52B rpc: apply_brand puts a colour on the job and names the file it came from", "PASS" if ok else "FAIL",
            "accent=%s brand_path=%s" % (accent, applied.get("brand_path")))
        t4 = _call("apply_brand", {"job": {"template": 5, "t4": {}}, "brand": _brand()})
        paths = [(item["token"], item["path"]) for item in t4["applied"]]
        ok = ("name", "nameplate.name") in paths and "accent" in t4["skipped"]
        rec("P52B rpc: T4 reports the accent it has no field for", "PASS" if ok else "FAIL",
            "applied=%s skipped=%s" % (paths, t4["skipped"]))
        rec("P52B rpc: a brand that is not an object or a path is refused",
            "PASS" if _code("apply_brand", {"job": {"template": 1}, "brand": 7}) == "INVALID_ARGUMENT" else "FAIL",
            "%s" % _code("apply_brand", {"job": {"template": 1}, "brand": 7}))

        # ---- a pack is installed into a folder and reads back from packs_list with its licence
        source = work / "orange.mtpack"
        with zipfile.ZipFile(source, "w") as archive:
            archive.writestr("pack.json", json.dumps({"format": "mtpack", "format_version": 1, "name": "Orange Pack",
                                                      "version": 2, "license": "CC-BY-4.0", "notes": "warm",
                                                      "styles": [{"name": "Orange", "path": "styles/Orange.json"}],
                                                      "fonts": [], "images": []}))
            archive.writestr("styles/Orange.json", json.dumps({"name": "Orange", "template": 3, "cfg": {"accent": "#F56D1F"}}))
        into = work / "packs" / "orange"
        installed = _call("packs_install", {"path": str(source), "into": str(into)})
        ok = (installed["license"] == "CC-BY-4.0" and installed["version"] == 2
              and (into / "styles" / "Orange.json").is_file()
              and [s["name"] for s in installed["styles"]] == ["Orange"])
        rec("P52B rpc: packs_install extracts the styles and returns the licence", "PASS" if ok else "FAIL",
            "license=%s version=%s files=%s" % (installed.get("license"), installed.get("version"), installed.get("files")))
        listed_packs = _call("packs_list", {"dir": str(work / "packs")})["packs"]
        styles_back = listed_packs[0]["styles"] if listed_packs else []
        ok = (len(listed_packs) == 1 and listed_packs[0]["license"] == "CC-BY-4.0"
              and styles_back == [{"name": "Orange", "path": "styles/Orange.json"}])
        rec("P52B rpc: packs_list reads the installed pack back", "PASS" if ok else "FAIL",
            "packs=%s" % [(p["name"], p["license"], p["styles"]) for p in listed_packs])

        # ---- an installed style can be added to the gallery, through the same write save_template uses
        saved = _call("packs_save_style", {"pack_dir": str(into), "style": styles_back[0]["path"] if styles_back else ""})
        saved_file = Path(saved["path"])
        saved_body = json.loads(saved_file.read_text(encoding="utf-8")) if saved_file.is_file() else {}
        ok = (saved_file.parent == templates.resolve() and saved_file.name == "Orange.json"
              and saved_body.get("cfg") == {"accent": "#F56D1F"})
        rec("P52B rpc: packs_save_style puts an installed style in the gallery", "PASS" if ok else "FAIL",
            "path=%s cfg=%s" % (saved.get("path"), saved_body.get("cfg")))
        rec("P52B rpc: packs_save_style refuses a style outside the pack",
            "PASS" if _code("packs_save_style", {"pack_dir": str(into), "style": "../../etc/passwd"}) == "INVALID_ARGUMENT" else "FAIL",
            "%s" % _code("packs_save_style", {"pack_dir": str(into), "style": "../../etc/passwd"}))
        rec("P52B rpc: packs_list ignores a folder that holds no pack",
            "PASS" if _call("packs_list", {"dir": str(work / "nothing")})["packs"] == [] else "FAIL",
            "empty folder gives an empty list")

        # ---- a refused pack leaves nothing behind
        nolicence = work / "nolicence.mtpack"
        with zipfile.ZipFile(nolicence, "w") as archive:
            archive.writestr("pack.json", json.dumps({"format": "mtpack", "format_version": 1, "name": "x",
                                                      "styles": [{"name": "s", "path": "styles/s.json"}]}))
            archive.writestr("styles/s.json", json.dumps({"name": "s", "template": 3, "cfg": {}}))
        target = work / "packs" / "nolicence"
        code = _code("packs_install", {"path": str(nolicence), "into": str(target)})
        rec("P52B rpc: a pack without a licence is refused and nothing is written",
            "PASS" if code == "PACK_NO_LICENSE" and not target.exists() else "FAIL",
            "%s, target exists=%s" % (code, target.exists()))

        # ---- exporting goes through the saved-style folder, and needs a licence
        style = templates / "Orange.json"
        style.write_text(json.dumps({"name": "Orange", "template": 3, "cfg": {"accent": "#F56D1F"}}), encoding="utf-8")
        out = work / "exported.mtpack"
        exported = _call("packs_export", {"path": str(out), "name": "Mine", "styles": [str(style)],
                                         "license": "all rights reserved", "version": 1, "notes": "from the app"})
        with zipfile.ZipFile(out) as archive:
            document = json.loads(archive.read("pack.json").decode("utf-8"))
            carried = json.loads(archive.read("styles/Orange.json").decode("utf-8"))
        ok = (exported["path"] == str(out) and document["license"] == "all rights reserved"
              and carried["cfg"] == {"accent": "#F56D1F"})
        rec("P52B rpc: packs_export writes a pack from a saved style", "PASS" if ok else "FAIL",
            "license=%s styles=%s" % (document.get("license"), [s["name"] for s in document.get("styles") or []]))
        rec("P52B rpc: packs_export refuses an empty licence",
            "PASS" if _code("packs_export", {"path": str(work / "no.mtpack"), "name": "Mine",
                                             "styles": [str(style)], "license": "  "}) == "PACK_NO_LICENSE" else "FAIL",
            "%s" % _code("packs_export", {"path": str(work / "no.mtpack"), "name": "Mine",
                                          "styles": [str(style)], "license": "  "}))
        outside = work / "elsewhere.json"
        outside.write_text(json.dumps({"name": "x"}), encoding="utf-8")
        rec("P52B rpc: packs_export refuses a style outside the templates folder",
            "PASS" if _code("packs_export", {"path": str(work / "no2.mtpack"), "name": "Mine",
                                             "styles": [str(outside)], "license": "MIT"}) == "INVALID_ARGUMENT" else "FAIL",
            "%s" % _code("packs_export", {"path": str(work / "no2.mtpack"), "name": "Mine",
                                          "styles": [str(outside)], "license": "MIT"}))
    finally:
        ask.TEMPLATES_DIR = keep
        shutil.rmtree(work, ignore_errors=True)
