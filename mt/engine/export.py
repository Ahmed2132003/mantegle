"""mt.engine.export - P21: export presets, hardware-encoder probing (one-frame test encode) and CPU fallback.
Engine only (no UI). Nothing here runs unless a job / RPC asks for it (see wanted()); otherwise the legacy command is untouched."""
import copy
import re
import subprocess
import sys

from mt import common as _c
from mt.h264 import H264_CPU_ORDER, h264_cpu_args, pick_cpu_encoder

HW_ENCODERS = ("h264_nvenc", "h264_qsv", "h264_amf", "h264_videotoolbox")
CPU_NAMES = ("cpu", "libx264", "software")
AUTO_NAMES = ("auto", "hw", "hardware")
HW_DEFAULT_BITRATE = "10M"                     # hardware encoders without an explicit bitrate
_KEYS = ("width", "height", "fps", "codec", "bitrate", "crf", "audio_codec", "audio_bitrate", "audio_rate")
_BR = re.compile(r"^\d+(\.\d+)?[kKmM]?$")


def _p(w, h, fps, br, crf, ab="192k", ar=48000):
    return {"width": w, "height": h, "fps": fps, "codec": "h264", "bitrate": br, "crf": crf,
            "audio_codec": "aac", "audio_bitrate": ab, "audio_rate": ar}


PRESETS = {
    "tiktok_reels_1080x1920": _p(1080, 1920, 30, "8M", 20, "128k"),
    "youtube_1080p": _p(1920, 1080, 30, "12M", 18),
    "youtube_4k": _p(3840, 2160, 30, "45M", 18),
    "shorts": _p(1080, 1920, 30, "10M", 19),
    # custom = legacy-equivalent defaults (libx264 crf 18, aac 192k, no resize, source fps); override via cfg["export"]
    "custom": {"width": None, "height": None, "fps": None, "codec": "h264", "bitrate": None, "crf": 18,
               "audio_codec": "aac", "audio_bitrate": "192k", "audio_rate": None},
}


def _err(code, msg, details=None):
    from mt.engine.api import EngineError
    return EngineError(code, msg, details)


def get_preset(name):
    if not isinstance(name, str) or name not in PRESETS:
        raise _err("EXPORT_UNKNOWN_PRESET", f"unknown export preset {name!r}", {"preset": str(name), "available": sorted(PRESETS)})
    return dict(PRESETS[name], name=name)


def _check(c):
    def bad(k, why):
        raise _err("EXPORT_INVALID_CONFIG", f"export.{k}: {why}", {"param": k})
    for k in ("width", "height"):
        v = c[k]
        if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v < 64 or v % 2):
            bad(k, "must be an even integer >= 64 or null")
    if (c["width"] is None) != (c["height"] is None):
        bad("width", "width and height must be given together")
    v = c["fps"]
    if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float)) or not 1 <= v <= 120):
        bad("fps", "must be a number 1..120 or null")
    if c["codec"] != "h264":
        bad("codec", "only h264 is supported")
    for k in ("bitrate", "audio_bitrate"):
        if c[k] is not None and not (isinstance(c[k], str) and _BR.match(c[k])):
            bad(k, "must look like '8M' or '192k'")
    if c["audio_bitrate"] is None:
        bad("audio_bitrate", "required")
    v = c["crf"]
    if v is not None and (isinstance(v, bool) or not isinstance(v, int) or not 0 <= v <= 51):
        bad("crf", "must be an integer 0..51 or null")
    if c["crf"] is None and c["bitrate"] is None:
        bad("crf", "give crf or bitrate")
    if c["audio_codec"] not in ("aac", "libmp3lame"):
        bad("audio_codec", "must be aac or libmp3lame")
    v = c["audio_rate"]
    if v is not None and (isinstance(v, bool) or not isinstance(v, int) or not 8000 <= v <= 192000):
        bad("audio_rate", "must be an integer 8000..192000 or null")


