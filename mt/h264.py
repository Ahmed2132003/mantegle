"""mt.h264 - P23A: CPU H.264 encoder choice, so an LGPL ffmpeg (no libx264) can still encode."""
import os
import re
import subprocess

from mt import common as _c

H264_CPU_ORDER = ("libx264", "libopenh264", "h264_mf")
_CRF_MBPS = ((16, 16.0), (18, 12.0), (23, 5.0), (28, 2.0))     # crf -> Mbit/s, sized for 1080p
_CACHE = {}


def parse_encoders(text):
    return {m.group(1) for m in re.finditer(r"^\s*V[.A-Z]{5}\s+(\w+)", text or "", re.M)}


def crf_to_bitrate(crf, height=None):
    """Bitrate for encoders without CRF: 16->16M, 18->12M, 23->5M, 28->2M, linear in between, clamped.
    A height below 1080 scales the result down linearly (not below 500k)."""
    c = min(max(float(crf), _CRF_MBPS[0][0]), _CRF_MBPS[-1][0])
    for (c0, b0), (c1, b1) in zip(_CRF_MBPS, _CRF_MBPS[1:]):
        if c <= c1:
            break
    kbps = int(round((b0 + (b1 - b0) * (c - c0) / (c1 - c0)) * 1000))
    if height and height < 1080:
        kbps = max(500, int(round(kbps * height / 1080)))
    return f"{kbps // 1000}M" if kbps % 1000 == 0 else f"{kbps}k"


def _probe(ffmpeg, args):
    try:
        r = subprocess.run([ffmpeg, *args], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=30)
        return r.returncode, r.stdout, r.stderr
    except (OSError, ValueError, subprocess.SubprocessError) as e:
        return -1, "", f"{type(e).__name__}: {e}"


def pick_cpu_encoder(ffmpeg=None, refresh=False, probe=None):
    """First of H264_CPU_ORDER that is advertised and passes a one-frame encode; MT_H264 overrides.
    'libx264' when nothing works or ffmpeg is missing, so the usual ffmpeg error still appears."""
    forced = os.environ.get("MT_H264", "").strip()
    if forced in H264_CPU_ORDER:
        return forced
    ff = ffmpeg or _c.FFMPEG
    if not ff:
        return "libx264"
    if not refresh and ff in _CACHE:
        return _CACHE[ff]
    run = probe or _probe
    rc, out, _ = run(ff, ["-hide_banner", "-encoders"])
    names = parse_encoders(out) if rc == 0 else set()
    pick = "libx264"
    for name in H264_CPU_ORDER:
        if name not in names:
            continue
        args = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=25",
                "-frames:v", "1", "-an", *h264_cpu_args("ultrafast", crf=23, encoder=name),
                "-pix_fmt", "yuv420p", "-f", "null", "-"]
        if run(ff, args)[0] == 0:
            pick = name
            break
    _CACHE[ff] = pick
    return pick


def h264_cpu_args(preset, crf=None, bitrate=None, gop=None, encoder=None):
    """ffmpeg video-encoder args starting with '-c:v'. -pix_fmt stays with the caller.
    Only libx264 takes preset/crf; the others get -b:v (the explicit bitrate, else mapped from crf)."""
    name = encoder or pick_cpu_encoder()
    a = ["-c:v", name]
    if name == "libx264":
        a += ["-preset", preset]
        if crf is not None:
            a += ["-crf", str(crf)]
        elif bitrate:
            a += ["-b:v", bitrate]
    else:
        rate = bitrate or (crf_to_bitrate(crf) if crf is not None else None)
        if rate:
            a += ["-b:v", rate]
    if gop is not None:
        a += ["-g", str(gop)]
        if name == "libx264":
            a += ["-keyint_min", str(gop), "-sc_threshold", "0"]
    return a
