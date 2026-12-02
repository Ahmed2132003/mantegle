"""mt.engine.media_selftest - body of the P09 selftest (registered in mt/selftest.py): mt.engine.media against synthetic ffmpeg media
(lavfi testsrc2 + sine, 2 s, 320x240). Cache-hit cases spy on media._run_tool / media._probe_raw to prove ffmpeg is NOT launched."""
import contextlib
import inspect
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


def _recorder(rec):
    """The signature of rec is not visible from here: call rec(label, ok) unless its first parameter is named like a flag."""
    try:
        first = next(iter(inspect.signature(rec).parameters), "")
    except (TypeError, ValueError):
        first = ""
    flag_first = first in ("ok", "cond", "condition", "passed", "success", "result")

    def R(cid, ok, detail=""):
        label = cid + (" - " + str(detail) if detail else "")
        if flag_first:
            rec(bool(ok), label)
        else:
            rec(label, bool(ok))
    return R


def _clip(ffmpeg, path, dur=2, size="320x240", rate=25, audio=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size={size}:rate={rate}:duration={dur}"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}"]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p"] + (["-c:a", "aac"] if audio else ["-an"]) + [str(path)]
    subprocess.run(cmd, check=True, capture_output=True)


def _wav(ffmpeg, path, expr):
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", expr, "-t", "1", str(path)], check=True, capture_output=True)


@contextlib.contextmanager
def _spy(mod, name):
    orig = getattr(mod, name)
    calls = []

    def wrapper(*a, **k):
        calls.append(a[0] if a else None)
        return orig(*a, **k)
    setattr(mod, name, wrapper)
    try:
        yield calls
    finally:
        setattr(mod, name, orig)


