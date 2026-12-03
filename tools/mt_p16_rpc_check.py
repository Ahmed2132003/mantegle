"""P16 RPC check (plain python, no pytest): get_saved_template / save_template / list_fonts through the registered handlers.
Run from the repository root:  python tools/mt_p16_rpc_check.py      (exit code 0 = every check passed)"""
import contextlib
import io
import json
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mt import ask, common, fonts                          # noqa: E402
from mt.engine.api import EngineError                      # noqa: E402
from mt.engine.manifest import derive_saved_manifest       # noqa: E402
from mt.rpc import server                                  # noqa: E402

FAILS = []


def check(cond, label):
    print(("ok    " if cond else "FAIL  ") + label)
    if not cond:
        FAILS.append(label)


class FakeServer:
    """The handlers never use the server object; this stands in for it."""


def call(method, params=None):
    return server.REGISTRY[method][0](FakeServer(), params or {})


def code_of(method, params):
    try:
        call(method, params)
    except EngineError as e:
        return e.code
    return None


TPL = {"template_id": 2, "canvas": [1080, 1920], "video_box": {"x": 0, "y": 0, "w": 1080, "h": 600, "mode": "fit"},
       "background": {"type": "color"}, "layers": [], "t2": {"accent": "#ffffff"}}


def check_round_trip(tmp, tdir):
    r = call("save_template", {"name": "My Style!", "template": TPL})
    dest = Path(r["path"])
    check(dest.parent == tdir and dest.name == "My Style.json" and dest.is_file(), "save writes templates/<safe name>.json")
    check(json.loads(dest.read_text(encoding="utf-8")) == TPL, "the saved file holds the template")
    check(r["status"] in ("ok", "warning") and isinstance(r["issues"], list), "save returns status and issues")
    saved = [e for e in call("list_templates", {"include_saved": True})["templates"] if e.get("saved")]
    check(any(Path(e["path"]) == dest for e in saved), "list_templates lists the saved style")
    g = call("get_saved_template", {"path": r["path"]})
    check(g["template"] == TPL, "get_saved_template returns the template")
    check(g["manifest"] == derive_saved_manifest(TPL), "get_saved_template returns derive_saved_manifest(template)")
    check([x["id"] for x in g["manifest"]["groups"]] == ["saved_base", "saved_ns"], "saved manifest groups")
    check(isinstance(g["issues"], list), "get_saved_template returns issues")
    before = dest.read_bytes()
    check(code_of("save_template", {"name": "My Style!", "template": {"canvas": [1, 1]}}) == "TEMPLATE_EXISTS"
          and dest.read_bytes() == before, "an existing style is refused (TEMPLATE_EXISTS) and left untouched")
    check(code_of("save_template", {"name": "My Style!", "template": {}, "overwrite": False}) == "TEMPLATE_EXISTS",
          "overwrite=false is the same refusal")
    tpl2 = dict(TPL, canvas=[720, 1280])
    call("save_template", {"name": "My Style!", "template": tpl2, "overwrite": True})
    check(json.loads(dest.read_text(encoding="utf-8")) == tpl2, "overwrite=true replaces the file")
    check(not list(tdir.glob("*.tmp")), "no temporary file is left behind")
    w = call("save_template", {"name": "warn", "template": {"canvas": "nope"}})
    check((tdir / "warn.json").is_file() and w["status"] == "warning" and w["issues"], "warnings are reported and still saved")


def check_bad_arguments(tmp, tdir):
    check(code_of("save_template", {"name": "x", "template": [1]}) == "INVALID_ARGUMENT", "a non-object template is refused")
    check(code_of("save_template", {"name": "x", "template": "s"}) == "INVALID_ARGUMENT", "a string template is refused")
    check(code_of("save_template", {"template": {}}) == "INVALID_ARGUMENT", "a missing name is refused")
    check(code_of("save_template", {"name": "", "template": {}}) == "INVALID_ARGUMENT", "an empty name is refused")
    check(code_of("save_template", {"name": "x", "template": {}, "overwrite": "yes"}) == "INVALID_ARGUMENT",
          "a non-boolean overwrite is refused")
    check(not (tdir / "x.json").exists(), "refused saves write nothing")
    outside = tmp / "outside.json"
    outside.write_text("{}", encoding="utf-8")
    (tdir / "sub").mkdir()
    (tdir / "sub" / "n.json").write_text("{}", encoding="utf-8")
    (tdir / "notes.txt").write_text("{}", encoding="utf-8")
    bad = {"a file outside the folder": str(outside), "a '..' path": str(tdir / ".." / "outside.json"),
           "a relative path": "My Style.json", "a sub-folder file": str(tdir / "sub" / "n.json"),
           "a non-json file": str(tdir / "notes.txt"), "the folder itself": str(tdir)}
    for label, path in bad.items():
        check(code_of("get_saved_template", {"path": path}) == "INVALID_ARGUMENT", f"get_saved_template rejects {label}")
    try:
        (tdir / "link.json").symlink_to(outside)
    except (OSError, NotImplementedError):
        pass
    else:
        check(code_of("get_saved_template", {"path": str(tdir / "link.json")}) == "INVALID_ARGUMENT",
              "get_saved_template rejects a symlink that leaves the folder")
    check(code_of("get_saved_template", {}) == "INVALID_ARGUMENT", "get_saved_template needs a path")
    check(code_of("get_saved_template", {"path": str(tdir / "ghost.json")}) == "TEMPLATE_NOT_FOUND", "a missing file is TEMPLATE_NOT_FOUND")
    (tdir / "broken.json").write_text("{nope", encoding="utf-8")
    (tdir / "list.json").write_text("[1]", encoding="utf-8")
    check(code_of("get_saved_template", {"path": str(tdir / "broken.json")}) == "TEMPLATE_UNREADABLE", "bad JSON is TEMPLATE_UNREADABLE")
    check(code_of("get_saved_template", {"path": str(tdir / "list.json")}) == "TEMPLATE_UNREADABLE", "a non-object file is TEMPLATE_UNREADABLE")
    call("save_template", {"name": "../../evil", "template": {}})
    check((tdir / "evil.json").is_file() and not (tmp / "evil.json").exists() and not (tmp.parent / "evil.json").exists(),
          "path characters in a name never leave the templates folder")


