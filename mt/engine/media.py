"""mt.engine.media - media services for the GUI (P09): cached probe, proxy video, thumbnail strip, waveform peaks.

Every service takes the cache directory from the caller (keyword `cache_dir`), writes only inside it, and is idempotent: a result is
reused only when its source signature (path + mtime + size) and its parameters match and the output file is complete.
Layout inside cache_dir:  probe_<stem>_<key>.json | proxy_<stem>_<key>.mp4 + .json | thumbs_<stem>_<key>.jpg + .json | wave_<stem>_<key>.json
Outputs are written to '<name>.<pid>.part.*' first and renamed; the sidecar .json is written LAST, so a file without a matching
sidecar (or with a different byte size) is incomplete and gets regenerated.
Progress/cancellation use the P03 infrastructure (mt.engine.events): when an engine run context is active its sink and cancel token are
used, otherwise the optional on_event / cancel keyword arguments. Cancellation surfaces as EngineError("CANCELLED").
Not exposed over RPC here (P11)."""
import array
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from fractions import Fraction
from functools import wraps
from pathlib import Path

from mt import common as _common
from mt.engine import events as _ev
from mt.engine.api import EngineError, _guarded, _require_media_tools

__all__ = ["probe_media", "make_proxy", "thumbnails", "waveform_peaks"]

_V = 1                      # bump to invalidate every cache entry when the generation recipe changes
_WAVE_SR = 8000
_INFO_KEYS = ("w", "h", "fps", "fps_num", "fps_den", "duration", "audio")


# ---------------------------------------------------------------------------------------------------------------- plumbing
def _run_tool(cmd, on_line=None, check=None):
    """The ONE subprocess entry point of this module (tests spy on it). -> (returncode, stdout_text, stderr_tail).
    stdout/stderr go to temp files (no pipe deadlocks); the process is polled every 0.1 s so `check()` (cancellation) can kill it."""
    if check:
        check()
    with tempfile.TemporaryDirectory(prefix="mt_media_") as td:
        po, pe = Path(td) / "out.txt", Path(td) / "err.txt"
        with open(po, "wb") as fo, open(pe, "wb") as fe:
            proc = subprocess.Popen([str(c) for c in cmd], stdin=subprocess.DEVNULL, stdout=fo, stderr=fe)
        buf = [b""]
        with open(po, "rb") as rd:
            def drain():
                buf[0] += rd.read()
                *lines, buf[0] = buf[0].split(b"\n")
                if on_line:
                    for ln in lines:
                        on_line(ln.decode("utf-8", "replace"))
            try:
                while True:
                    try:
                        proc.wait(timeout=0.1)
                        done = True
                    except subprocess.TimeoutExpired:
                        done = False
                    drain()
                    if done:
                        break
                    if check:
                        check()
            except BaseException:
                proc.kill()
                proc.wait()
                raise
            rd.seek(0)
            out = rd.read().decode("utf-8", "replace")
        err = pe.read_bytes().decode("utf-8", "replace")[-600:]
        return proc.returncode, out, err


def _plain(info):
    """mt.common.probe dict -> JSON-friendly dict (same keys as mt.engine.api.probe_media)."""
    fps = info["fps"]
    f = fps if isinstance(fps, Fraction) else Fraction(fps).limit_denominator(1001)
    return {"w": int(info["w"]), "h": int(info["h"]), "fps": float(f), "fps_num": f.numerator, "fps_den": f.denominator,
            "duration": float(info["duration"]), "audio": bool(info["audio"])}


def _probe_raw(path):
    """mt.common.probe; audio-only files (probe raises 'no video stream') fall back to a plain ffprobe call."""
    try:
        return _common.probe(path)
    except ValueError as e:
        if "no video stream" not in str(e):
            raise
    rc, out, err = _run_tool([_common.FFPROBE, "-v", "error", "-print_format", "json", "-show_streams", "-show_format", path])
    if rc != 0:
        raise ValueError("ffprobe could not read this file:\n" + err[-400:])
    j = json.loads(out)
    if not any(s.get("codec_type") == "audio" for s in j.get("streams", [])):
        raise ValueError("no video or audio stream found in this file")
    return {"w": 0, "h": 0, "fps": Fraction(0), "duration": float(j.get("format", {}).get("duration") or 0), "audio": True}


