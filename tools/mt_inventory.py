#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""mt_inventory.py - AST inventory of the Mantegle repo (stdlib only, Python 3.9+ for ast.unparse).

  python tools/mt_inventory.py                    scan the repo, write docs/INPUT_SITES.md and docs/DEBT.md
  python tools/mt_inventory.py --root DIR --docs DIR --strict   (--strict: exit 1 when a file cannot be parsed)
  python tools/mt_inventory.py --selftest         built-in checks on synthetic sources

Output is deterministic (sorted, no timestamps). Unparseable files are listed in the docs, never skipped silently.
This file is excluded from its own scan.
"""
import argparse
import ast
import os
import re
import sys
import tempfile
from collections import Counter
from pathlib import Path

SELF = "tools/mt_inventory.py"
INPUT_NAMES = ("input", "ask", "yn")
SKIP_DIRS = {".git", "__pycache__", "node_modules", ".venv", "venv", "build", "dist", ".dart_tool",
             "handoff", ".idea", ".vscode", ".pytest_cache"}
SKIP_PREFIX = ("selftest_golden",)
SCRIPT_EXTS = (".ps1", ".bat", ".cmd")
ID_RE = re.compile(r"(^|_)template_id($|_)|^(id|tid)$")
ID_KEYS = {"id", "template_id"}
OPS = {ast.Eq: "==", ast.NotEq: "!=", ast.In: "in", ast.NotIn: "not in", ast.Is: "is", ast.IsNot: "is not"}
WIN_ATTRS = {("os", "name"): "os-check", ("sys", "platform"): "os-check", ("platform", "system"): "os-check",
             ("os", "startfile"): "platform-api", ("ctypes", "windll"): "platform-api",
             ("subprocess", "CREATE_NO_WINDOW"): "platform-api", ("subprocess", "CREATE_NEW_CONSOLE"): "platform-api",
             ("subprocess", "STARTUPINFO"): "platform-api", ("os", "sep"): "path-separator",
             ("os", "altsep"): "path-separator", ("os", "pathsep"): "path-separator"}
WIN_IMPORTS = {"msvcrt", "winreg", "_winreg", "_winapi", "winsound"}
WINPATH = re.compile(r"[A-Za-z]:\\|[A-Za-z0-9_.-]{2,}\\[A-Za-z0-9_.]{2,}")
WINTEXT = re.compile(r"powershell|winget|cmd\.exe|\.ps1\b|%[A-Za-z_]+%|\.exe\b", re.I)
DIST = {"PIL": "Pillow", "bidi": "python-bidi", "arabic_reshaper": "arabic-reshaper", "fontTools": "fonttools",
        "yaml": "PyYAML", "cv2": "opencv-python"}
STD_FALLBACK = frozenset(
    "__future__ abc argparse ast asyncio base64 collections concurrent contextlib copy csv ctypes dataclasses datetime "
    "decimal difflib enum fractions functools glob hashlib heapq html http importlib inspect io itertools json logging "
    "math multiprocessing operator os pathlib pickle platform queue random re shlex shutil signal socket sqlite3 string "
    "struct subprocess sys tempfile textwrap threading time traceback types typing unicodedata unittest urllib uuid "
    "warnings weakref xml zipfile zlib".split())
STD = getattr(sys, "stdlib_module_names", None) or STD_FALLBACK


def _txt(node, n=100):
    try:
        s = " ".join(ast.unparse(node).split())
    except Exception:
        s = "?"
    return s if len(s) <= n else s[:n - 3] + "..."


def _mentions_id(n):
    for x in ast.walk(n):
        if isinstance(x, ast.Name) and ID_RE.search(x.id):
            return True
        if isinstance(x, ast.Attribute) and ID_RE.search(x.attr):
            return True
        if isinstance(x, ast.Constant) and isinstance(x.value, str) and x.value in ID_KEYS:
            return True
    return False


def _is_two(n):
    if isinstance(n, ast.Constant):
        return type(n.value) is int and n.value == 2
    if isinstance(n, (ast.Tuple, ast.List, ast.Set)):
        return any(_is_two(e) for e in n.elts)
    return False


class _Scan(ast.NodeVisitor):
    def __init__(self, rel, lines, aliases, docs):
        self.rel, self.lines, self.aliases, self.docs = rel, lines, aliases, docs
        self.stack, self.inputs, self.t2, self.win, self.imports = [], [], [], [], []

    def _scope(self):
        return ".".join(self.stack) or "<module>"

    def _line(self, ln):
        s = self.lines[ln - 1].strip() if 0 < ln <= len(self.lines) else ""
        return s if len(s) <= 100 else s[:97] + "..."

    def _w(self, cat, ln, text):
        self.win.append({"file": self.rel, "line": ln, "cat": cat, "scope": self._scope(), "text": text})

    def _enter(self, node):
        self.stack.append(node.name)
        self.generic_visit(node)
        self.stack.pop()

    visit_FunctionDef = visit_AsyncFunctionDef = visit_ClassDef = _enter

    def _imp(self, mod, ln):
        top = mod.split(".")[0]
        self.imports.append(top)
        if top in WIN_IMPORTS:
            self._w("windows-import", ln, self._line(ln))

    def visit_Import(self, node):
        for a in node.names:
            self._imp(a.name, node.lineno)

    def visit_ImportFrom(self, node):
        if node.level == 0 and node.module:
            self._imp(node.module, node.lineno)

    def visit_Call(self, node):
        f, name = node.func, None
        if isinstance(f, ast.Name):
            base = self.aliases.get(f.id, f.id)
            if base in INPUT_NAMES:
                name = base if base == f.id else base + " (alias " + f.id + ")"
        elif isinstance(f, ast.Attribute) and f.attr in INPUT_NAMES:
            name = f.attr + " (method)"
        if name:
            self.inputs.append({"file": self.rel, "line": node.lineno, "call": name, "scope": self._scope(),
                                "prompt": _txt(node.args[0]) if node.args else ""})
        for kw in node.keywords:
            if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                self._w("shell-call", node.lineno, self._line(node.lineno))
        self.generic_visit(node)

    def visit_Compare(self, node):
        ops = [node.left] + list(node.comparators)
        if any(type(o) in OPS for o in node.ops):
            twos = [o for o in ops if _is_two(o)]
            rest = [o for o in ops if not _is_two(o)]
            if twos and any(_mentions_id(o) for o in rest):
                self.t2.append({"file": self.rel, "line": node.lineno, "scope": self._scope(),
                                "op": "/".join(OPS.get(type(o), "?") for o in node.ops), "text": _txt(node)})
        self.generic_visit(node)

    def visit_Attribute(self, node):
        if isinstance(node.value, ast.Name):
            cat = WIN_ATTRS.get((node.value.id, node.attr))
            if cat:
                self._w(cat, node.lineno, self._line(node.lineno))
        self.generic_visit(node)

    def visit_Constant(self, node):
        s = node.value
        if not isinstance(s, str):
            return
        doc = id(node) in self.docs
        if not doc and (s == "\\" or WINPATH.search(s)):
            self._w("backslash-path", node.lineno, _txt(node))
        m = WINTEXT.search(s)
        if m:
            k = s[:m.start()].count("\n")
            line = s.splitlines()[k].strip() if s.splitlines() else s
            self._w("tooling-text (docstring)" if doc else "tooling-string", node.lineno + k,
                    line if len(line) <= 100 else line[:97] + "...")


def scan_source(src, rel):
    """Scan one source text. Raises SyntaxError / ValueError when it cannot be parsed."""
    tree = ast.parse(src, filename=rel)
    aliases, docs = {}, set()
    for n in ast.walk(tree):
        if isinstance(n, ast.ImportFrom):
            for a in n.names:
                if a.name in INPUT_NAMES and a.asname:
                    aliases[a.asname] = a.name
        if isinstance(n, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.body:
            b = n.body[0]
            if isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant) and isinstance(b.value.value, str):
                docs.add(id(b.value))
    v = _Scan(rel, src.splitlines(), aliases, docs)
    v.visit(tree)
    return {"inputs": v.inputs, "t2": v.t2, "win": v.win, "imports": v.imports}


def _walk(root):
    for d, dirs, files in os.walk(root):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith(SKIP_PREFIX)
                         and not x.endswith(".egg-info"))
        for f in sorted(files):
            if f.endswith((".py",) + SCRIPT_EXTS):
                p = Path(d) / f
                yield p.relative_to(root).as_posix(), p


def scan_repo(root):
    root = Path(root).resolve()
    local = {p.stem for p in root.glob("*.py")} | {p.name for p in root.iterdir() if p.is_dir()}
    res = {"files": 0, "inputs": [], "t2": [], "win": [], "imports": {}, "errors": [], "scripts": []}
    for rel, p in _walk(root):
        if rel.endswith(SCRIPT_EXTS):
            res["scripts"].append(rel)
            continue
        if rel == SELF:
            continue
        res["files"] += 1
        try:
            r = scan_source(p.read_bytes().decode("utf-8-sig"), rel)
        except (SyntaxError, ValueError, UnicodeDecodeError) as e:
            res["errors"].append((rel, getattr(e, "lineno", None) or 0, type(e).__name__ + ": " + str(e).splitlines()[0]))
            continue
        for k in ("inputs", "t2", "win"):
            res[k] += r[k]
        for top in r["imports"]:
            if top not in STD and top not in local:
                res["imports"].setdefault(top, set()).add(rel)
    for k in ("inputs", "t2", "win"):
        seen, out = set(), []
        for x in sorted(res[k], key=lambda d: (d["file"], d["line"], str(sorted(d.items())))):
            key = tuple(sorted(x.items()))
            if key not in seen:
                seen.add(key)
                out.append(x)
        res[k] = out
    return res


def _c(s):
    return str(s).replace("|", "\\|").replace("\n", " ")


def _code(s):
    return "`" + _c(str(s).replace("`", "'")) + "`" if s else ""


def _tbl(head, rows):
    out = ["| " + " | ".join(head) + " |", "| " + " | ".join("---" for _ in head) + " |"]
    return out + ["| " + " | ".join(_c(x) if i == 0 else str(x) for i, x in enumerate(r)) + " |" for r in rows]


def _errors(res):
    if not res["errors"]:
        return ["## Parse errors", "", "None."]
    return ["## Parse errors", "", "These files could NOT be scanned:", ""] + \
        _tbl(["File", "Line", "Error"], [(f, ln, _code(m)) for f, ln, m in res["errors"]])


def render_input_sites(res):
    L = ["# Input sites", "", "Generated by `tools/mt_inventory.py` (AST scan). Do not edit by hand.", "",
         "Every call to `input()`, `ask()` or `yn()` (plain, aliased or method-style). "
         "Scanned %d Python files; `tools/mt_inventory.py` and `selftest_golden*` are excluded." % res["files"], "",
         "Total call sites: **%d**" % len(res["inputs"]), "", "## By file", ""]
    cnt = Counter(x["file"] for x in res["inputs"])
    L += _tbl(["File", "Sites"], sorted(cnt.items()))
    L += ["", "## All sites", ""]
    L += _tbl(["File:line", "Call", "Enclosing scope", "First argument"],
              [("%s:%d" % (x["file"], x["line"]), x["call"], x["scope"], _code(x["prompt"])) for x in res["inputs"]])
    return "\n".join(L + [""] + _errors(res) + [""])


def render_debt(res):
    L = ["# Technical debt inventory", "", "Generated by `tools/mt_inventory.py` (AST scan). Do not edit by hand.", "",
         "## Template 2 special cases", "",
         "Comparisons of `id` / `template_id` against `2` (==, !=, in, reversed operands). "
         "Comments and string literals are not counted.", "", "Total: **%d**" % len(res["t2"]), ""]
    L += _tbl(["File:line", "Op", "Enclosing scope", "Condition"],
              [("%s:%d" % (x["file"], x["line"]), x["op"], x["scope"], _code(x["text"])) for x in res["t2"]])
    L += ["", "## Windows assumptions", "",
          "`os-check`, `platform-api`, `windows-import`, `shell-call` are code dependencies; `backslash-path` and "
          "`tooling-string` are string literals; `tooling-text (docstring)` is documentation only.", "",
          "Total: **%d**" % len(res["win"]), ""]
    L += _tbl(["Category", "Count"], sorted(Counter(x["cat"] for x in res["win"]).items()))
    L += [""] + _tbl(["File:line", "Category", "Enclosing scope", "Source"],
                     [("%s:%d" % (x["file"], x["line"]), x["cat"], x["scope"], _code(x["text"])) for x in res["win"]])
    L += ["", "## PowerShell / batch scripts", ""]
    L += [("- `%s`" % s) for s in res["scripts"]] or ["None."]
    L += ["", "## Third-party imports (not stdlib, not in the repo)", ""]
    L += _tbl(["Import", "Distribution", "Files"],
              [(m, DIST.get(m, m), len(f)) for m, f in sorted(res["imports"].items())])
    return "\n".join(L + [""] + _errors(res) + [""])


def write_docs(res, docs):
    docs = Path(docs)
    docs.mkdir(parents=True, exist_ok=True)
    out = []
    for name, text in (("INPUT_SITES.md", render_input_sites(res)), ("DEBT.md", render_debt(res))):
        p = docs / name
        p.write_bytes(text.encode("utf-8"))
        out.append(p)
    return out


_SYN = '''
import os
from mt.ask import ask as A, yn
import numpy as np
x0 = 1
"""not a docstring: template_id == 2"""
def f(cfg):
    # if template_id == 2: ask("x")   (comment only)
    s = "if template_id == 2: input()"
    x = input("name: ")
    y = A("nested", default=yn("inner?"))
    z = M.ask("method")
    if 2 == cfg["template_id"]:
        pass
    if get_template(cfg)["id"] in (1, 2):
        pass
    if cfg.get("template_id") != 3 and os.name == "nt":
        p = "C:\\\\Users\\\\x"
        q = "ffmpeg.exe"
    return [t for t in ts if t.id == 2]
'''


def run_selftest():
    r = scan_source(_SYN, "syn.py")
    cats = {w["cat"] for w in r["win"]}
    checks = [
        ("input(), aliased ask, nested yn(), method ask detected", len(r["inputs"]) == 4),
        ("alias resolved to ask", any(i["call"] == "ask (alias A)" for i in r["inputs"])),
        ("template-2: reversed operand, 'in' tuple, attribute id", len(r["t2"]) == 3),
        ("comment / string text is not a branch or input", not any("input()" in t["text"] for t in r["t2"])),
        ("windows: os.name, backslash path, exe string", {"os-check", "backslash-path", "tooling-string"} <= cats),
        ("third-party import seen", "numpy" in r["imports"] and "os" in r["imports"]),
    ]
    with tempfile.TemporaryDirectory() as td:
        t = Path(td)
        (t / "good.py").write_text(_SYN, encoding="utf-8")
        (t / "bad.py").write_text("def (:\n", encoding="utf-8")
        (t / "selftest_golden").mkdir()
        (t / "selftest_golden" / "g.py").write_text("input('x')\n", encoding="utf-8")
        res = scan_repo(t)
        checks.append(("parse error reported, golden dir excluded",
                       res["files"] == 2 and [e[0] for e in res["errors"]] == ["bad.py"] and len(res["inputs"]) == 4))
        files = write_docs(res, t / "docs")
        first = [p.read_bytes() for p in files]
        write_docs(scan_repo(t), t / "docs")
        checks.append(("both docs generated and stable across runs",
                       len(files) == 2 and all(first) and first == [p.read_bytes() for p in files]))
    bad = 0
    for name, ok in checks:
        print(("PASS  " if ok else "FAIL  ") + name)
        bad += 0 if ok else 1
    print("%d/%d checks passed" % (len(checks) - bad, len(checks)))
    return 1 if bad else 0


def main(argv=None):
    base = Path(__file__).resolve().parent.parent
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=str(base))
    ap.add_argument("--docs", help="output folder (default: <root>/docs)")
    ap.add_argument("--strict", action="store_true", help="exit 1 when a file cannot be parsed")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        return run_selftest()
    res = scan_repo(a.root)
    for p in write_docs(res, a.docs or Path(a.root) / "docs"):
        print("wrote", p)
    print("files %d | input sites %d | template-2 branches %d | windows items %d | parse errors %d"
          % (res["files"], len(res["inputs"]), len(res["t2"]), len(res["win"]), len(res["errors"])))
    for f, ln, m in res["errors"]:
        print("[!] could not parse %s:%d  %s" % (f, ln, m))
    return 1 if (a.strict and res["errors"]) else 0


if __name__ == "__main__":
    sys.exit(main())