def check_name_rule(tmp, tdir):
    """The RPC must name files exactly like the interactive mt.ask.maybe_save_template."""
    for n in ("My Style!", "../../evil", "  ", "\u0646\u0645\u0637 \u062c\u062f\u064a\u062f", "a/b\\c", "x.y-z_1 2", "!!!"):
        d1, d2 = tmp / "p1", tmp / "p2"
        for d in (d1, d2):
            shutil.rmtree(d, ignore_errors=True)
            d.mkdir()
        ask.TEMPLATES_DIR = d1
        ask.ask = lambda *a, _n=n, **k: _n
        with contextlib.redirect_stdout(io.StringIO()):
            ask.maybe_save_template({"k": 1})
        ask.TEMPLATES_DIR = d2
        call("save_template", {"name": n, "template": {"k": 1}})
        a, b = sorted(x.name for x in d1.iterdir()), sorted(x.name for x in d2.iterdir())
        same = a == b and all((d1 / x).read_bytes() == (d2 / x).read_bytes() for x in a)
        check(same, f"file name and bytes match maybe_save_template for {ascii(n)}")
    ask.TEMPLATES_DIR = tdir


def check_fonts(tmp):
    fdir = tmp / "fonts"
    (fdir / "sub").mkdir(parents=True)
    for rel in ("B.otf", "a.ttf", "sub/c.TTC", "readme.txt"):
        (fdir / rel).write_bytes(b"x")
    fonts.FONTS_DIR = fdir
    out = call("list_fonts")
    check(set(out) == {"fonts"} and isinstance(out["fonts"], list), "list_fonts returns {fonts: [...]}")
    check(all(set(f) == {"name", "file", "path"} and all(isinstance(v, str) for v in f.values()) for f in out["fonts"]),
          "every font is {name, file, path} (strings)")
    check(sorted(f["file"] for f in out["fonts"]) == ["B.otf", "a.ttf", "c.TTC"], "only font files are listed")
    check({f["name"] for f in out["fonts"]} == {"B", "a", "c"}, "name is the file stem")
    check([f["path"] for f in out["fonts"]] == [str(x) for x in fonts.list_local_fonts()], "same order as list_local_fonts")
    check(json.loads(json.dumps(out)) == out, "the result is plain JSON")
    fonts.FONTS_DIR = tmp / "no_fonts"
    check(call("list_fonts") == {"fonts": []}, "a missing fonts folder gives an empty list")


def main():
    tmp = Path(tempfile.mkdtemp(prefix="mt_p16_"))
    tdir = tmp / "templates"
    keep = (common.TEMPLATES_DIR, ask.TEMPLATES_DIR, fonts.FONTS_DIR, ask.ask)
    common.TEMPLATES_DIR = ask.TEMPLATES_DIR = tdir
    try:
        for m in ("get_saved_template", "save_template", "list_fonts"):
            check(m in server.REGISTRY, f"{m} is registered")
        check(all(m in call("hello")["methods"] for m in ("get_saved_template", "save_template", "list_fonts")),
              "hello lists the new methods")
        check_round_trip(tmp, tdir)
        check_bad_arguments(tmp, tdir)
        check_name_rule(tmp, tdir)
        check_fonts(tmp)
    finally:
        common.TEMPLATES_DIR, ask.TEMPLATES_DIR, fonts.FONTS_DIR, ask.ask = keep
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{'FAILED' if FAILS else 'PASSED'}: {len(FAILS)} failing check(s)")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