def _service(fn):
    @wraps(fn)
    def wrapper(*a, **k):
        try:
            return fn(*a, **k)
        except _ev.RenderCancelled as e:
            raise EngineError("CANCELLED", "the media job was cancelled") from e
        except _ev.CallbackError as e:
            if _ev.current() is None:       # our private context: hand the caller's own exception back
                raise e.original from None
            raise
    return wrapper


def _begin(on_event, cancel):
    cur = _ev.current()
    if cur is not None:
        return cur, False
    return _ev.RunContext(on_event=on_event, cancel=cancel), True


def _finish(ctx, owned, total):
    if owned:                               # 100 % belongs to whoever owns the run; a render's own context is left alone
        ctx.out_duration = total if total > 0 else None
        ctx.finish_progress()


def _check(ctx, cancel):
    ctx.check_cancel()
    if cancel is not None:
        cancel.raise_if_cancelled()


def _ffmpeg(tail, total, ctx, cancel):
    _require_media_tools()
    cmd = [_common.FFMPEG, "-hide_banner", "-nostdin", "-y", "-v", "error", "-progress", "pipe:1", "-nostats"] + list(tail)

    def on_line(line):
        k, _, v = line.strip().partition("=")
        if k in ("out_time_us", "out_time_ms") and total > 0:
            try:
                t = int(v) / 1e6
            except ValueError:
                return
            ctx.progress(100.0 * t / total, t_out=max(t, 0.0))
    rc, _out, err = _run_tool(cmd, on_line, lambda: _check(ctx, cancel))
    if rc != 0:
        raise EngineError("MEDIA_FFMPEG_FAILED", "ffmpeg failed (exit %d): %s" % (rc, err.strip()[-300:]), {"returncode": rc})


def _source(src):
    p = Path(str(src))
    if not p.is_file():
        raise EngineError("MEDIA_NOT_FOUND", f"media file not found: {p}", {"path": str(p)})
    p = p.resolve()
    st = p.stat()
    return p, {"mtime_ns": st.st_mtime_ns, "size": st.st_size}


def _root(cache_dir):
    if cache_dir in (None, ""):
        raise EngineError("BAD_ARGUMENT", "cache_dir is required")
    d = Path(str(cache_dir))
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise EngineError("CACHE_DIR_UNUSABLE", f"cannot create the cache directory {d}: {e}", {"path": str(d)}) from e
    if not (d.is_dir() and os.access(str(d), os.W_OK | os.X_OK)):
        raise EngineError("CACHE_DIR_UNUSABLE", f"the cache directory is not writable: {d}", {"path": str(d)})
    return d.resolve()


def _name(p, kind, params):
    blob = json.dumps([os.path.normcase(str(p)), kind, _V, params], sort_keys=True)
    stem = re.sub(r"[^A-Za-z0-9]+", "_", p.stem)[:24].strip("_") or "media"
    return f"{kind}_{stem}_{hashlib.sha1(blob.encode('utf-8')).hexdigest()[:16]}"


