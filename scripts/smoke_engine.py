#!/usr/bin/env python3
"""P23A smoke test: Arabic shaping report, then --serve: hello, a 1.5 s render, EOF shutdown. Exit 0 = pass."""
import argparse
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def find_ffmpeg(exe):
    name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
    if exe is not None:
        bundled = exe.parent / "bin" / name
        check(bundled.is_file(), f"bundled ffmpeg missing: {bundled}")
        return str(bundled)
    local = [p for p in (ROOT / name, ROOT / "ffmpeg" / "bin" / name, ROOT / "bin" / name) if p.is_file()]
    found = shutil.which("ffmpeg") or (str(local[0]) if local else None)
    check(found, "ffmpeg not found")
    return found


def arabic_check(cmd, expect_raqm):
    r = subprocess.run(cmd + ["--check-arabic"], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=120)
    lines = r.stdout.strip().splitlines()
    check(lines, "no Arabic report: " + r.stderr[-1500:])
    rep = json.loads(lines[-1])
    print("arabic:", json.dumps(rep))
    check(r.returncode == 0, "Arabic text is not shaped")
    if expect_raqm:
        check(rep["mode"] == "raqm" and rep["raqm_shaped"], "raqm expected but it is not active")


def spawn_check(cmd):
    r = subprocess.run(cmd + ["--check-spawn"], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=120)
    lines = r.stdout.strip().splitlines()
    check(lines, "no spawn report: " + r.stderr[-1500:])
    rep = json.loads(lines[-1])
    print("spawn:", json.dumps(rep))
    check(rep.get("ok") is True and r.returncode == 0, f"the engine cannot spawn ffprobe: {rep.get('error')}")


def serve_and_render(cmd, job, out, timeout):
    errlog = tempfile.TemporaryFile()
    proc = subprocess.Popen(cmd + ["--serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errlog)
    lines = queue.Queue()
    end = time.monotonic() + timeout

    def pump():
        for raw in proc.stdout:
            lines.put(raw)
        lines.put(None)

    def send(msg):
        proc.stdin.write((json.dumps(msg) + "\n").encode("utf-8"))
        proc.stdin.flush()

    def recv():
        try:
            raw = lines.get(timeout=max(0.1, end - time.monotonic()))
        except queue.Empty:
            raise RuntimeError("timed out waiting for the sidecar")
        check(raw is not None, "the sidecar closed stdout")
        return json.loads(raw.decode("utf-8"))

    threading.Thread(target=pump, daemon=True).start()
    try:
        send({"id": 1, "method": "hello"})
        msg = recv()
        res = msg.get("result") or {}
        check(msg.get("id") == 1 and res.get("protocol_version") == 1, f"bad hello: {msg}")
        check(res.get("ffmpeg"), "hello reports no ffmpeg")
        print("hello: ok")
        spawn_check(cmd)
        send({"id": 2, "method": "render", "params": {"job": job}})
        errors = []
        while True:
            msg = recv()
            if msg.get("id") == 2:
                check("error" not in msg, f"render refused: {msg}")
            elif msg.get("event") == "error":
                errors.append(msg)
            elif msg.get("event") == "state" and msg.get("state") in ("done", "error", "cancelled"):
                if msg["state"] != "done":
                    for ev in errors:
                        tb = (ev.get("details") or {}).get("traceback")
                        if tb:
                            sys.stderr.write(f"--- traceback of {ev.get('code')}: {ev.get('message')} ---\n{tb}\n")
                check(msg["state"] == "done",
                      f"render {msg['state']}: {[(e.get('code'), e.get('message')) for e in errors]}")
                break
        check(out.is_file() and out.stat().st_size > 0, "the render produced no output")
        print(f"render: ok ({out.stat().st_size} bytes)")
        proc.stdin.close()
        check(proc.wait(timeout=30) == 0, "the sidecar did not exit cleanly")
    except BaseException:
        errlog.seek(0)
        sys.stderr.write(errlog.read()[-3000:].decode("utf-8", "replace"))
        raise
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        errlog.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--exe", default=str(ROOT / "dist" / "engine" / "engine.exe"))
    ap.add_argument("--python", action="store_true", help="test `python montage.py` instead of the exe")
    ap.add_argument("--expect-raqm", action="store_true")
    ap.add_argument("--job", help="use this *_job.json instead of the built-in tiny job")
    ap.add_argument("--timeout", type=float, default=180)
    args = ap.parse_args()
    exe = None if args.python else Path(args.exe).resolve()
    work = Path(tempfile.mkdtemp(prefix="mt_smoke_"))
    try:
        check(exe is None or exe.is_file(), f"engine not found: {exe}")
        cmd = [sys.executable, str(ROOT / "montage.py")] if exe is None else [str(exe)]
        arabic_check(cmd, args.expect_raqm)
        out = work / "out.mp4"
        if args.job:
            job = json.loads(Path(args.job).read_text(encoding="utf-8-sig"))
        else:
            clip = work / "clip.mp4"
            subprocess.run([find_ffmpeg(exe), "-v", "error", "-y", "-f", "lavfi", "-i",
                            "testsrc=size=320x180:rate=30:duration=1.5", "-c:v", "mpeg4",
                            "-pix_fmt", "yuv420p", str(clip)], check=True, timeout=60)
            job = {"schema_version": 1, "template_id": 4, "canvas": [360, 640],
                   "background": {"type": "color", "value": "#101828"}, "video": str(clip),
                   "video_box": {"x": 20, "y": 230, "w": 320, "h": 180, "fit": "fit"}, "layers": []}
        job.update(output=str(out), preview=1.5)
        serve_and_render(cmd, job, out, args.timeout)
    except Exception as e:
        print(f"SMOKE FAIL: {e}")
        return 1
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("SMOKE PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
