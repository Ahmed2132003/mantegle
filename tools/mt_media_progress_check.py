#!/usr/bin/env python3
"""Standalone check (plain python, no pytest): the slow media RPC methods emit progress events (docs/RPC.md).

Creates a tiny lavfi clip with ffmpeg, sends make_proxy / thumbnails / waveform requests through the real Server.handle
(a Server whose emit() collects every protocol object) and asserts, per method:
  - at least one {"event": "progress"} carrying the request id, the method name, the echoed progressId and 0 <= pct <= 100
  - exactly one response with the unchanged result fields, delivered after the last progress event
  - a second (cached) call still answers correctly and never reports a progressId it was not given
Run from the repo root:  python tools/mt_media_progress_check.py"""
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def fail(msg):
    print("FAIL: " + msg)
    sys.exit(1)


def call(rpc, method, params, rid):
    """One request through the real dispatch (slow methods run on their own thread). -> every object that was emitted."""
    msgs = []
    srv = rpc.Server(io.StringIO())
    srv.emit = msgs.append
    srv.handle(json.dumps({"id": rid, "method": method, "params": params}))
    for t in list(srv.threads):
        t.join(180)
        if t.is_alive():
            fail(f"{method}: the request did not finish within 180 s")
    return msgs


def check_case(rpc, method, params, key, rid, cache):
    pid = f"pg{rid}"
    msgs = call(rpc, method, dict(params, cache_dir=str(cache), progressId=pid), rid)
    answers = [m for m in msgs if m.get("id") == rid]
    if len(answers) != 1 or "result" not in answers[0]:
        fail(f"{method}: expected exactly one result response, got {answers!r}")
    if msgs[-1] is not answers[0]:
        fail(f"{method}: the response must come after the last progress event")
    result = answers[0]["result"]
    if key not in result or result.get("cached") is not False:
        fail(f"{method}: unexpected result {str(result)[:200]}")
    events = [m for m in msgs if m.get("event") == "progress"]
    if not events:
        fail(f"{method}: no progress event was emitted")
    for e in events:
        if e.get("requestId") != rid or e.get("method") != method or e.get("progressId") != pid:
            fail(f"{method}: wrong event identity {e!r}")
        pct = e.get("pct")
        if isinstance(pct, bool) or not isinstance(pct, (int, float)) or not 0 <= pct <= 100:
            fail(f"{method}: pct out of range in {e!r}")
    again = call(rpc, method, dict(params, cache_dir=str(cache)), rid + 100)
    done = [m for m in again if m.get("id") == rid + 100]
    if len(done) != 1 or "result" not in done[0] or done[0]["result"].get("cached") is not True:
        fail(f"{method}: the cached call did not answer from the cache: {done!r}")
    for e in again:
        if e.get("event") == "progress" and ("progressId" in e or e.get("requestId") != rid + 100):
            fail(f"{method}: a call without progressId reported one: {e!r}")
    print(f"ok   {method}: {len(events)} progress event(s), last {events[-1]['pct']}%")


def main():
    from mt import common
    from mt.rpc import server as rpc
    if not (common.FFMPEG and common.FFPROBE):
        fail("ffmpeg / ffprobe not found")
    with tempfile.TemporaryDirectory(prefix="mt_progress_") as tmp:
        base = Path(tmp)
        clip, cache = base / "clip.mp4", base / "cache"
        cache.mkdir()
        r = subprocess.run([common.FFMPEG, "-hide_banner", "-v", "error", "-y",
                            "-f", "lavfi", "-i", "testsrc=duration=3:size=160x120:rate=25",
                            "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)],
                           capture_output=True, text=True)
        if r.returncode != 0 or not clip.is_file():
            fail("could not create the test clip: " + r.stderr[-300:])
        cases = [("make_proxy", {"src": str(clip), "height": 90}, "path"),
                 ("thumbnails", {"src": str(clip), "n": 4, "height": 60}, "path"),
                 ("waveform", {"src": str(clip), "buckets": 50}, "peaks")]
        for i, (method, params, key) in enumerate(cases, start=1):
            check_case(rpc, method, params, key, i, cache)
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