def _read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_json(path, obj):
    tmp = path.with_name(f"{path.name}.{os.getpid()}.part")
    try:
        tmp.write_text(json.dumps(obj), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _fresh_file(final, meta_path, sig, params):
    """The sidecar dict when `final` is a complete, fresh output of this source + params, else None."""
    m = _read_json(meta_path)
    if not isinstance(m, dict) or m.get("src") != sig or m.get("params") != params:
        return None
    b = m.get("bytes")
    try:
        ok = isinstance(b, int) and b > 0 and final.is_file() and final.stat().st_size == b
    except OSError:
        ok = False
    return m if ok else None


def _commit(tmp, final, meta_path, meta):
    if not tmp.is_file() or tmp.stat().st_size <= 0:
        raise EngineError("MEDIA_FFMPEG_FAILED", "ffmpeg produced no output", {"output": final.name})
    meta_path.unlink(missing_ok=True)       # no sidecar while the file is being swapped = not fresh
    os.replace(tmp, final)
    meta["bytes"] = final.stat().st_size
    _write_json(meta_path, meta)


def _even(v, name="height"):
    try:
        n = int(v)
    except (TypeError, ValueError):
        n = 0
    if n < 2 or n > 4320:
        raise EngineError("BAD_ARGUMENT", f"{name} must be between 2 and 4320", {name: str(v)})
    return n - n % 2


def _count(v, name, hi):
    try:
        n = int(v)
    except (TypeError, ValueError):
        n = 0
    if n < 1 or n > hi:
        raise EngineError("BAD_ARGUMENT", f"{name} must be between 1 and {hi}", {name: str(v)})
    return n


# --------------------------------------------------------------------------------------------------------------- services
@_service
def probe_media(path, *, cache_dir):
    """{'w','h','fps' (float),'fps_num','fps_den','duration','audio'} - cached in cache_dir by path + mtime + size.
    Audio-only files give w = h = 0 and fps 0.0."""
    p, sig = _source(path)
    root = _root(cache_dir)
    f = root / (_name(p, "probe", {}) + ".json")
    c = _read_json(f)
    if isinstance(c, dict) and c.get("src") == sig and isinstance(c.get("info"), dict) and set(_INFO_KEYS) <= set(c["info"]):
        return dict(c["info"])
    _require_media_tools()
    info = _plain(_guarded("PROBE_FAILED", _probe_raw, str(p)))
    _write_json(f, {"src": sig, "info": info})
    return dict(info)


@_service
def make_proxy(src, height=540, *, cache_dir, on_event=None, cancel=None):
    """Low-resolution preview (H.264 + AAC, keyframe every ~0.5 s, faststart). -> {'path','height','w','h','duration','cached'}."""
    height = _even(height)
    p, sig = _source(src)
    root = _root(cache_dir)
    params = {"height": height}
    base = _name(p, "proxy", params)
    final, meta_path = root / (base + ".mp4"), root / (base + ".json")
    m = _fresh_file(final, meta_path, sig, params)
    if m:
        return _proxy_result(final, m, True)
    info = probe_media(p, cache_dir=root)
    if info["w"] <= 0 or info["h"] <= 0:
        raise EngineError("NO_VIDEO", f"no video stream to make a proxy from: {p}", {"path": str(p)})
    ctx, owned = _begin(on_event, cancel)
    dur = info["duration"]
    gop = max(2, int(round((info["fps"] or 25.0) / 2.0)))
    tmp = root / f"{base}.{os.getpid()}.part.mp4"
    from mt.h264 import h264_cpu_args
    venc = h264_cpu_args("veryfast", crf=23, gop=gop)
    g = venc.index("-g")                       # keeps the old order: -pix_fmt sits before the GOP flags
    tail = ["-i", str(p), "-map", "0:v:0", "-map", "0:a:0?", "-vf", f"scale=-2:{height}", *venc[:g],
            "-pix_fmt", "yuv420p", *venc[g:], "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"]
    if dur > 0:
        tail += ["-t", f"{dur:.3f}"]
    tail.append(str(tmp))
    try:
        _ffmpeg(tail, dur, ctx, cancel)
        out = _guarded("MEDIA_FFMPEG_FAILED", _common.probe, str(tmp))     # an unfinished mp4 cannot be probed
        meta = {"src": sig, "params": params, "w": out["w"], "h": out["h"], "duration": float(out["duration"])}
        _commit(tmp, final, meta_path, meta)
    finally:
        tmp.unlink(missing_ok=True)
    _finish(ctx, owned, dur)
    return _proxy_result(final, meta, False)


def _proxy_result(final, m, cached):
    return {"path": str(final), "height": m["params"]["height"], "w": m.get("w"), "h": m.get("h"),
            "duration": m.get("duration"), "cached": cached}


@_service
def thumbnails(src, n, *, cache_dir, height=90, on_event=None, cancel=None):
    """One JPEG strip of n evenly spaced thumbnails (n tiles of thumb_w x height side by side).
    -> {'path','n','thumb_w','thumb_h','width','cached'}."""
    n = _count(n, "n", 1000)
    height = _even(height)
    p, sig = _source(src)
    root = _root(cache_dir)
    params = {"n": n, "height": height}
    base = _name(p, "thumbs", params)
    final, meta_path = root / (base + ".jpg"), root / (base + ".json")
    m = _fresh_file(final, meta_path, sig, params)
    if m:
        return _thumb_result(final, m, True)
    info = probe_media(p, cache_dir=root)
    if info["w"] <= 0 or info["h"] <= 0:
        raise EngineError("NO_VIDEO", f"no video stream to make thumbnails from: {p}", {"path": str(p)})
    dur = info["duration"]
    if dur <= 0:
        raise EngineError("PROBE_FAILED", f"media duration is unknown: {p}", {"path": str(p)})
    tw = max(2, int(round(info["w"] * height / info["h"] / 2.0)) * 2)
    if n * tw > 65000:
        raise EngineError("BAD_ARGUMENT", "the thumbnail strip would be too wide for a JPEG", {"n": n, "thumb_w": tw})
    ctx, owned = _begin(on_event, cancel)
    rate = n / dur
    if info["fps"] and rate > info["fps"]:
        ctx.warning(f"{n} thumbnails requested but the clip has fewer frames; frames repeat", "engine")
    tmp = root / f"{base}.{os.getpid()}.part.jpg"
    tail = ["-ss", f"{dur / (2.0 * n):.3f}", "-i", str(p), "-an", "-vf", f"fps={rate:.6f},scale={tw}:{height},tile={n}x1",
            "-frames:v", "1", "-q:v", "4", str(tmp)]
    try:
        _ffmpeg(tail, dur, ctx, cancel)
        _check_strip(tmp, (n * tw, height))
        meta = {"src": sig, "params": params, "thumb_w": tw, "thumb_h": height, "width": n * tw}
        _commit(tmp, final, meta_path, meta)
    finally:
        tmp.unlink(missing_ok=True)
    _finish(ctx, owned, dur)
    return _thumb_result(final, meta, False)


def _check_strip(path, size):
    from PIL import Image
    try:
        with Image.open(path) as im:
            im.load()
            good = im.size == size
    except Exception:
        good = False
    if not good:
        raise EngineError("MEDIA_FFMPEG_FAILED", "the thumbnail strip is incomplete", {"expected": list(size)})


def _thumb_result(final, m, cached):
    return {"path": str(final), "n": m["params"]["n"], "thumb_w": m["thumb_w"], "thumb_h": m["thumb_h"],
            "width": m["width"], "cached": cached}


@_service
def waveform_peaks(src, buckets=800, *, cache_dir, on_event=None, cancel=None):
    """Peak amplitude (0..1) of `buckets` equal slices of the first audio stream; works for audio-only files.
    A source without audio gives all zeros. -> {'src','buckets','duration','has_audio','peaks':[float]*buckets,'cached'} (JSON-friendly)."""
    buckets = _count(buckets, "buckets", 100000)
    p, sig = _source(src)
    root = _root(cache_dir)
    params = {"buckets": buckets, "sr": _WAVE_SR}
    f = root / (_name(p, "wave", params) + ".json")
    c = _read_json(f)
    if (isinstance(c, dict) and c.get("src") == sig and c.get("params") == params and isinstance(c.get("result"), dict)
            and isinstance(c["result"].get("peaks"), list) and len(c["result"]["peaks"]) == buckets):
        return dict(c["result"], cached=True)
    info = probe_media(p, cache_dir=root)
    dur = info["duration"]
    if info["audio"]:
        ctx, owned = _begin(on_event, cancel)
        raw = root / f"{f.stem}.{os.getpid()}.part.raw"
        try:
            _ffmpeg(["-i", str(p), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(_WAVE_SR), "-f", "s16le", str(raw)],
                    dur, ctx, cancel)
            if not raw.is_file():
                raise EngineError("MEDIA_FFMPEG_FAILED", "ffmpeg produced no audio output", {"output": f.name})
            peaks = _peaks(raw, buckets)
        finally:
            raw.unlink(missing_ok=True)
        _finish(ctx, owned, dur)
    else:
        peaks = [0.0] * buckets
    result = {"src": str(p), "buckets": buckets, "duration": dur, "has_audio": bool(info["audio"]), "peaks": peaks}
    _write_json(f, {"src": sig, "params": params, "result": result})
    return dict(result, cached=False)


def _peaks(raw, buckets):
    data = Path(raw).read_bytes()
    a = array.array("h")
    a.frombytes(data[:len(data) // 2 * 2])
    if sys.byteorder == "big":
        a.byteswap()
    n = len(a)
    out = []
    for i in range(buckets):
        seg = a[i * n // buckets:(i + 1) * n // buckets]
        out.append(round(min(1.0, max(map(abs, seg)) / 32768.0), 4) if len(seg) else 0.0)
    return out
