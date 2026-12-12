"""mt.ai.reframe_track - P31: follow a face through a clip and turn the path into ffmpeg expressions.

SAMPLING. One ffmpeg pass: `fps=SAMPLE,scale=WIDTH:-2` decoded as rawvideo rgb24 over a pipe, so no frame files are written.
Each sampled frame is a PIL image plus its timestamp (i / fps seconds, SOURCE time).

DETECTION. A detector is any callable `detector(image) -> (cx, cy, scale) | None`: the face centre in 0..1 of the frame and its
width as a fraction of the frame width. The default detector is OpenCV's Haar cascade when `cv2` is importable. OpenCV is an
OPTIONAL dependency: without it every sample is a miss, and the path then stays at the default centre (a static centre crop)
instead of guessing. `track_reframe(..., detector=...)` takes any callable, which is how the selftest drives a synthetic clip.

SMOOTHING. smooth_path applies, in order, an EMA toward the detected centre, a deadzone (moves smaller than `deadzone` are
ignored, so the frame does not jitter) and a speed cap (`max_speed` in normalised units per second). A miss holds the last
value. The first hit initialises the path (no swoop from the centre), and a keyframe is emitted when the value moved by more
than `min_gap`, plus always the first and the last sample.

OUTPUT. keyframes = [{"t", "cx", "cy", "scale"}], t in SOURCE seconds, cx / cy in 0..1, scale = face width fraction (0 when
unknown). focus_expr() turns those keyframes into ONE ffmpeg expression in `t` (piecewise linear, nested if/lt), decimating the
keyframes until the expression fits `max_len` characters - ffmpeg's filter parser has a hard limit, so the guard is not
optional. remap_keyframes() moves a SOURCE-time path onto OUTPUT time through the P27 EDL, so the path still follows the face
when the clip is cut (P28B); keyframes that fall in a removed range are dropped and the surviving ones are clamped.

Public: REFRAME_VERSION, SMOOTH, MAX_EXPR_LEN, sample_frames, cv2_detector, track_reframe, smooth_path, aspect_crop,
focus_expr, zoom_expr, path_keyframes, remap_keyframes."""
import math
import subprocess

from PIL import Image

from mt import common as _c

REFRAME_VERSION = 1
SMOOTH = {"ema": 0.35, "deadzone": 0.015, "max_speed": 0.8, "min_gap": 0.004}
DEFAULT_SAMPLE_FPS = 3.0
DEFAULT_WIDTH = 480
MAX_FRAMES = 900
MAX_EXPR_LEN = 4000          # characters per focus expression (ffmpeg's parser chokes on very long ones)
MIN_KEYFRAMES = 2
FRAME_BYTES = 3              # rgb24


def _num(v, lo=None, hi=None, default=None):
    try:
        if isinstance(v, bool) or v is None:
            return default
        x = float(v)
        if math.isnan(x) or math.isinf(x):
            return default
        if lo is not None:
            x = max(lo, x)
        if hi is not None:
            x = min(hi, x)
        return x
    except (TypeError, ValueError):
        return default


