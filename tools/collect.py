#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""collect.py - Mantegle 3-Tool Protocol v1 helper (stdlib only, Python 3.8+).

Builds the single context text file that Claude reads for ONE part.
Run it from the repository root (or pass --root).

  python tools/collect.py --part P05 --max-chars 70000 `
      --note 'goal reminder' `
      --full mt/render.py `
      --symbol 'mt/ask.py::list_templates,Class.method' `
      --range mt/common.py:100:180 `
      --grep 'mt/**/*.py::def build_items::3' `
      --tree mt/templates/t4
        -> handoff/P05_context.txt        (PowerShell: backtick continues a line, use single quotes)

  python tools/collect.py --index [--symbols]       -> handoff/repo_index.txt
  python tools/collect.py --progress-view P03,P04   -> handoff/progress_view.txt
  python tools/collect.py --bundle P05              -> handoff/P05_gpt_input.txt (progress of deps + index with symbols)
  python tools/collect.py --selftest

Exit codes: 0 ok | 1 usage error | 2 output was truncated by the budget.
Output text is always LF-normalised; each file header states the real EOL.
"""
import argparse
import ast
import datetime
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile

VERSION = "1"
DEFAULT_MAX = 80000
INDEX_MAX = 30000
SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "env", "dist", "build",
    "handoff", ".mypy_cache", ".pytest_cache", ".dart_tool", ".gradle", "Pods",
    ".next", "coverage", "release", ".idea",
}
BIN_EXT = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".mp4", ".mov", ".mkv",
    ".avi", ".webm", ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ttf", ".otf", ".woff",
    ".woff2", ".zip", ".7z", ".gz", ".tar", ".pdf", ".exe", ".dll", ".pyc", ".so",
    ".dylib", ".onnx", ".bin", ".pt", ".jar", ".class", ".psd", ".ai",
}
CODE_EXT = {".py", ".ts", ".tsx", ".js", ".jsx", ".dart", ".ps1", ".kt", ".swift", ".sh"}
SYMBOL_EXT = {".py", ".ts", ".tsx", ".js", ".jsx", ".dart"}


# ----------------------------------------------------------------- basics
def out(msg=""):
    try:
        print(msg)
    except UnicodeEncodeError:
        print(msg.encode("ascii", "replace").decode())


def git(root, *args):
    try:
        r = subprocess.run(["git", "-C", root] + list(args), capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=60)
        return r.stdout if r.returncode == 0 else None
    except Exception:
        return None


def find_root(arg):
    if arg:
        return os.path.abspath(arg)
    top = git(os.getcwd(), "rev-parse", "--show-toplevel")
    if top and top.strip():
        return os.path.abspath(top.strip())
    return os.getcwd()


def git_info(root):
    br = git(root, "rev-parse", "--abbrev-ref", "HEAD")
    hd = git(root, "rev-parse", "--short", "HEAD")
    st = git(root, "status", "--short")
    changed = len([l for l in st.splitlines() if l.strip()]) if st is not None else "?"
    return (br or "n/a").strip(), (hd or "n/a").strip(), changed


def list_files(root):
    """Relative posix paths of text-ish files (tracked + untracked, not ignored)."""
    res = None
    try:
        r = subprocess.run(["git", "-C", root, "ls-files", "-z", "-co", "--exclude-standard"],
                           capture_output=True, timeout=60)
        if r.returncode == 0:
            res = [p.decode("utf-8", "replace") for p in r.stdout.split(b"\0") if p]
    except Exception:
        res = None
    if res is None:
        res = []
        for dp, dn, fn in os.walk(root):
            dn[:] = [d for d in dn if d not in SKIP_DIRS]
            for f in fn:
                res.append(os.path.relpath(os.path.join(dp, f), root))
    files = []
    for p in res:
        p = p.replace("\\", "/")
        parts = p.split("/")
        if any(x in SKIP_DIRS for x in parts[:-1]):
            continue
        if os.path.splitext(p)[1].lower() in BIN_EXT:
            continue
        if os.path.isfile(os.path.join(root, p)):
            files.append(p)
    return sorted(set(files))


def glob_re(pat):
    pat = pat.replace("\\", "/")
    i, n, res = 0, len(pat), ""
    while i < n:
        c = pat[i]
        if c == "*":
            if pat[i:i + 2] == "**":
                i += 2
                if pat[i:i + 1] == "/":
                    i += 1
                    res += "(?:.*/)?"
                else:
                    res += ".*"
                continue
            res += "[^/]*"
        elif c == "?":
            res += "[^/]"
        else:
            res += re.escape(c)
        i += 1
    return re.compile("^" + res + "$")


def has_glob(s):
    return "*" in s or "?" in s


def resolve(root, files, spec):
    spec = spec.strip().replace("\\", "/")
    if spec.startswith("./"):
        spec = spec[2:]
    if has_glob(spec):
        rx = glob_re(spec)
        return [f for f in files if rx.match(f)]
    return [spec] if os.path.isfile(os.path.join(root, spec)) else []


def load(root, rel):
    try:
        with open(os.path.join(root, rel), "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    if b"\0" in data[:4096]:
        return {"binary": True}
    crlf = data.count(b"\r\n")
    lf = data.count(b"\n") - crlf
    if crlf + lf == 0:
        eol = "none"
    elif crlf and not lf:
        eol = "crlf"
    elif lf and not crlf:
        eol = "lf"
    else:
        eol = "mixed"
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("utf-8", errors="replace")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return {"lines": lines, "eol": eol, "sha1": hashlib.sha1(data).hexdigest()[:8]}


# ----------------------------------------------------------------- symbols
def py_symbols(text):
    tree = ast.parse(text)
    res = []

    def visit(node, prefix):
        for ch in ast.iter_child_nodes(node):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                q = prefix + ch.name
                start = min([ch.lineno] + [d.lineno for d in ch.decorator_list])
                res.append((q, start, ch.end_lineno))
                visit(ch, q + ".")
            else:
                visit(ch, prefix)

    visit(tree, "")
    return res


def brace_block(lines, start):
    """Heuristic block end for brace languages (0-based start index)."""
    depth, seen, n = 0, False, len(lines)
    for i in range(start, min(n, start + 300)):
        for ch in lines[i]:
            if ch == "{":
                depth += 1
                seen = True
            elif ch == "}":
                depth -= 1
        if seen and depth <= 0:
            return i
        if not seen and i - start >= 3:
            break
    return min(n - 1, start + 59)


def generic_symbol(lines, name):
    kw = re.compile(r"(^|\s)(export\s+)?(default\s+)?(async\s+)?(abstract\s+|final\s+)?"
                    r"(function\*?|class|interface|type|enum|const|let|var|mixin|extension)\s+"
                    + re.escape(name) + r"\b")
    meth = re.compile(r"\b" + re.escape(name) + r"\s*\(.*(\{|=>)\s*$")
    for i, ln in enumerate(lines):
        if kw.search(ln) or meth.search(ln):
            return i, brace_block(lines, i)
    return None


# ----------------------------------------------------------------- items
def mk(kind, label, status="ok", header="", body="", note=""):
    return {"kind": kind, "label": label, "status": status, "header": header,
            "body": body, "note": note}


def do_full(root, files, spec):
    paths = resolve(root, files, spec)
    if not paths:
        return [mk("full", spec, "MISSING")]
    items = []
    for rel in paths:
        d = load(root, rel)
        if d is None:
            items.append(mk("full", rel, "MISSING"))
        elif d.get("binary"):
            items.append(mk("full", rel, "SKIP", note="binary"))
        else:
            n = len(d["lines"])
            hdr = "FILE %s | lines 1-%d of %d | eol=%s | sha1=%s" % (rel, n, n, d["eol"], d["sha1"])
            items.append(mk("full", rel, "ok", hdr, "\n".join(d["lines"]),
                            note=("BIG %d lines - prefer --symbol/--range" % n) if n > 600 else ""))
    return items


def do_range(root, files, spec):
    try:
        path, a, b = spec.rsplit(":", 2)
        a, b = int(a), int(b)
    except ValueError:
        return [mk("range", spec, "BADSPEC", note="use PATH:FROM:TO")]
    path = path.replace("\\", "/")
    d = load(root, path)
    if d is None:
        return [mk("range", spec, "MISSING")]
    if d.get("binary"):
        return [mk("range", spec, "SKIP", note="binary")]
    n = len(d["lines"])
    a, b = max(1, a), min(n, b)
    if a > b:
        return [mk("range", spec, "MISSING", note="empty range (file has %d lines)" % n)]
    hdr = "RANGE %s | lines %d-%d of %d | eol=%s | sha1=%s" % (path, a, b, n, d["eol"], d["sha1"])
    return [mk("range", "%s:%d:%d" % (path, a, b), "ok", hdr, "\n".join(d["lines"][a - 1:b]))]


def do_symbol(root, files, spec):
    if "::" not in spec:
        return [mk("symbol", spec, "BADSPEC", note="use PATH::name1,name2")]
    pspec, names = spec.split("::", 1)
    items = []
    paths = resolve(root, files, pspec)
    if not paths:
        return [mk("symbol", spec, "MISSING")]
    for rel in paths:
        d = load(root, rel)
        if d is None or d.get("binary"):
            items.append(mk("symbol", rel, "MISSING"))
            continue
        ext = os.path.splitext(rel)[1].lower()
        table = None
        if ext == ".py":
            try:
                table = py_symbols("\n".join(d["lines"]) + "\n")
            except SyntaxError:
                table = None
        for nm in [x.strip() for x in names.split(",") if x.strip()]:
            label = "%s::%s" % (rel, nm)
            spans = []
            if table is not None:
                spans = [(q, s, e) for (q, s, e) in table if q == nm or q.split(".")[-1] == nm]
                spans = [(s - 1, e - 1, q) for (q, s, e) in spans]
            else:
                g = generic_symbol(d["lines"], nm)
                if g:
                    spans = [(g[0], g[1], nm)]
            if not spans:
                items.append(mk("symbol", label, "MISSING"))
                continue
            note = "%d matches" % len(spans) if len(spans) > 1 else ""
            for (s, e, q) in spans[:6]:
                hdr = "SYMBOL %s::%s | lines %d-%d of %d | eol=%s | sha1=%s%s" % (
                    rel, q, s + 1, e + 1, len(d["lines"]), d["eol"], d["sha1"],
                    "" if table is not None else " | heuristic")
                items.append(mk("symbol", "%s::%s" % (rel, q), "ok", hdr,
                                "\n".join(d["lines"][s:e + 1]), note=note))
    return items


def do_grep(root, files, spec):
    parts = spec.split("::")
    if len(parts) < 2:
        return [mk("grep", spec, "BADSPEC", note="use GLOB::REGEX::CTX")]
    glob_p = parts[0]
    ctx = 3
    regex = "::".join(parts[1:])
    if len(parts) >= 3 and parts[-1].strip().isdigit():
        ctx = int(parts[-1])
        regex = "::".join(parts[1:-1])
    try:
        rx = re.compile(regex)
    except re.error as e:
        return [mk("grep", spec, "BADSPEC", note=str(e))]
    paths = resolve(root, files, glob_p)
    if not paths:
        return [mk("grep", spec, "MISSING", note="no file matches the glob")]
    items, total_windows = [], 0
    for rel in paths:
        d = load(root, rel)
        if d is None or d.get("binary"):
            continue
        L = d["lines"]
        hits = [i for i, ln in enumerate(L) if rx.search(ln)]
        if not hits:
            continue
        wins = []
        for h in hits:
            a, b = max(0, h - ctx), min(len(L) - 1, h + ctx)
            if wins and a <= wins[-1][1] + 1:
                wins[-1][1] = max(wins[-1][1], b)
                wins[-1][2].append(h + 1)
            else:
                wins.append([a, b, [h + 1]])
        chunks = []
        for (a, b, hs) in wins:
            if total_windows >= 25:
                break
            total_windows += 1
            chunks.append("--- L%d-%d (match at %s) ---\n%s" % (
                a + 1, b + 1, ",".join(map(str, hs[:5])), "\n".join(L[a:b + 1])))
        if chunks:
            hdr = "GREP %s | pattern: %s | eol=%s | sha1=%s" % (rel, regex, d["eol"], d["sha1"])
            items.append(mk("grep", "%s ~ %s" % (rel, regex), "ok", hdr, "\n".join(chunks),
                            note="%d hits" % len(hits)))
    if not items:
        return [mk("grep", spec, "MISSING", note="pattern not found")]
    return items


def do_tree(root, files, spec):
    d = spec.strip().replace("\\", "/").rstrip("/")
    depth = None
    if ":" in d and d.rsplit(":", 1)[1].isdigit():
        d, depth = d.rsplit(":", 1)[0], int(d.rsplit(":", 1)[1])
    pre = d + "/" if d not in ("", ".") else ""
    rows = []
    for f in files:
        if not f.startswith(pre):
            continue
        rest = f[len(pre):]
        if depth is not None and rest.count("/") >= depth:
            continue
        ld = load(root, f)
        n = len(ld["lines"]) if ld and not ld.get("binary") else "bin"
        rows.append("%s  (%s lines)" % (f, n))
    if not rows:
        return [mk("tree", spec, "MISSING")]
    return [mk("tree", d or ".", "ok", "TREE %s | %d files" % (d or ".", len(rows)), "\n".join(rows))]


DISPATCH = {"full": do_full, "range": do_range, "symbol": do_symbol, "grep": do_grep, "tree": do_tree}


# ----------------------------------------------------------------- context file
def build_context(root, part, items_spec, notes, max_chars, out_path):
    files = list_files(root)
    items = []
    for kind, spec in items_spec:
        items.extend(DISPATCH[kind](root, files, spec))
    used, truncated, sections = 0, False, []
    for it in items:
        if it["status"] != "ok":
            continue
        sec_head = "=== %s ===\n" % it["header"]
        sec_end = "\n=== END %s ===\n" % it["label"]
        room = max_chars - used - len(sec_head) - len(sec_end)
        if truncated or room < 800:
            it["status"] = "OMIT"
            it["note"] = ((it["note"] + "; ") if it["note"] else "") + "over budget"
            truncated = True
            continue
        body = it["body"]
        if len(body) > room:
            body = body[:room].rsplit("\n", 1)[0] + "\n... [TRUNCATED by --max-chars]"
            it["status"] = "TRUNC"
            truncated = True
        used += len(sec_head) + len(body) + len(sec_end)
        sections.append(sec_head + body + sec_end)
        it["chars"] = len(body)
    br, hd, changed = git_info(root)
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    head = ["#### MANTEGLE CONTEXT | part %s | %s | collect.py v%s" % (part, now, VERSION),
            "root: %s" % root, "git: branch=%s head=%s changed-files=%s" % (br, hd, changed)]
    for n in notes:
        head.append("note: %s" % n)
    head += ["", "MANIFEST (text below is LF-normalised; eol= shows the real file EOL)"]
    for it in items:
        extra = " [%s]" % it["note"] if it["note"] else ""
        chars = " %6d chars" % it["chars"] if "chars" in it else ""
        head.append("  [%-7s] %-7s %s%s%s" % (it["status"], it["kind"], it["label"], chars, extra))
    head += ["TOTAL %d chars (limit %d)%s" % (used, max_chars, "  ** TRUNCATED **" if truncated else ""),
             "#### END MANIFEST", ""]
    text = "\n".join(head) + "\n" + "\n".join(sections)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    bad = [it for it in items if it["status"] not in ("ok",)]
    out("collect.py: wrote %s (%d chars, %d items)" % (out_path, len(text), len(items)))
    for it in items:
        out("  [%-7s] %-7s %s%s" % (it["status"], it["kind"], it["label"],
                                    " [%s]" % it["note"] if it["note"] else ""))
    if bad:
        out("collect.py: %d item(s) not included - check MISSING/OMIT lines above "
            "(MISSING is fine for files this part will create)." % len(bad))
    return 2 if truncated else 0


# ----------------------------------------------------------------- index
def top_symbols(root, rel):
    ext = os.path.splitext(rel)[1].lower()
    if ext not in SYMBOL_EXT:
        return []
    d = load(root, rel)
    if not d or d.get("binary"):
        return []
    names = []
    if ext == ".py":
        try:
            tree = ast.parse("\n".join(d["lines"]) + "\n")
        except SyntaxError:
            return []
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.append(node.name)
    else:
        rx = re.compile(r"^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let)\s+"
                        r"([A-Za-z_$][\w$]*)|^\s*(?:abstract\s+|final\s+)?class\s+([A-Za-z_]\w*)")
        for ln in d["lines"]:
            m = rx.match(ln)
            if m:
                names.append(m.group(1) or m.group(2))
    return names


def render_index(root, files, with_symbols):
    by_dir = {}
    for f in files:
        by_dir.setdefault(os.path.dirname(f) or ".", []).append(f)
    lines = []
    for dname in sorted(by_dir):
        fl = by_dir[dname]
        code = [f for f in fl if os.path.splitext(f)[1].lower() in CODE_EXT or f.endswith(".md")]
        if len(fl) > 40 and len(code) < len(fl) / 2:
            exts = {}
            for f in fl:
                e = os.path.splitext(f)[1].lower() or "(none)"
                exts[e] = exts.get(e, 0) + 1
            lines.append("## %s  (%d files collapsed: %s)" % (
                dname, len(fl), ", ".join("%d %s" % (v, k) for k, v in sorted(exts.items()))))
            continue
        lines.append("## %s  (%d files)" % (dname, len(fl)))
        for f in fl:
            d = load(root, f)
            n = len(d["lines"]) if d and not d.get("binary") else 0
            row = "%s | %d" % (os.path.basename(f), n)
            if with_symbols:
                sy = top_symbols(root, f)
                if sy:
                    row += " | " + ", ".join(sy[:25]) + (" (+%d)" % (len(sy) - 25) if len(sy) > 25 else "")
            lines.append(row)
    return "\n".join(lines)


def index_text(root, with_symbols, max_chars):
    files = list_files(root)
    br, hd, changed = git_info(root)
    note = ""
    body = render_index(root, files, with_symbols)
    if with_symbols and len(body) > max_chars:
        body = render_index(root, files, False)
        note = "symbols dropped (index would exceed %d chars)" % max_chars
    if len(body) > max_chars:
        body = body[:max_chars].rsplit("\n", 1)[0] + "\n... [TRUNCATED]"
        note = (note + "; " if note else "") + "index truncated"
    head = ("#### MANTEGLE REPO INDEX | %s | collect.py v%s\nroot: %s\ngit: branch=%s head=%s changed-files=%s\n"
            "format: name | lines | top-level symbols   (paths = '## dir' + name)\nfiles: %d%s\n#### END HEADER\n" % (
                datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), VERSION, root, br, hd, changed,
                len(files), ("\nnote: " + note) if note else ""))
    return head + body + "\n", len(files), note


def cmd_index(root, with_symbols, out_path, max_chars):
    text, nfiles, note = index_text(root, with_symbols, max_chars)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    out("collect.py: wrote %s (%d files, %d chars)%s" % (out_path, nfiles, len(text),
                                                         " - " + note if note else ""))
    return 0


# ----------------------------------------------------------------- progress view
def load_parts_json(root):
    import json
    pj = os.path.join(root, "docs", "PARTS.json")
    if not os.path.isfile(pj):
        return None
    with open(pj, encoding="utf-8") as fh:
        return json.load(fh)["parts"]


def read_reports(root):
    """docs/progress/<ID>.md -> {id: (status, [lines])}; first line is the '## ID - title - STATUS: X' heading."""
    res = {}
    d = os.path.join(root, "docs", "progress")
    if not os.path.isdir(d):
        return res
    for fn in sorted(os.listdir(d)):
        m = re.match(r"^(P\d{2}[A-Z]?)\.md$", fn)
        if not m:
            continue
        with open(os.path.join(d, fn), encoding="utf-8", errors="replace") as fh:
            lines = fh.read().replace("\r\n", "\n").rstrip("\n").split("\n")
        st = re.search(r"STATUS: (\w+)", lines[0] if lines else "")
        res[m.group(1)] = (st.group(1) if st else "TODO", lines)
    return res


def progress_view_text(root, ids):
    parts = load_parts_json(root)
    if parts is None:
        return None, 0, []
    reps = read_reports(root)
    want = [x.strip().upper() for x in ids.split(",") if x.strip()]
    out_l = ["#### MANTEGLE PROGRESS VIEW | wanted: %s | collect.py v%s" % (",".join(want) or "-", VERSION), "",
             "## STATE", "| part | status | title |", "|---|---|---|"]
    for p in parts:
        out_l.append("| %s | %s | %s |" % (p["id"], reps.get(p["id"], ("TODO", []))[0], p["title"]))
    chosen = []
    for pid, (st, lines) in reps.items():
        if pid in want or st in ("PARTIAL", "FAILED"):
            chosen.append(pid)
    last = [pid for pid, (st, _) in reps.items() if st in ("APPLIED", "VERIFIED")][-2:]
    for pid in last:
        if pid not in chosen:
            chosen.append(pid)
    order = [p["id"] for p in parts]
    chosen.sort(key=lambda x: order.index(x) if x in order else 999)
    out_l += ["", "## REPORTS (selected: dependencies, PARTIAL/FAILED, latest 2)"]
    for pid in chosen:
        out_l += reps[pid][1] + [""]
    missing = [w for w in want if w not in reps and w != "P00"]
    if missing:
        out_l.append("NOTE: no report found for: %s" % ", ".join(missing))
    return "\n".join(out_l) + "\n", len(chosen), missing


def cmd_progress_view(root, ids, out_path):
    text, nsel, missing = progress_view_text(root, ids)
    if text is None:
        out("collect.py: docs/PARTS.json not found - run P00 first.")
        return 1
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    out("collect.py: wrote %s (%d reports selected%s)" % (
        out_path, nsel, ", missing: " + ",".join(missing) if missing else ""))
    return 0


def cmd_bundle(root, part, out_path):
    parts = load_parts_json(root)
    if parts is None:
        out("collect.py: docs/PARTS.json not found - run P00 first.")
        return 1
    me = next((p for p in parts if p["id"] == part), None)
    if me is None:
        out("collect.py: unknown part %s" % part)
        return 1
    pv, nsel, missing = progress_view_text(root, ",".join(me["deps"] + [part]))
    missing = [m for m in missing if m != part]
    ix, nfiles, note = index_text(root, True, INDEX_MAX)
    text = ("#### MANTEGLE GPT INPUT | part %s | deps: %s | collect.py v%s\n\n" % (part, ", ".join(me["deps"]) or "none", VERSION)
            + pv + "\n" + ix)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    out("collect.py: wrote %s (%d chars; %d reports, %d files%s)" % (
        out_path, len(text), nsel, nfiles, "; missing reports: " + ",".join(missing) if missing else ""))
    return 0


# ----------------------------------------------------------------- selftest
def selftest():
    tmp = tempfile.mkdtemp(prefix="collect_selftest_")
    try:
        def w(rel, text, crlf=False):
            p = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as fh:
                fh.write((text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))
        w("a.py", "import os\n\nclass A:\n    def m(self):\n        return 1\n\n"
                  "@deco\ndef f2():\n    return 2\n\ndef f1():\n    return 'needle'\n", crlf=True)
        w("b.ts", "export function foo(x: number) {\n  if (x) {\n    return 1;\n  }\n  return 2;\n}\n"
                  "export const bar = 5;\n")
        w("dir/c.py", "def g():\n    pass\n")
        w("docs/PARTS.json", '{"parts":[{"id":"P01","title":"one","phase":1,"deps":[]},'
                             '{"id":"P02","title":"two","phase":1,"deps":["P01"]},'
                             '{"id":"P03","title":"three","phase":1,"deps":["P01"]}]}')
        w("docs/progress/P01.md", "## P01 - one - STATUS: VERIFIED (2026-01-01)\nSUMMARY: s1\nINTERFACES: foo()\n")
        w("docs/progress/P02.md", "## P02 - two - STATUS: PARTIAL (2026-01-02)\nCARRY-OVER: rest of two\n")
        os.makedirs(os.path.join(tmp, "assets"))
        for i in range(45):
            w("assets/x%d.json" % i, "{}")
        o = os.path.join(tmp, "handoff", "PX_context.txt")
        rc = main(["--root", tmp, "--part", "PX", "--out", o, "--note", "hello",
                   "--full", "dir/c.py", "--symbol", "a.py::f2,A.m,nope", "--symbol", "b.ts::foo",
                   "--range", "a.py:3:5", "--grep", "**/*.py::needle::1", "--tree", "dir",
                   "--full", "missing.py"])
        assert rc == 0, rc
        t = open(o, encoding="utf-8").read()
        assert "\r" not in t, "CR leaked"
        assert "eol=crlf" in t, "eol not reported"
        assert "@deco\ndef f2():\n    return 2" in t, "decorator/def span wrong"
        assert "def m(self):" in t and "return 1" in t, "method symbol missing"
        assert "export function foo" in t and "return 2;\n}" in t, "ts brace block wrong"
        assert "[MISSING] symbol  a.py::nope" in t.replace("[MISSING]", "[MISSING]"), "missing symbol not flagged"
        assert "MISSING" in t and "missing.py" in t, "missing file not flagged"
        assert "note: hello" in t and "TREE dir" in t and "match at" in t
        rc = main(["--root", tmp, "--part", "PY", "--out", o, "--max-chars", "900",
                   "--full", "a.py", "--full", "b.ts", "--full", "dir/c.py"])
        assert rc == 2, "budget truncation should return 2"
        t = open(o, encoding="utf-8").read()
        assert "OMIT" in t or "TRUNC" in t
        io_ = os.path.join(tmp, "handoff", "idx.txt")
        assert main(["--root", tmp, "--index", "--symbols", "--out", io_]) == 0
        t = open(io_, encoding="utf-8").read()
        assert "f1" in t and "foo, bar" in t and "collapsed" in t, t
        po = os.path.join(tmp, "handoff", "pv.txt")
        assert main(["--root", tmp, "--progress-view", "P03", "--out", po]) == 0
        t = open(po, encoding="utf-8").read()
        assert "| P03 | TODO | three |" in t and "## P02 - two - STATUS: PARTIAL" in t and "## P01 - one" in t, t
        bo = os.path.join(tmp, "handoff", "b.txt")
        assert main(["--root", tmp, "--bundle", "P03", "--out", bo]) == 0
        t = open(bo, encoding="utf-8").read()
        assert "GPT INPUT" in t and "## P01 - one" in t and "REPO INDEX" in t, t
        out("collect.py SELFTEST OK")
        return 0
    except AssertionError as e:
        out("collect.py SELFTEST FAILED: %s" % e)
        return 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ----------------------------------------------------------------- main
class Add(argparse.Action):
    def __call__(self, parser, ns, values, option_string=None):
        lst = getattr(ns, "items", None) or []
        lst.append((self.dest, values))
        ns.items = lst


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Mantegle protocol helper: build context / index / progress view")
    ap.add_argument("--root")
    ap.add_argument("--part", help="part id, e.g. P05")
    ap.add_argument("--out")
    ap.add_argument("--max-chars", type=int)
    ap.add_argument("--note", action="append", default=[])
    for k in ("full", "range", "symbol", "grep", "tree"):
        ap.add_argument("--" + k, action=Add, dest=k, metavar="SPEC")
    ap.add_argument("--index", action="store_true")
    ap.add_argument("--symbols", action="store_true")
    ap.add_argument("--progress-view", metavar="IDS")
    ap.add_argument("--bundle", metavar="PART")
    ap.add_argument("--selftest", action="store_true")
    ns = ap.parse_args(argv)
    if ns.selftest:
        return selftest()
    root = find_root(ns.root)
    if ns.index:
        return cmd_index(root, ns.symbols, ns.out or os.path.join(root, "handoff", "repo_index.txt"),
                         ns.max_chars or INDEX_MAX)
    if ns.bundle:
        return cmd_bundle(root, ns.bundle, ns.out or os.path.join(root, "handoff", "%s_gpt_input.txt" % ns.bundle))
    if ns.progress_view is not None:
        return cmd_progress_view(root, ns.progress_view, ns.out or os.path.join(root, "handoff", "progress_view.txt"))
    if not ns.part:
        out("collect.py: --part is required (e.g. --part P05)")
        return 1
    items = getattr(ns, "items", None) or []
    if not items:
        out("collect.py: nothing to collect (use --full/--symbol/--range/--grep/--tree)")
        return 1
    out_path = ns.out or os.path.join(root, "handoff", "%s_context.txt" % ns.part)
    return build_context(root, ns.part, items, ns.note, ns.max_chars or DEFAULT_MAX, out_path)


if __name__ == "__main__":
    sys.exit(main())
