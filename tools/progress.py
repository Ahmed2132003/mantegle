#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""progress.py - Mantegle 3-Tool Protocol v1 progress keeper (stdlib only).

  python tools/progress.py --init                      create docs/progress/ (one file per part: no merge conflicts)
  python tools/progress.py --status                    table of every part
  python tools/progress.py --next                      parts that can be started now
  python tools/progress.py --add-report FILE [--part P05]   record Claude's MT-REPORT (STATE -> APPLIED/PARTIAL/FAILED)
  python tools/progress.py --set P05 VERIFIED [--note "..."]
  python tools/progress.py --selftest

Statuses: TODO | APPLIED | VERIFIED | PARTIAL | FAILED.   A part is startable when all its
deps are VERIFIED and it is TODO / PARTIAL / FAILED.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
import shutil

STATUSES = ("TODO", "APPLIED", "VERIFIED", "PARTIAL", "FAILED")
REQUIRED = ("SUMMARY", "FILES", "INTERFACES", "DECISIONS", "DEVIATIONS", "TESTS", "CARRY-OVER", "RISKS")
MAP = {"DONE": "APPLIED", "PARTIAL": "PARTIAL", "BLOCKED": "FAILED"}


def out(m=""):
    try:
        print(m)
    except UnicodeEncodeError:
        print(m.encode("ascii", "replace").decode())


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


def load_parts(root):
    p = os.path.join(root, "docs", "PARTS.json")
    with open(p, encoding="utf-8") as fh:
        return json.load(fh)["parts"]


def pdir(root):
    return os.path.join(root, "docs", "progress")


def read_all(root):
    """docs/progress/<ID>.md -> {id: (status, lines)}. One file per part = no merge conflicts between parallel parts."""
    res = {}
    d = pdir(root)
    if not os.path.isdir(d):
        return res
    for fn in sorted(os.listdir(d)):
        m = re.match(r"^(P\d{2}[A-Z]?)\.md$", fn)
        if not m:
            continue
        lines = open(os.path.join(d, fn), encoding="utf-8").read().replace("\r\n", "\n").rstrip("\n").split("\n")
        st = re.search(r"STATUS: (\w+)", lines[0] if lines else "")
        res[m.group(1)] = (st.group(1) if st else "TODO", lines)
    return res


def write_part(root, pid, lines):
    os.makedirs(pdir(root), exist_ok=True)
    with open(os.path.join(pdir(root), pid + ".md"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines).rstrip("\n") + "\n")


def today():
    return datetime.date.today().isoformat()


def set_status(root, parts, pid, status, note=None):
    if pid not in [p["id"] for p in parts]:
        raise SystemExit("unknown part %s" % pid)
    if status not in STATUSES:
        raise SystemExit("status must be one of %s" % ", ".join(STATUSES))
    title = next(p["title"] for p in parts if p["id"] == pid)
    cur = read_all(root).get(pid)
    lines = list(cur[1]) if cur else ["## %s - %s - STATUS: TODO" % (pid, title)]
    lines[0] = "## %s - %s - STATUS: %s (%s)" % (pid, title, status, today())
    if note:
        lines.append("- note (%s): %s" % (today(), note))
    write_part(root, pid, lines)


def extract_report(text):
    text = text.replace("\r\n", "\n")
    m = re.search(r"^=== MT-REPORT ===\s*\n(.*?)^=== MT-END ===", text, re.S | re.M)
    if not m:
        raise SystemExit("no '=== MT-REPORT === ... === MT-END ===' block found (answer cut off?)")
    return m.group(1).rstrip("\n")


def parse_report(body):
    fields, cur = {}, None
    for ln in body.split("\n"):
        m = re.match(r"^([A-Z][A-Z-]+):\s?(.*)$", ln)
        if m and m.group(1) in ("PART", "STATUS") + REQUIRED:
            cur = m.group(1)
            fields[cur] = [m.group(2)]
        elif cur:
            fields[cur].append(ln)
    return {k: "\n".join(v).strip() for k, v in fields.items()}


def add_report(root, parts, file, part_arg):
    body = extract_report(open(file, encoding="utf-8", errors="replace").read())
    f = parse_report(body)
    pid = part_arg or f.get("PART", "").strip()
    if not pid:
        raise SystemExit("report has no PART: line (or pass --part)")
    if f.get("PART") and part_arg and f["PART"].strip() != part_arg:
        raise SystemExit("report says PART %s but you passed %s" % (f["PART"], part_arg))
    miss = [k for k in REQUIRED if not f.get(k)]
    st = f.get("STATUS", "").strip().upper()
    if st not in MAP:
        miss.append("STATUS(DONE|PARTIAL|BLOCKED)")
    if miss:
        raise SystemExit("report is missing/empty field(s): %s - ask Claude to resend the REPORT only" % ", ".join(miss))
    title = next((p["title"] for p in parts if p["id"] == pid), None)
    if title is None:
        raise SystemExit("unknown part %s" % pid)
    new = MAP[st]
    write_part(root, pid, ["## %s - %s - STATUS: %s (%s)" % (pid, title, new, today())] + [
        ln for ln in body.split("\n") if not re.match(r"^(PART|STATUS):", ln)])
    return pid, new