# ---- sampling ----------------------------------------------------------------------------------------------------------------
def sample_frames(media, fps=DEFAULT_SAMPLE_FPS, width=DEFAULT_WIDTH, max_frames=MAX_FRAMES, info=None):
    """Yield (t, PIL.Image) for a clip, sampling `fps` frames per second at `width` px. ONE ffmpeg pass, nothing on disk.
    Stops after `max_frames`. Raises ValueError when ffmpeg cannot decode the file."""
    info = info or _c.probe(media)
    vw, vh = int(info["w"]), int(info["h"])
    scale_w = max(16, int(width))
    scale_h = max(2, int(round(vh * scale_w / float(vw) / 2.0)) * 2)
    cmd = [_c.FFMPEG, "-v", "error", "-nostdin", "-i", str(media),
           "-vf", "fps=%s,scale=%d:%d" % (_g(fps), scale_w, scale_h),
           "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]
    size = scale_w * scale_h * FRAME_BYTES
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        for i in range(int(max_frames)):
            buf = proc.stdout.read(size)
            if not buf or len(buf) < size:
                break
            yield (i / float(fps), Image.frombytes("RGB", (scale_w, scale_h), buf))
    finally:
        try:
            proc.stdout.close()
        except Exception:
            pass
        try:
            proc.kill()
        except Exception:
            pass
        proc.wait()


def _g(v):
    return "%.6g" % v


# ---- detection ---------------------------------------------------------------------------------------------------------------
def cv2_detector():
    """OpenCV Haar-cascade face detector -> callable, or None when cv2 (an optional dependency) is not installed."""
    try:
        import cv2                                            # noqa: F401  (optional)
    except Exception:
        return None
    try:
        cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    except Exception:
        return None

    def detect(image):
        try:
            import numpy as np                                 # noqa: F401  (ships with opencv)
            arr = np.asarray(image.convert("RGB"))
            grey = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
            faces = cascade.detectMultiScale(grey, scaleFactor=1.15, minNeighbors=5, minSize=(24, 24))
        except Exception:
            return None
        if len(faces) == 0:
            return None
        x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
        W, H = image.size
        return ((x + w / 2.0) / float(W), (y + h / 2.0) / float(H), w / float(W))

    return detect


def detector_name(detector):
    return getattr(detector, "__name__", None) or ("custom" if detector is not None else "none")


# ---- smoothing ---------------------------------------------------------------------------------------------------------------
def smooth_path(samples, ema=SMOOTH["ema"], deadzone=SMOOTH["deadzone"], max_speed=SMOOTH["max_speed"],
                min_gap=SMOOTH["min_gap"], centre=(0.5, 0.5)):
    """samples = [(t, cx, cy, scale) | (t, None, None, None)] -> keyframes [{t, cx, cy, scale}].

    EMA toward each hit, deadzone on the OUTPUT value, speed cap per second, a miss holds the last value. Before the first
    hit the path sits at `centre`. Always emits the first and the last sample."""
    keys = []
    cur = [float(centre[0]), float(centre[1])]
    out = [cur[0], cur[1]]
    last_t = None
    last_scale = 0.0
    started = False
    for t, cx, cy, scale in samples:
        t = _num(t, 0.0, None, 0.0)
        dt = 0.0 if last_t is None else max(0.0, t - last_t)
        last_t = t
        if cx is not None and cy is not None:
            tx, ty = _num(cx, 0.0, 1.0, cur[0]), _num(cy, 0.0, 1.0, cur[1])
            if not started:
                cur[0], cur[1] = tx, ty
                out[0], out[1] = tx, ty
                started = True
            else:
                k = _num(ema, 0.0, 1.0, SMOOTH["ema"])
                cur[0] += (tx - cur[0]) * k
                cur[1] += (ty - cur[1]) * k
            last_scale = _num(scale, 0.0, 1.0, last_scale) or last_scale
        # deadzone on the emitted value, then the speed cap
        moved = math.hypot(cur[0] - out[0], cur[1] - out[1])
        if moved >= _num(deadzone, 0.0, None, SMOOTH["deadzone"]):
            cap = _num(max_speed, 0.0, None, SMOOTH["max_speed"]) * max(dt, 1e-3)
            step = moved if cap <= 0 else min(moved, cap)
            if moved > 0:
                out[0] += (cur[0] - out[0]) / moved * step
                out[1] += (cur[1] - out[1]) / moved * step
        changed = not keys or math.hypot(out[0] - keys[-1]["cx"], out[1] - keys[-1]["cy"]) >= _num(
            min_gap, 0.0, None, SMOOTH["min_gap"])
        if changed:
            keys.append({"t": round(t, 4), "cx": round(out[0], 5), "cy": round(out[1], 5),
                         "scale": round(last_scale, 5)})
    if samples and (not keys or keys[-1]["t"] < round(_num(samples[-1][0], 0.0, None, 0.0), 4)):
        t_end = round(_num(samples[-1][0], 0.0, None, 0.0), 4)
        keys.append({"t": t_end, "cx": round(out[0], 5), "cy": round(out[1], 5), "scale": round(last_scale, 5)})
    return keys


# ---- the whole track ---------------------------------------------------------------------------------------------------------
def track_reframe(media, detector=None, sample_fps=DEFAULT_SAMPLE_FPS, width=DEFAULT_WIDTH, max_frames=MAX_FRAMES,
                  smooth=None, on_event=None):
    """Sample the clip, detect a face per frame and return {version, media, w, h, sample_fps, detector, hits, samples,
    keyframes}. `detector` defaults to OpenCV (None = every sample is a miss and the path stays centred)."""
    info = _c.probe(media)
    det = detector if detector is not None else cv2_detector()
    opts = dict(SMOOTH)
    if isinstance(smooth, dict):
        opts.update({k: v for k, v in smooth.items() if k in opts})
    samples = []
    hits = 0
    for t, image in sample_frames(media, sample_fps, width, max_frames, info=info):
        hit = det(image) if det is not None else None
        if hit is not None:
            cx, cy, scale = hit
            samples.append((t, cx, cy, scale))
            hits += 1
        else:
            samples.append((t, None, None, None))
        if on_event is not None:
            on_event({"event": "progress", "pct": min(99.0, 100.0 * len(samples) / max(1.0, float(max_frames)))})
    keys = smooth_path(samples, **opts)
    return {"version": REFRAME_VERSION, "media": str(media), "w": int(info["w"]), "h": int(info["h"]),
            "duration": float(info["duration"]), "sample_fps": float(sample_fps),
            "detector": detector_name(det), "samples": len(samples), "hits": hits, "keyframes": keys}


# ---- 16:9 -> 9:16 ------------------------------------------------------------------------------------------------------------
def aspect_crop(width, height, cx=0.5, cy=0.5, target=(9, 16)):
    """Largest rect of `target` aspect that fits in (width, height), centred on (cx, cy) in 0..1 of the source and clamped
    inside the frame. -> (x, y, w, h) ints, w and h even (encoders want even sizes). A 1920x1080 source and (9, 16) gives
    a 608x1080 vertical crop."""
    W, H = int(width), int(height)
    if W <= 0 or H <= 0:
        raise ValueError("the source size must be positive")
    tw, th = float(target[0]), float(target[1])
    if tw <= 0 or th <= 0:
        raise ValueError("the target aspect must be positive")
    a = tw / th
    w, h = (H * a, float(H)) if a <= W / float(H) else (float(W), W / a)
    w = max(2, int(round(w / 2.0)) * 2)
    h = max(2, int(round(h / 2.0)) * 2)
    w, h = min(w, W), min(h, H)
    x = int(round(_num(cx, 0.0, 1.0, 0.5) * W - w / 2.0))
    y = int(round(_num(cy, 0.0, 1.0, 0.5) * H - h / 2.0))
    x = max(0, min(W - w, x))
    y = max(0, min(H - h, y))
    return (x, y, w, h)


# ---- keyframes -> ffmpeg expressions -----------------------------------------------------------------------------------------
def path_keyframes(raw):
    """Normalise a cfg reframe path (a list of keyframes, or {"keyframes": [...]}) -> sorted keyframes, or [] when junk."""
    if isinstance(raw, dict):
        raw = raw.get("keyframes")
    if not isinstance(raw, (list, tuple)):
        return []
    out = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        t = _num(item.get("t"), 0.0, None, None)
        cx = _num(item.get("cx"), 0.0, 1.0, None)
        cy = _num(item.get("cy"), 0.0, 1.0, None)
        if t is None or cx is None or cy is None:
            continue
        out.append({"t": t, "cx": cx, "cy": cy, "scale": _num(item.get("scale"), 0.0, 1.0, 0.0) or 0.0,
                    "zoom": _num(item.get("zoom"), 1.0, 4.0, 1.0)})
    out.sort(key=lambda k: k["t"])
    return out


def _decimate_expr(points, max_len):
    """Nested piecewise-linear ffmpeg expression through [(t, value)], decimated until it fits max_len characters.
    The first and the last point always survive. -> (expression, used_points)."""
    max_len = int(_num(max_len, 32, None, MAX_EXPR_LEN))

    def build(pts):
        expr = _g(pts[-1][1])
        for i in range(len(pts) - 2, -1, -1):
            (t0, v0), (t1, v1) = pts[i], pts[i + 1]
            span = t1 - t0
            if span <= 1e-9:
                lerp = _g(v1)
            else:
                lerp = "(%s+(%s)*min(max((t-%s)/%s,0),1))" % (_g(v0), _g(v1 - v0), _g(t0), _g(span))
            expr = "if(lt(t,%s),%s,%s)" % (_g(t1), lerp, expr)
        return expr

    points = list(points)
    expr = build(points)
    while len(expr) > max_len and len(points) > MIN_KEYFRAMES:
        keep = [points[0]]
        for i in range(1, len(points) - 1):
            if i % 2 == 0:
                keep.append(points[i])
        keep.append(points[-1])
        if len(keep) >= len(points):
            break
        points = keep
        expr = build(points)
    return (expr, len(points))


def focus_expr(keyframes, axis="x", max_len=MAX_EXPR_LEN):
    """-> (expression, used_keyframes). A piecewise-linear expression in `t` through the keyframes' cx (axis 'x') or cy
    (axis 'y'), nested `if(lt(t,..),..)` from the left, decimated until it fits `max_len` characters."""
    keys = [k for k in (keyframes or []) if isinstance(k, dict)]
    keys = sorted(keys, key=lambda k: _num(k.get("t"), 0.0, None, 0.0))
    field = "cy" if str(axis).lower().startswith("y") else "cx"
    pts = [(_num(k.get("t"), 0.0, None, 0.0), _num(k.get(field), 0.0, 1.0, 0.5)) for k in keys]
    if not pts:
        return ("0.5", 0)
    if len(pts) == 1:
        return (_g(pts[0][1]), 1)
    return _decimate_expr(pts, max_len)


def zoom_expr(keyframes, max_len=MAX_EXPR_LEN):
    """P32: the same piecewise-linear expression for the zoom factor (1.0 = no zoom, clamped to 1.0..4.0)."""
    keys = [k for k in (keyframes or []) if isinstance(k, dict)]
    pts = sorted((_num(k.get("t"), 0.0, None, 0.0), _num(k.get("zoom"), 1.0, 4.0, 1.0)) for k in keys)
    if not pts:
        return ("1", 0)
    if len(pts) == 1:
        return (_g(pts[0][1]), 1)
    return _decimate_expr(pts, max_len)


def remap_keyframes(keyframes, edl):
    """SOURCE-time keyframes -> OUTPUT-time keyframes through the P27 EDL (None = leave them alone). A keyframe inside a
    removed range is dropped; the path then holds the nearest kept value, which is what the render shows."""
    keys = path_keyframes(keyframes)
    if edl is None or not keys:
        return keys
    out = []
    for k in keys:
        t = edl.src_to_out(k["t"])
        if t is None:
            continue
        out.append({"t": round(t, 4), "cx": k["cx"], "cy": k["cy"], "scale": k["scale"]})
    if not out:
        return []
    out.sort(key=lambda k: k["t"])
    return out