def _conf(name, over=None):
    c = get_preset(name)
    c.pop("name")
    if over is not None:
        if not isinstance(over, dict):
            raise _err("EXPORT_INVALID_CONFIG", "'export' must be an object", {"param": "export"})
        extra = [k for k in over if k not in _KEYS]
        if extra:
            raise _err("EXPORT_INVALID_CONFIG", f"unknown export keys: {extra}", {"keys": extra})
        if name == "custom" and over.get("bitrate") and "crf" not in over:
            c["crf"] = None                    # custom + bitrate only = bitrate-targeted
        c.update(over)
    _check(c)
    return c


def _norm_encoder(pref):
    if pref is None:
        return "cpu"
    p = pref.strip().lower() if isinstance(pref, str) else None
    if p in CPU_NAMES:
        return "cpu"
    if p in AUTO_NAMES:
        return "auto"
    if p in HW_ENCODERS:
        return p
    raise _err("EXPORT_UNSUPPORTED_ENCODER", f"unsupported encoder {pref!r}",
               {"encoder": str(pref), "supported": ["cpu", "auto"] + list(HW_ENCODERS)})


def wanted(cfg):
    return bool(cfg.get("export_preset") or cfg.get("encoder") or cfg.get("export") or cfg.get("best_quality"))


def apply_options(cfg, preset=None, encoder=None, best_quality=False, export=None):
    """Copy of a job dict with the export keys set (validated now, so bad input fails before anything is queued)."""
    if best_quality is not None and not isinstance(best_quality, bool):
        raise _err("INVALID_ARGUMENT", "'best_quality' must be true or false", {"param": "best_quality"})
    _conf(preset or cfg.get("export_preset") or "custom", export if export is not None else cfg.get("export"))
    _norm_encoder(encoder if encoder is not None else cfg.get("encoder"))
    out = dict(cfg)
    if preset is not None:
        out["export_preset"] = preset
    if encoder is not None:
        out["encoder"] = encoder
    if best_quality:
        out["best_quality"] = True
    if export is not None:
        out["export"] = export
    return out


# ---- encoder probing -------------------------------------------------------------------------------------------
_CACHE = {}


def _platform():
    return sys.platform


def _ffmpeg():
    return _c.FFMPEG


def _run(cmd, timeout=30):
    try:
        r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout)
        return r.returncode, r.stdout, r.stderr
    except OSError as e:                           # P23A: a spawn failure is never reported as an encoder result
        raise _err("SPAWN_FAILED", f"could not start {cmd[0]}: {e}",
                   {"cmd": str(cmd[0]), "type": type(e).__name__, "errno": e.errno}) from e
    except subprocess.SubprocessError as e:        # timeout: the encoder counts as not usable
        return -1, "", f"{type(e).__name__}: {e}"


def _candidates(plat):
    return ("h264_videotoolbox",) if plat == "darwin" else ("h264_nvenc", "h264_qsv", "h264_amf")


def _parse_encoders(text):
    return {m.group(1) for m in re.finditer(r"^\s*V[.A-Z]{5}\s+(\w+)", text or "", re.M)}


def _tail(s):
    lines = (s or "").strip().splitlines()
    return lines[-1][:200] if lines else ""


def probe_encoders(refresh=False):
    """{'ffmpeg','platform','encoders':[{name,advertised,usable,reason}],'usable':[...],'best','error'}.
    advertised = listed by `ffmpeg -encoders`; usable = a real one-frame test encode succeeded."""
    ff, plat = _ffmpeg(), _platform()
    key = (ff, plat)
    if not refresh and key in _CACHE:
        return copy.deepcopy(_CACHE[key])
    out = {"ffmpeg": bool(ff), "platform": plat, "encoders": [], "usable": [], "best": None, "error": None}
    names = set()
    if not ff:
        out["error"] = "ffmpeg not found"
    else:
        rc, so, se = _run([ff, "-hide_banner", "-encoders"])
        if rc == 0:
            names = _parse_encoders(so)
        else:
            out["error"] = "ffmpeg -encoders failed: " + _tail(se)
    for n in _candidates(plat):
        e = {"name": n, "advertised": n in names, "usable": False, "reason": None}
        if not e["advertised"]:
            e["reason"] = "not advertised by ffmpeg"
        else:
            rc, _, se = _run([ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=25",
                              "-frames:v", "1", "-an", "-c:v", n, "-pix_fmt", "yuv420p", "-f", "null", "-"])
            e["usable"] = rc == 0
            if rc != 0:
                e["reason"] = "test encode failed: " + _tail(se)
        out["encoders"].append(e)
    out["usable"] = [e["name"] for e in out["encoders"] if e["usable"]]
    out["best"] = out["usable"][0] if out["usable"] else None
    _CACHE[key] = out
    return copy.deepcopy(out)