def startable(parts, state):
    st = lambda i: state.get(i, ("TODO", []))[0]
    return [p for p in parts if st(p["id"]) in ("TODO", "PARTIAL", "FAILED")
            and all(st(d) == "VERIFIED" for d in p["deps"])]


def cmd(ns):
    root = find_root(ns.root)
    parts = load_parts(root)
    if ns.init:
        os.makedirs(pdir(root), exist_ok=True)
        out("ready: %s (%d parts)" % (pdir(root), len(parts)))
        return 0
    state = read_all(root)
    if ns.status:
        for p in parts:
            out("%-5s %-9s %s" % (p["id"], state.get(p["id"], ("TODO", []))[0], p["title"]))
        return 0
    if ns.next:
        sp = startable(parts, state)
        if not sp:
            out("nothing startable (verify the parts in progress, or everything is done)")
        for p in sp:
            out("%-5s %-8s phase %s  %s" % (p["id"], state.get(p["id"], ("TODO", []))[0], p["phase"], p["title"]))
        return 0
    if ns.add_report:
        pid, new = add_report(root, parts, ns.add_report, ns.part)
        out("recorded report for %s -> %s  (docs/progress/%s.md)" % (pid, new, pid))
        return 0
    if ns.set:
        set_status(root, parts, ns.set[0], ns.set[1].upper(), ns.note)
        out("%s -> %s" % (ns.set[0], ns.set[1].upper()))
        return 0
    out("nothing to do (see --help)")
    return 1


def selftest():
    tmp = tempfile.mkdtemp(prefix="progress_selftest_")
    try:
        os.makedirs(os.path.join(tmp, "docs"))
        parts = [{"id": "P00", "title": "setup", "phase": 1, "deps": []},
                 {"id": "P01", "title": "one", "phase": 1, "deps": ["P00"]},
                 {"id": "P02", "title": "two", "phase": 1, "deps": ["P01"]}]
        json.dump({"parts": parts}, open(os.path.join(tmp, "docs", "PARTS.json"), "w"))

        def run(*a):
            return main(["--root", tmp] + list(a))
        assert run("--init") == 0
        assert [p["id"] for p in startable(parts, read_all(tmp))] == ["P00"]
        assert run("--set", "P00", "verified") == 0
        assert [p["id"] for p in startable(parts, read_all(tmp))] == ["P01"]
        rep = ("=== MT-PATCH v1 | part P01 | chunk 1/1 ===\n=== END-CHUNK 1/1 ===\n=== MT-REPORT ===\nPART: P01\n"
               "STATUS: PARTIAL\nSUMMARY: did half\nFILES: a.py (new)\nINTERFACES: f(x)->y\nDECISIONS: none\n"
               "DEVIATIONS: none\nTESTS: t1\nCARRY-OVER: the other half\nRISKS: none\n=== MT-END ===\n")
        rp = os.path.join(tmp, "r.txt")
        open(rp, "w").write(rep)
        assert run("--add-report", rp) == 0
        st = read_all(tmp)
        assert st["P01"][0] == "PARTIAL" and "CARRY-OVER: the other half" in "\n".join(st["P01"][1])
        assert [p["id"] for p in startable(parts, st)] == ["P01"], "PARTIAL must stay startable"
        open(rp, "w").write(rep.replace("STATUS: PARTIAL", "STATUS: DONE").replace("the other half", "none"))
        assert run("--add-report", rp) == 0
        assert read_all(tmp)["P01"][0] == "APPLIED"
        assert run("--set", "P01", "VERIFIED", "--note", "ok") == 0
        st = read_all(tmp)
        assert st["P01"][0] == "VERIFIED" and st["P01"][1][0].count("## P01") == 1 and len(st["P01"][1]) >= 8
        assert [p["id"] for p in startable(parts, st)] == ["P02"]
        open(rp, "w").write(rep.replace("RISKS: none\n", ""))
        try:
            run("--add-report", rp)
            assert False, "incomplete report accepted"
        except SystemExit as e:
            assert "RISKS" in str(e)
        out("progress.py SELFTEST OK")
        return 0
    except AssertionError as e:
        out("progress.py SELFTEST FAILED: %s" % e)
        return 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Mantegle progress keeper")
    ap.add_argument("--root")
    ap.add_argument("--init", action="store_true")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--next", action="store_true")
    ap.add_argument("--add-report", metavar="FILE")
    ap.add_argument("--part")
    ap.add_argument("--set", nargs=2, metavar=("PART", "STATUS"))
    ap.add_argument("--note")
    ap.add_argument("--selftest", action="store_true")
    ns = ap.parse_args(argv)
    if ns.selftest:
        return selftest()
    return cmd(ns)


if __name__ == "__main__":
    sys.exit(main())
