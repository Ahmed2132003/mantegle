"""P54: the scripted end-to-end matrix.

One command, four legs, each of which can be run on its own (`--only engine|server|desktop|mobile`). Every leg prints a line per
check and the run ends with a total; a failure is an exit code, not a sentence.

  engine   every template x three canvases, with a brand kit: the job validates and a still renders at the size asked
  server   the API's own smoke: health, readiness, the OpenAPI schema, and the guard on a project route
  desktop  the desktop test suite and type check (headless: jsdom, no display)
  mobile   flutter analyze + flutter test, when a Flutter SDK is on this machine

What it cannot do here: drive the real Electron window. There is no display and no Playwright browser in this sandbox, so the
desktop leg is the suite, not a click-through.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

TEMPLATES = [1, 2, 3, 5]   # id 4 is the registry's "Custom" entry and has no manifest
CUSTOM_ID = 4
CANVASES = [(1080, 1920), (1920, 1080), (1080, 1080)]
BRAND = {"format": "mtbrand", "format_version": 1, "name": "Ahmed", "role": "Developer",
         "tagline": "I build things", "colours": {"accent": "#F56D1F", "background": "#101820", "text": "#FFFFFF"},
         "fonts": {}}


def _job(template, canvas):
    w, h = canvas
    return {"schema_version": 1, "template": template, "canvas": [w, h],
            "video_box": {"x": 0, "y": int(h * 0.25), "w": w, "h": int(h * 0.5), "mode": "fit"},
            "background": {"type": "color", "value": "#101820"},
            "layers": [], "output": "e2e-out.mp4"}


def leg_engine(results):
    from PIL import Image
    from mt.engine import api, packs, schema
    work = Path(tempfile.mkdtemp(prefix="e2e-engine-"))
    for template in TEMPLATES:
        for canvas in CANVASES:
            job = _job(template, canvas)
            issues = [i for i in schema.validate_job(job) if getattr(i, "severity", "error") == "error"]
            results.append(("engine t%d %dx%d validates" % (template, canvas[0], canvas[1]), not issues, str(issues[:2])))
            if issues:
                continue
            out = work / ("t%d-%dx%d.png" % (template, canvas[0], canvas[1]))
            try:
                api.render_still(job, 0.0, str(out))
                with Image.open(out) as image:
                    size = image.size
                ok = size == tuple(canvas) and out.stat().st_size > 2000
                results.append(("engine t%d %dx%d still" % (template, canvas[0], canvas[1]), ok,
                                "size=%s bytes=%d" % (size, out.stat().st_size)))
            except Exception as exc:                                  # noqa: BLE001 - the point is to report it
                results.append(("engine t%d %dx%d still" % (template, canvas[0], canvas[1]), False,
                                "%s: %s" % (type(exc).__name__, exc)))

    for template in TEMPLATES:
        try:
            applied = api.apply_brand(_job(template, (1080, 1920)), BRAND, template)
            placed = [(item["token"], item["path"]) for item in applied["applied"]]
            results.append(("engine t%d brand applied" % template, True,
                            "placed=%s skipped=%s" % (placed, applied["skipped"])))
        except api.EngineError as exc:
            results.append(("engine t%d brand applied" % template, exc.code == "BRAND_NO_TEMPLATE",
                            "%s (no manifest for this template)" % exc.code))

    # id 4 is the app's own "Custom" entry: it must say it has no manifest rather than pretend
    try:
        api.apply_brand(_job(CUSTOM_ID, (1080, 1920)), BRAND, CUSTOM_ID)
        results.append(("engine custom template (id 4) refuses a brand", False, "it accepted one"))
    except api.EngineError as exc:
        results.append(("engine custom template (id 4) refuses a brand", exc.code == "MANIFEST_UNKNOWN_TEMPLATE", exc.code))

    pack = work / "e2e.mtpack"
    packs.export_pack(pack, "E2E", [{"name": "Orange", "template": 3, "cfg": {"accent": "#F56D1F"}}],
                      license="CC-BY-4.0")
    back = packs.read_pack(pack, into=work / "installed")
    ok = (back["document"]["license"] == "CC-BY-4.0" and (work / "installed" / "styles" / "Orange.json").is_file())
    results.append(("engine pack export -> install", ok, "styles=%s" % list(back["styles"])))


def leg_server(results):
    # the API only answers a host it is told about, exactly as in deployment
    env = dict(os.environ, DJANGO_SECRET_KEY="e2e-matrix", DJANGO_ALLOWED_HOSTS="127.0.0.1,localhost")
    code = (
        "import django, os\n"
        "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')\n"
        "django.setup()\n"
        "from django.test import Client\n"
        "import json\n"
        "c = Client(SERVER_NAME='localhost')\n"
        "out = {}\n"
        "for name, path in [('health', '/api/health/'), ('ready', '/api/ready/'), ('schema', '/api/schema/')]:\n"
        "    out[name] = c.get(path).status_code\n"
        "out['projects_unauthenticated'] = c.get('/api/projects/').status_code\n"
        "print('RESULT ' + json.dumps(out))\n"
    )
    proc = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT / "server"), env=env,
                          capture_output=True, text=True, timeout=180)
    line = next((l for l in proc.stdout.splitlines() if l.startswith("RESULT ")), None)
    if line is None:
        results.append(("server smoke", False, (proc.stderr or proc.stdout).strip()[-200:] or "no output"))
        return
    data = json.loads(line[len("RESULT "):])
    results.append(("server health 200", data.get("health") == 200, str(data.get("health"))))
    results.append(("server ready 200", data.get("ready") == 200, str(data.get("ready"))))
    results.append(("server openapi schema 200", data.get("schema") == 200, str(data.get("schema"))))
    results.append(("server project list refuses an anonymous caller",
                    data.get("projects_unauthenticated") in (401, 403), str(data.get("projects_unauthenticated"))))


def _run(results, label, cmd, cwd, timeout):
    try:
        proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        results.append((label, False, "not installed here"))
        return
    except subprocess.TimeoutExpired:
        results.append((label, False, "timed out"))
        return
    tail = (proc.stdout or proc.stderr).strip().splitlines()[-1:] or [""]
    results.append((label, proc.returncode == 0, tail[0][:120]))


def leg_desktop(results):
    desktop = ROOT / "desktop"
    if not (desktop / "node_modules").is_dir():
        results.append(("desktop tests", False, "no node_modules: run npm install"))
        return
    _run(results, "desktop vitest", ["npx", "vitest", "run"], desktop, 900)
    _run(results, "desktop tsc", ["./node_modules/.bin/tsc", "--noEmit"], desktop, 600)


def leg_mobile(results):
    mobile = ROOT / "mobile"
    if not mobile.is_dir():
        results.append(("mobile", False, "no mobile folder"))
        return
    flutter = os.environ.get("FLUTTER") or str(Path.home() / "flutter" / "bin" / "flutter")
    if not Path(flutter).exists():
        results.append(("mobile analyze", False, "no Flutter SDK here (set FLUTTER=...)"))
        return
    _run(results, "mobile analyze", [flutter, "analyze"], mobile, 900)
    _run(results, "mobile test", [flutter, "test"], mobile, 1800)


LEGS = {"engine": leg_engine, "server": leg_server, "desktop": leg_desktop, "mobile": leg_mobile}


def main(argv=None):
    parser = argparse.ArgumentParser(description="P54 end-to-end matrix")
    parser.add_argument("--only", choices=sorted(LEGS), action="append", help="run one leg (repeatable); default is all")
    parser.add_argument("--json", action="store_true", help="print the results as JSON")
    args = parser.parse_args(argv)
    chosen = args.only or ["engine", "server", "desktop", "mobile"]
    results = []
    for name in chosen:
        LEGS[name](results)
    if args.json:
        print(json.dumps([{"check": c, "ok": ok, "detail": d} for c, ok, d in results], indent=1))
    else:
        for check, ok, detail in results:
            print(("PASS  " if ok else "FAIL  ") + check + (" | " + str(detail) if detail else ""))
    failed = [c for c, ok, _ in results if not ok]
    print("\nTOTAL %d checks, %d failed%s" % (len(results), len(failed), (": " + "; ".join(failed)) if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