def run_p09(rec):
    from mt import common as C
    from mt.engine import CancelToken, EngineError, RenderCancelled, media
    from mt.engine.events import validate_event
    R = _recorder(rec)
    if not (C.FFMPEG and C.FFPROBE):
        R("P09-ENV-01", False, "ffmpeg/ffprobe not found")
        return
    tmp = Path(tempfile.mkdtemp(prefix="p09_"))
    S = {}

    def need(cond, msg="assertion failed"):
        if not cond:
            raise AssertionError(msg)

    def case(cid, fn):
        try:
            detail = fn()
        except Exception as e:
            R(cid, False, f"{type(e).__name__}: {e}")
        else:
            R(cid, True, detail or "")

    try:
        src = tmp / "a" / "clip.mp4"
        cache = tmp / "cache" / "nested"        # does not exist yet: the services must create it
        _clip(C.FFMPEG, src)

        def probe1():
            i = media.probe_media(src, cache_dir=cache)
            S["info"] = i
            need((i["w"], i["h"]) == (320, 240) and i["audio"] is True, i)
            need(abs(i["fps"] - 25.0) < 0.01 and abs(i["duration"] - 2.0) < 0.3, i)
            need(json.loads(json.dumps(i)) == i, "probe result is not JSON-friendly")
            need(any(cache.glob("probe_*.json")), "no probe cache file in cache_dir")
        case("P09-PROBE-01", probe1)

        def probe2():
            with _spy(media, "_probe_raw") as calls:
                i = media.probe_media(src, cache_dir=cache)
            need(not calls and i == S["info"], f"{len(calls)} raw probes on a cache hit")
        case("P09-PROBE-02", probe2)

        def probe3():
            st = src.stat()
            os.utime(src, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
            with _spy(media, "_probe_raw") as calls:
                media.probe_media(src, cache_dir=cache)
            need(len(calls) == 1, f"{len(calls)} raw probes after the mtime changed")
        case("P09-PROBE-03", probe3)

        def proxy1():
            r = media.make_proxy(src, 120, cache_dir=cache)
            S["proxy"] = r
            o = C.probe(r["path"])
            S["pout"] = o
            need((o["w"], o["h"]) == (160, 120), (o["w"], o["h"]))
            need(not r["cached"] and cache.resolve() in Path(r["path"]).resolve().parents, r)
            return f"{o['w']}x{o['h']}"
        case("P09-PROXY-01", proxy1)

        def proxy2():
            d = abs(S["pout"]["duration"] - S["info"]["duration"])
            need(d <= 1.0 / S["info"]["fps"] + 0.001, f"duration differs by {d:.4f}s")
            return f"{d:.4f}s"
        case("P09-PROXY-02", proxy2)

        def proxy3():
            with _spy(media, "_run_tool") as calls:
                r = media.make_proxy(src, 120, cache_dir=cache)
            need(not calls and r["cached"] and r["path"] == S["proxy"]["path"], f"{len(calls)} tool launches on a cache hit")
        case("P09-PROXY-03", proxy3)

        def thumb1():
            from PIL import Image
            t = media.thumbnails(src, 5, cache_dir=cache, height=60)
            S["thumb"] = t
            with Image.open(t["path"]) as im:
                need(im.format == "JPEG" and im.size == (5 * t["thumb_w"], 60), (im.format, im.size))
            need(t["n"] == 5 and t["thumb_w"] == 80 and not t["cached"], t)
        case("P09-THUMB-01", thumb1)

        def thumb2():
            with _spy(media, "_run_tool") as calls:
                t = media.thumbnails(src, 5, cache_dir=cache, height=60)
            need(not calls and t["cached"] and t["path"] == S["thumb"]["path"], f"{len(calls)} tool launches on a cache hit")
        case("P09-THUMB-02", thumb2)

        def wave1():
            w = media.waveform_peaks(src, 64, cache_dir=cache)
            S["wave"] = w
            need(len(w["peaks"]) == 64 and w["buckets"] == 64 and w["has_audio"] is True, w["buckets"])
            need(max(w["peaks"]) > 0.01 and all(0.0 <= x <= 1.0 for x in w["peaks"]), "peaks out of range / silent")
            silent = tmp / "silent.wav"
            _wav(C.FFMPEG, silent, "anullsrc=r=8000:cl=mono")
            ws = media.waveform_peaks(silent, 10, cache_dir=cache)          # audio-only + silent
            need(len(ws["peaks"]) == 10 and not any(ws["peaks"]), ws["peaks"])
            mute = tmp / "a" / "mute.mp4"
            _clip(C.FFMPEG, mute, dur=1, audio=False)
            with _spy(media, "_run_tool") as calls:
                wn = media.waveform_peaks(mute, 7, cache_dir=cache)         # no audio stream: zeros, no ffmpeg
            need(len(wn["peaks"]) == 7 and not any(wn["peaks"]) and wn["has_audio"] is False and not calls, wn)
        case("P09-WAVE-01", wave1)

        def wave2():
            w = S["wave"]
            need(json.loads(json.dumps(w)) == w, "waveform result is not JSON-serialisable")
            with _spy(media, "_run_tool") as calls:
                w2 = media.waveform_peaks(src, 64, cache_dir=cache)
            need(not calls and w2["cached"] and w2["peaks"] == w["peaks"], f"{len(calls)} tool launches on a cache hit")
        case("P09-WAVE-02", wave2)

        def cache1():
            src2 = tmp / "b" / "clip.mp4"                                    # same file name, other folder and content
            _clip(C.FFMPEG, src2, dur=1, size="160x120")
            outs = [S["proxy"]["path"], media.make_proxy(src, 90, cache_dir=cache)["path"],
                    media.make_proxy(src2, 120, cache_dir=cache)["path"], S["thumb"]["path"],
                    media.thumbnails(src, 3, cache_dir=cache, height=60)["path"],
                    media.thumbnails(src2, 5, cache_dir=cache, height=60)["path"]]
            need(len(set(outs)) == len(outs), outs)
            need(all(Path(o).parent.resolve() == cache.resolve() for o in outs), "output outside cache_dir")
            need(len(media.waveform_peaks(src, 32, cache_dir=cache)["peaks"]) == 32
                 and len(media.waveform_peaks(src, 64, cache_dir=cache)["peaks"]) == 64, "waveform buckets collide")
            need(len(list(cache.glob("probe_clip_*.json"))) >= 2, "probe entries of same-named files collide")
        case("P09-CACHE-01", cache1)

        def cache2():
            fin = Path(S["proxy"]["path"])
            meta = fin.with_suffix(".json")
            data = fin.read_bytes()
            fin.write_bytes(data[:len(data) // 2])                           # truncated output, sidecar still says full size
            with _spy(media, "_run_tool") as calls:
                r = media.make_proxy(src, 120, cache_dir=cache)
            need(calls and not r["cached"], "truncated proxy was accepted as fresh")
            need(abs(C.probe(r["path"])["duration"] - S["info"]["duration"]) < 0.2, "regenerated proxy is not whole")
            meta.unlink()                                                    # output without sidecar = unfinished
            with _spy(media, "_run_tool") as calls:
                r = media.make_proxy(src, 120, cache_dir=cache)
            need(calls and not r["cached"], "proxy without sidecar was accepted as fresh")
        case("P09-CACHE-02", cache2)

        def event1():
            evs = []
            r = media.make_proxy(src, 100, cache_dir=cache, on_event=evs.append)
            need(not r["cached"] and evs, "no events")
            bad = [(e, validate_event(e)) for e in evs if validate_event(e)]
            need(not bad, bad)
            pr = [e["pct"] for e in evs if e["type"] == "progress"]
            need(pr and pr == sorted(pr) and pr[-1] == 100.0, pr)
            return f"{len(pr)} progress events"
        case("P09-EVENT-01", event1)

        def cancel1():
            tok = CancelToken()
            threading.Timer(0.3, tok.cancel).start()
            t0 = time.monotonic()
            try:
                media._run_tool([sys.executable, "-c", "import time; time.sleep(30)"], check=tok.raise_if_cancelled)
            except RenderCancelled:
                pass
            else:
                raise AssertionError("a running process was not cancelled")
            need(time.monotonic() - t0 < 10, "cancel took too long")
            before = sorted(p.name for p in cache.iterdir())
            pre = CancelToken()
            pre.cancel()
            try:
                media.make_proxy(src, 80, cache_dir=cache, cancel=pre)
            except EngineError as e:
                need(e.code == "CANCELLED", e)
            else:
                raise AssertionError("make_proxy ignored a cancelled token")
            need(sorted(p.name for p in cache.iterdir()) == before, "cancelled job left files behind")
        case("P09-CANCEL-01", cancel1)

        def edge1():
            codes = []
            for fn in (lambda: media.probe_media(tmp / "nope.mp4", cache_dir=cache),
                       lambda: media.thumbnails(src, 0, cache_dir=cache),
                       lambda: media.make_proxy(src, cache_dir=src)):
                try:
                    fn()
                except EngineError as e:
                    codes.append(e.code)
            need(codes == ["MEDIA_NOT_FOUND", "BAD_ARGUMENT", "CACHE_DIR_UNUSABLE"], codes)
        case("P09-EDGE-01", edge1)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