# ---- resolution and ffmpeg arguments ---------------------------------------------------------------------------
def resolve_export(cfg):
    """JSON-friendly dict of everything the command builder needs; hardware choice is validated by a test encode,
    otherwise encoder is the picked CPU encoder and 'fallback' says why."""
    name = cfg.get("export_preset") or "custom"
    ex = dict(_conf(name, cfg.get("export")), preset=name, requested=_norm_encoder(cfg.get("encoder")),
              encoder=pick_cpu_encoder(_ffmpeg()), hw=False, fallback=None, best_quality=bool(cfg.get("best_quality")))
    pref = ex["requested"]
    if pref != "cpu":
        pr = probe_encoders()
        us = pr["usable"]
        pick = (us[0] if us else None) if pref == "auto" else (pref if pref in us else None)
        if pick:
            ex.update(encoder=pick, hw=True)
        else:
            why = next((e["reason"] for e in pr["encoders"] if e["name"] == pref and e["reason"]), pr.get("error") or "")
            ex["fallback"] = (("no usable hardware encoder" if pref == "auto" else f"{pref} is not usable") + (f": {why}" if why else ""))
    return ex


def cpu_fallback(ex, reason):
    return dict(ex, encoder=pick_cpu_encoder(_ffmpeg()), hw=False, fallback=str(reason)[:300])


def _x2(b):
    m = re.match(r"^(\d+(?:\.\d+)?)([kKmM]?)$", b)
    return f"{float(m.group(1)) * 2:g}{m.group(2)}"


def video_args(ex, preview=False):
    br, crf = ex.get("bitrate"), ex.get("crf")
    if ex.get("hw"):
        return ["-c:v", ex["encoder"], "-b:v", br or HW_DEFAULT_BITRATE]
    enc = ex.get("encoder")
    if enc not in H264_CPU_ORDER:
        enc = pick_cpu_encoder(_ffmpeg())
    preset = "ultrafast" if preview else ("slow" if ex.get("best_quality") else "veryfast")
    if crf is None:
        return h264_cpu_args(preset, bitrate=br, encoder=enc)
    cap = None if preview else br
    a = h264_cpu_args(preset, crf=23 if preview else crf, bitrate=cap, encoder=enc)
    if cap and enc == "libx264":
        a += ["-maxrate", cap, "-bufsize", _x2(cap)]
    return a


def audio_args(ex):
    a = ["-c:a", ex["audio_codec"], "-b:a", ex["audio_bitrate"]]
    return a + (["-ar", str(ex["audio_rate"])] if ex.get("audio_rate") else [])


def post_filter(ex, canvas, src_fps):
    """fps / letterboxed-scale filter chain applied after [out]; '' when the canvas and fps already match."""
    parts = []
    if ex.get("fps") and abs(float(src_fps) - float(ex["fps"])) > 1e-6:
        parts.append(f"fps={ex['fps']}")
    w, h = ex.get("width"), ex.get("height")
    if w and h and (w, h) != tuple(canvas):
        parts.append(f"scale={w}:{h}:force_original_aspect_ratio=decrease:flags=lanczos,"
                     f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1")
    return ",".join(parts)


def list_presets():
    return {"presets": [dict(_conf(n), name=n) for n in PRESETS], "encoders": ["cpu", "auto"] + list(HW_ENCODERS),
            "default_encoder": "cpu"}
