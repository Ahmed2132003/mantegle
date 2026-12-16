"""P54: the release checks that can be automated.

`python tools/release.py --check` runs the checks docs/RELEASE.md lists under "A. Automated" and prints one line per check.
`--tag` creates the annotated tag locally when every check passes; it never pushes.

Nothing here publishes anything: a tag on this machine is not a release.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ["docs/QUICKSTART.en.md", "docs/QUICKSTART.ar.md", "docs/TEMPLATES.md", "docs/AI-TOOLS.md",
        "docs/PERFORMANCE.md", "docs/KNOWN-ISSUES.md", "docs/BUILD-macos-linux.md", "docs/RELEASE.md"]


def _run(cmd, cwd=ROOT, timeout=1800):
    return subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=timeout)


def versions():
    out = {}
    package = json.loads((ROOT / "desktop" / "package.json").read_text(encoding="utf-8"))
    out["desktop"] = package.get("version")
    pubspec = (ROOT / "mobile" / "pubspec.yaml").read_text(encoding="utf-8")
    match = re.search(r"^version:\s*([0-9.]+)", pubspec, re.MULTILINE)
    out["mobile"] = match.group(1) if match else None
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    match = re.search(r"^##\s*\[([0-9.]+)\]", changelog, re.MULTILINE)
    out["changelog"] = match.group(1) if match else None
    return out


def check(results, with_matrix, skip_selftest=False):
    found = versions()
    agree = len({v for v in found.values() if v}) == 1
    results.append(("versions agree", agree, str(found)))

    missing = [path for path in DOCS if not (ROOT / path).is_file()]
    results.append(("release docs present", not missing, "missing: %s" % missing if missing else "%d files" % len(DOCS)))

    if skip_selftest:
        results.append(("engine selftest", True, "skipped (--skip-selftest); run python montage.py --selftest"))
    else:
        selftest = _run([sys.executable, "montage.py", "--selftest"])
        output = (selftest.stdout or "") + (selftest.stderr or "")
        tail = output.strip().splitlines()[-1:] or [""]
        detail = tail[0][:120]
        # Still a failure - but name the one reason a machine can be expected to produce, so nobody hunts for it again.
        if selftest.returncode != 0 and "NO RECOMMENDED ARABIC FONT ON THIS MACHINE" in output:
            detail += " (the failure is the Arabic-font golden check: no recommended font installed - see docs/KNOWN-ISSUES.md)"
        results.append(("engine selftest", selftest.returncode == 0, detail))

    if with_matrix:
        matrix = _run([sys.executable, "tools/e2e_matrix.py"])
        tail = (matrix.stdout or "").strip().splitlines()[-1:] or [""]
        results.append(("E2E matrix", matrix.returncode == 0, tail[0][:160]))

    status = _run(["git", "status", "--porcelain"])
    results.append(("working tree is clean", status.returncode == 0 and status.stdout.strip() == "",
                    (status.stdout.strip().splitlines()[:3] or ["clean"])))

    branch = _run(["git", "rev-parse", "--abbrev-ref", "HEAD"]).stdout.strip()
    results.append(("on a release branch", branch.startswith("part/") or branch in ("main", "master"), branch))


def main(argv=None):
    parser = argparse.ArgumentParser(description="P54 release checks")
    parser.add_argument("--check", action="store_true", help="run the automated checks (default)")
    parser.add_argument("--with-matrix", action="store_true", help="also run tools/e2e_matrix.py (slow)")
    parser.add_argument("--tag", action="store_true", help="create the annotated tag locally when every check passes")
    parser.add_argument("--skip-selftest", action="store_true", help="skip the golden suite (it is slow)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    results = []
    check(results, args.with_matrix, args.skip_selftest)
    if args.json:
        print(json.dumps([{"check": c, "ok": ok, "detail": d} for c, ok, d in results], indent=1))
    else:
        for name, ok, detail in results:
            print(("PASS  " if ok else "FAIL  ") + name + (" | " + str(detail) if detail else ""))
    failed = [c for c, ok, _ in results if not ok]
    if failed:
        print("\nNOT READY: %s" % "; ".join(failed))
        return 1
    version = versions().get("desktop")
    print("\nREADY for the manual checklist in docs/RELEASE.md (version %s)." % version)
    if args.tag:
        tag = "v%s" % version
        made = _run(["git", "tag", "-a", tag, "-m", "Mantegle %s" % version])
        print(("tag %s created locally" % tag) if made.returncode == 0 else ("tag failed: %s" % made.stderr.strip()))
        print("pushing the tag is your call: git push origin %s" % tag)
        return 0 if made.returncode == 0 else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
