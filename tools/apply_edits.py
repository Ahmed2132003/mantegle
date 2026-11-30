#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""apply_edits.py - Mantegle 3-Tool Protocol v1 patch applier (stdlib only).

Applies the MT-PATCH blocks found in Claude's answer. ALL-OR-NOTHING: if any edit
fails, nothing is written and handoff/<PART>_apply_errors.txt is produced
(paste it back to Claude with the FIX prompt).

  python tools/apply_edits.py handoff/P05_claude.txt [more chunk files...] [--check]
  python tools/apply_edits.py --selftest

Options: --root DIR (default: git top-level or cwd) | --check (validate only)
         --new-eol lf|crlf (default lf) | --overwrite (allow NEW over an existing file)
         --no-backup (default: originals saved to handoff/backup/<PART>/)
Exit: 0 ok | 1 usage | 3 patch errors (nothing written)

Patch grammar (one answer may hold several chunks):
  === MT-PATCH v1 | part P05 | chunk 1/2 ===
  @@@ NEW rel/path.py            ...full content...                @@@ END
  @@@ EDIT rel/path.py           @@ ANCHOR / @@ BEFORE / @@ AFTER   @@@ END
  @@@ DELETE rel/path.py         @@@ END
  === END-CHUNK 1/2 ===
ANCHOR = the exact unchanged line directly above BEFORE (or <BOF>). BEFORE must match
exactly once (trailing whitespace ignored). Re-running an already-applied patch is safe.
"""
import argparse
import difflib
import os
import re
import shutil
import subprocess
import sys
import tempfile

HDR = re.compile(r"^=== MT-PATCH v1(?: \| part (\S+))?(?: \| chunk (\d+)/(\d+))? ===\s*$")
ENDC = re.compile(r"^=== END-CHUNK (\d+)/(\d+) ===\s*$")
BLOCK = re.compile(r"^@@@ (NEW|EDIT|DELETE) (.+?)\s*$")
STOP = re.compile(r"^=== MT-(TESTS|PUSH|REPORT|END) ===\s*$")
FENCE = re.compile(r"^\s*`{3,}[\w+-]*\s*$")


def out(m=""):
    try:
        print(m)
    except UnicodeEncodeError:
        print(m.encode("ascii", "replace").decode())


class PatchError(Exception):
    pass


# ------------------------------------------------------------------ parsing
def read_text(path):
    with open(path, "rb") as fh:
        data = fh.read()
    t = data.decode("utf-8-sig", errors="replace")
    return t.replace("\r\n", "\n").replace("\r", "\n")


def parse(texts):
    """-> (part, blocks). blocks: dict(kind, path, anchor, before, after, content, idx)."""
    part, chunks_seen, chunks_total, blocks = None, set(), None, []
    for text in texts:
        lines = text.split("\n")
        i, n = 0, len(lines)
        in_chunk = False
        cur = None
        while i < n:
            ln = lines[i]
            m = HDR.match(ln)
            if m and cur is None:
                if m.group(1):
                    part = part or m.group(1)
                if m.group(2):
                    chunks_total = int(m.group(3))
                    in_chunk = int(m.group(2))
                else:
                    in_chunk = 1
                    chunks_total = chunks_total or 1
                i += 1
                continue
            if cur is None:
                e = ENDC.match(ln)
                if e:
                    chunks_seen.add(int(e.group(1)))
                    chunks_total = int(e.group(2))
                    in_chunk = False
                    i += 1
                    continue
                if STOP.match(ln):
                    break
                b = BLOCK.match(ln)
                if b:
                    if not in_chunk:
                        raise PatchError("block outside a chunk at line %d: %s" % (i + 1, ln))
                    cur = {"kind": b.group(1), "path": b.group(2).strip().replace("\\", "/"),
                           "sec": None, "anchor": [], "before": [], "after": [], "content": [],
                           "line": i + 1}
                i += 1
                continue
            # inside a block
            if ln.strip() == "@@@ END":
                blocks.append(cur)
                cur = None
                i += 1
                continue
            if cur["kind"] == "EDIT":
                s = ln.strip()
                if s in ("@@ ANCHOR", "@@ BEFORE", "@@ AFTER"):
                    cur["sec"] = s[3:].lower()
                    i += 1
                    continue
                if cur["sec"] is None:
                    if ln.strip():
                        raise PatchError("EDIT %s (line %d): text before '@@ ANCHOR'" % (cur["path"], i + 1))
                else:
                    cur[cur["sec"]].append(ln)
            elif cur["kind"] == "NEW":
                cur["content"].append(ln)
            i += 1
        if cur is not None:
            raise PatchError("unterminated block '%s %s' (started line %d) - answer was cut off?"
                             % (cur["kind"], cur["path"], cur["line"]))
        if in_chunk:
            raise PatchError("chunk %s has no '=== END-CHUNK ===' line - answer was cut off?" % in_chunk)
    if chunks_total:
        missing = [k for k in range(1, chunks_total + 1) if k not in chunks_seen]
        if missing:
            raise PatchError("missing chunk(s) %s of %d" % (missing, chunks_total))
    if not blocks:
        raise PatchError("no @@@ blocks found")
    for k, b in enumerate(blocks):
        b["idx"] = k + 1
    return part, blocks


# ------------------------------------------------------------------ files
class F:
    def __init__(self, path, text, eol, bom, final_nl, existed):
        self.path, self.eol, self.bom, self.final_nl, self.existed = path, eol, bom, final_nl, existed
        self.lines = text.split("\n")
        if self.lines and self.lines[-1] == "" and final_nl:
            self.lines.pop()
        self.changed = False
        self.deleted = False


def load_file(root, rel):
    p = os.path.join(root, rel)
    if not os.path.isfile(p):
        return None
    with open(p, "rb") as fh:
        data = fh.read()
    bom = data.startswith(b"\xef\xbb\xbf")
    crlf = data.count(b"\r\n")
    lf = data.count(b"\n") - crlf
    eol = "crlf" if crlf > lf else "lf"
    text = data.decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    return F(rel, text, eol, bom, text.endswith("\n") or text == "", True)


def serialize(f):
    sep = "\r\n" if f.eol == "crlf" else "\n"
    s = sep.join(f.lines) + (sep if f.final_nl and f.lines else "")
    b = s.encode("utf-8")
    return (b"\xef\xbb\xbf" + b) if f.bom else b


def safe_rel(rel):
    if not rel or os.path.isabs(rel) or re.match(r"^[A-Za-z]:", rel) or rel.startswith("/"):
        raise PatchError("absolute path not allowed: %s" % rel)
    parts = rel.split("/")
    if ".." in parts or parts[0] == ".git":
        raise PatchError("unsafe path: %s" % rel)


def eq(a, b):
    return a.rstrip() == b.rstrip()


def find_matches(lines, before):
    k = len(before)
    res = []
    if k == 0:
        return res
    for i in range(0, len(lines) - k + 1):
        if all(eq(lines[i + j], before[j]) for j in range(k)):
            res.append(i)
    return res


def excerpt(lines, center, span=14):
    a, b = max(0, center - span), min(len(lines), center + span + 1)
    return "\n".join("%5d| %s" % (k + 1, lines[k]) for k in range(a, b))


def best_guess(lines, before):
    probe = next((x.strip() for x in before if x.strip()), "")
    if not probe:
        return 0
    best, score = 0, 0.0
    for i, ln in enumerate(lines):
        r = difflib.SequenceMatcher(None, ln.strip(), probe).quick_ratio()
        if r > score:
            best, score = i, r
    return best


def apply_blocks(root, blocks, new_eol, overwrite):
    files, order, results, errors = {}, [], [], []

    def get(rel):
        if rel not in files:
            files[rel] = load_file(root, rel)
            order.append(rel)
        return files[rel]

    for b in blocks:
        rel = b["path"]
        tag = "#%d %s %s" % (b["idx"], b["kind"], rel)
        try:
            safe_rel(rel)
            f = get(rel)
            if b["kind"] == "NEW":
                content = list(b["content"])
                while content and content[-1] == "" and len(content) > 1:
                    content.pop()
                if f is not None and not f.deleted:
                    if [x.rstrip() for x in f.lines] == [x.rstrip() for x in content]:
                        results.append((tag, "ALREADY"))
                        continue
                    if not overwrite:
                        raise PatchError("file already exists (use --overwrite only if intended)")
                nf = F(rel, "\n".join(content), new_eol, False, True, False)
                if f is not None:
                    nf.eol, nf.bom, nf.existed = f.eol, f.bom, True
                nf.changed = True
                files[rel] = nf
                results.append((tag, "OK new (%d lines)" % len(nf.lines)))
            elif b["kind"] == "DELETE":
                if f is None or f.deleted:
                    results.append((tag, "ALREADY"))
                    continue
                f.deleted = f.changed = True
                results.append((tag, "OK delete"))
            else:
                if f is None or f.deleted:
                    raise PatchError("file not found")
                before, after = b["before"], b["after"]
                anchor = [x for x in b["anchor"] if x.strip() != ""] or b["anchor"]
                anc = anchor[-1] if anchor else None
                if anc is None:
                    raise PatchError("empty ANCHOR (use the exact line above, or <BOF>)")
                if not [x for x in before if x.strip()]:
                    raise PatchError("empty BEFORE")
                cands = find_matches(f.lines, before)
                if anc.strip() == "<BOF>":
                    sel = [i for i in cands if i == 0]
                else:
                    sel = [i for i in cands if i > 0 and eq(f.lines[i - 1], anc)]
                if len(sel) == 1:
                    i = sel[0]
                    f.lines[i:i + len(before)] = after
                    f.changed = True
                    results.append((tag, "OK line %d (-%d +%d)" % (i + 1, len(before), len(after))))
                    continue
                if len(sel) > 1:
                    raise PatchError("AMBIGUOUS: BEFORE+ANCHOR match %d places (lines %s) - add more context"
                                     % (len(sel), ",".join(str(i + 1) for i in sel[:6])))
                # already applied?
                if after and anc.strip() != "<BOF>":
                    for i in find_matches(f.lines, after):
                        if i > 0 and eq(f.lines[i - 1], anc):
                            results.append((tag, "ALREADY"))
                            sel = None
                            break
                if sel is None:
                    continue
                if cands:
                    raise PatchError("ANCHOR mismatch: BEFORE found at line(s) %s but the line above is not the ANCHOR"
                                     % ",".join(str(i + 1) for i in cands[:6]))
                raise PatchError("BEFORE not found (text differs from the real file)")
        except PatchError as e:
            errors.append((b, str(e), files.get(rel) if rel in files else None))
            results.append((tag, "FAIL " + str(e)))
    return files, order, results, errors


def error_report(part, blocks_failed, root, texts_note):
    L = ["#### MT APPLY ERRORS | part %s | NOTHING WAS WRITTEN" % (part or "?"),
         "Give this whole file back to Claude with the FIX prompt. Re-send ONLY the failing edits",
         "(same @@@ EDIT format, copy BEFORE/ANCHOR from the ACTUAL FILE EXCERPT below).", ""]
    for b, msg, f in blocks_failed:
        L.append("---- #%d %s %s (patch line %d) ----" % (b["idx"], b["kind"], b["path"], b["line"]))
        L.append("REASON: " + msg)
        if b["kind"] == "EDIT":
            L += ["YOUR ANCHOR:"] + ["  " + x for x in b["anchor"]] + ["YOUR BEFORE:"] + ["  " + x for x in b["before"]]
            if f is not None and not f.deleted:
                c = best_guess(f.lines, b["before"])
                L += ["ACTUAL FILE EXCERPT (closest to your BEFORE, line numbers shown):", excerpt(f.lines, c)]
            else:
                L.append("(file missing)")
        L.append("")
    return "\n".join(L)


# ------------------------------------------------------------------ main
def find_root(arg):
    if arg:
        return os.path.abspath(arg)
    try:
        r = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, timeout=20)
        if r.returncode == 0 and r.stdout.strip():
            return os.path.abspath(r.stdout.strip())
    except Exception:
        pass
    return os.getcwd()


def run(paths, root, check, new_eol, overwrite, backup):
    texts = []
    for p in paths:
        if not os.path.isfile(p):
            out("apply_edits: input not found: %s" % p)
            return 1
        texts.append(read_text(p))
    try:
        part, blocks = parse(texts)
    except PatchError as e:
        out("apply_edits: PATCH FORMAT ERROR: %s" % e)
        return 3
    files, order, results, errors = apply_blocks(root, blocks, new_eol, overwrite)
    for tag, st in results:
        out("  %-60s %s" % (tag[:60], st))
    hand = os.path.join(root, "handoff")
    if errors:
        os.makedirs(hand, exist_ok=True)
        ep = os.path.join(hand, "%s_apply_errors.txt" % (part or "PART"))
        with open(ep, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(error_report(part, errors, root, ""))
        out("apply_edits: %d edit(s) FAILED -> nothing written. Errors file: %s" % (len(errors), ep))
        return 3
    changed = [r for r in order if files[r] is not None and files[r].changed]
    if check:
        out("apply_edits: CHECK OK - %d edit(s) valid, %d file(s) would change." % (len(blocks), len(changed)))
        return 0
    bdir = os.path.join(hand, "backup", part or "PART")
    for rel in changed:
        f = files[rel]
        p = os.path.join(root, rel)
        if backup and f.existed and os.path.isfile(p):
            os.makedirs(os.path.dirname(os.path.join(bdir, rel)), exist_ok=True)
            shutil.copy2(p, os.path.join(bdir, rel))
        if f.deleted:
            if os.path.isfile(p):
                os.remove(p)
            continue
        os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
        tmp = p + ".mt_tmp"
        with open(tmp, "wb") as fh:
            fh.write(serialize(f))
        os.replace(tmp, p)
    out("apply_edits: APPLIED %d edit(s), %d file(s) changed:" % (len(blocks), len(changed)))
    for rel in changed:
        out("   %s%s" % (rel, "  (deleted)" if files[rel].deleted else ""))
    return 0


def selftest():
    tmp = tempfile.mkdtemp(prefix="apply_selftest_")
    try:
        def w(rel, text, crlf=False):
            p = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
            with open(p, "wb") as fh:
                fh.write((text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))

        def rd(rel):
            with open(os.path.join(tmp, rel), "rb") as fh:
                return fh.read().decode("utf-8")

        def patch(name, body, part="PT"):
            p = os.path.join(tmp, name)
            with open(p, "w", encoding="utf-8", newline="\n") as fh:
                fh.write("=== MT-PATCH v1 | part %s | chunk 1/1 ===\n%s=== END-CHUNK 1/1 ===\n"
                         "=== MT-TESTS ===\nQUICK:\n@@@ EDIT never/parsed.py\n" % (part, body))
            return p

        w("a.py", "def f():\n    x = 1\n    return x\n\ndef g():\n    x = 1\n    return x\n", crlf=True)
        w("b.txt", "one\ntwo\nthree\n")
        # 1) anchor disambiguation + CRLF preserved + NEW + sequential edits + fences ignored
        p1 = patch("p1.txt",
                   "```\n@@@ EDIT a.py\n@@ ANCHOR\ndef g():\n@@ BEFORE\n    x = 1\n@@ AFTER\n    x = 2\n    y = 3\n@@@ END\n```\n"
                   "@@@ EDIT a.py\n@@ ANCHOR\n    x = 2\n@@ BEFORE\n    y = 3\n@@ AFTER\n    y = 4\n@@@ END\n"
                   "@@@ NEW sub/n.py\nprint('hi')\n```\nkeep fence in content\n```\n@@@ END\n"
                   "@@@ DELETE b.txt\n@@@ END\n")
        assert run([p1], tmp, True, "lf", False, True) == 0
        assert rd("a.py").count("x = 2") == 0, "check mode wrote!"
        assert run([p1], tmp, False, "lf", False, True) == 0
        a = rd("a.py")
        assert "    x = 2\r\n    y = 4\r\n" in a and a.count("\r\n") == 8, repr(a)
        assert a.split("def g")[0].count("x = 1") == 1, "wrong function edited"
        assert rd("sub/n.py") == "print('hi')\n```\nkeep fence in content\n```\n"
        assert not os.path.exists(os.path.join(tmp, "b.txt"))
        assert os.path.isfile(os.path.join(tmp, "handoff", "backup", "PT", "a.py"))
        # 2) idempotent re-run (single, non-chained edits + NEW + DELETE)
        p1b = patch("p1b.txt",
                    "@@@ EDIT a.py\n@@ ANCHOR\n    x = 2\n@@ BEFORE\n    y = 3\n@@ AFTER\n    y = 4\n@@@ END\n"
                    "@@@ NEW sub/n.py\nprint('hi')\n```\nkeep fence in content\n```\n@@@ END\n"
                    "@@@ DELETE b.txt\n@@@ END\n")
        assert run([p1b], tmp, False, "lf", False, True) == 0
        # 3) ambiguity + atomicity: first edit valid, second ambiguous -> nothing written
        before = rd("a.py")
        p2 = patch("p2.txt",
                   "@@@ EDIT a.py\n@@ ANCHOR\ndef f():\n@@ BEFORE\n    return x\n@@ AFTER\n    return x + 1\n@@@ END\n"
                   "@@@ EDIT a.py\n@@ ANCHOR\n\n@@ BEFORE\n    return x\n@@ AFTER\n    return 0\n@@@ END\n")
        assert run([p2], tmp, False, "lf", False, True) == 3
        assert rd("a.py") == before, "partial write!"
        ef = os.path.join(tmp, "handoff", "PT_apply_errors.txt")
        assert os.path.isfile(ef) and "ACTUAL FILE EXCERPT" in open(ef, encoding="utf-8").read()
        # 4) not found + anchor mismatch
        p3 = patch("p3.txt", "@@@ EDIT a.py\n@@ ANCHOR\nnope\n@@ BEFORE\n    x = 1\n@@ AFTER\n    x = 9\n@@@ END\n")
        assert run([p3], tmp, True, "lf", False, True) == 3
        p4 = patch("p4.txt", "@@@ EDIT a.py\n@@ ANCHOR\ndef f():\n@@ BEFORE\n    zzz\n@@ AFTER\n    q\n@@@ END\n")
        assert run([p4], tmp, True, "lf", False, True) == 3
        # 5) path safety + existing NEW without overwrite
        p5 = patch("p5.txt", "@@@ NEW ../evil.py\nx\n@@@ END\n")
        assert run([p5], tmp, True, "lf", False, True) == 3
        p6 = patch("p6.txt", "@@@ NEW a.py\nx\n@@@ END\n")
        assert run([p6], tmp, True, "lf", False, True) == 3
        # 6) truncation / missing chunk detection
        bad = os.path.join(tmp, "bad.txt")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("=== MT-PATCH v1 | part PT | chunk 1/2 ===\n@@@ NEW z.py\nx\n@@@ END\n=== END-CHUNK 1/2 ===\n")
        assert run([bad], tmp, True, "lf", False, True) == 3
        bad2 = os.path.join(tmp, "bad2.txt")
        with open(bad2, "w", encoding="utf-8") as fh:
            fh.write("=== MT-PATCH v1 | part PT | chunk 1/1 ===\n@@@ NEW z.py\nx\n")
        assert run([bad2], tmp, True, "lf", False, True) == 3
        # 7) BOF anchor
        w("c.txt", "first\nsecond\n")
        p7 = patch("p7.txt", "@@@ EDIT c.txt\n@@ ANCHOR\n<BOF>\n@@ BEFORE\nfirst\n@@ AFTER\nFIRST\n@@@ END\n")
        assert run([p7], tmp, False, "lf", False, True) == 0 and rd("c.txt") == "FIRST\nsecond\n"
        out("apply_edits.py SELFTEST OK")
        return 0
    except AssertionError as e:
        out("apply_edits.py SELFTEST FAILED: %s" % e)
        return 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Apply MT-PATCH edits (all-or-nothing)")
    ap.add_argument("files", nargs="*")
    ap.add_argument("--root")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--new-eol", default="lf", choices=["lf", "crlf"])
    ap.add_argument("--overwrite", action="store_true")
    ap.add_argument("--no-backup", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    ns = ap.parse_args(argv)
    if ns.selftest:
        return selftest()
    if not ns.files:
        out("apply_edits: give the patch file(s), e.g. handoff/P05_claude.txt")
        return 1
    return run(ns.files, find_root(ns.root), ns.check, ns.new_eol, ns.overwrite, not ns.no_backup)


if __name__ == "__main__":
    sys.exit(main())
