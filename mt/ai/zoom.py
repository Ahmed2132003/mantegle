"""mt.ai.zoom - P32: automatic punch-in zoom on the emphasis moments of a take.

MOMENTS. Three cheap signals, all optional and all data-driven:
  - keyword hits in the P24 words.json (a word equals one of the emphasis words, case-folded, punctuation stripped),
  - audio RMS peaks (one ffmpeg pass, or a list of {t, rms} the caller already has),
  - sentence starts (the first word, a word after . ! ? ؟ ، or a pause of at least `pause` seconds).
`emphasis_moments` keeps them `min_gap` seconds apart, in time order, and returns [{t, reason, weight}].

KEYFRAMES. `zoom_keyframes` turns each moment into a punch-in: zoom ramps from 1.0 to the preset's zoom over `attack`,
holds for `hold`, and releases over `release`, so the move is symmetric and never snaps. Every keyframe is
{"t", "zoom"} with zoom >= 1.0, times strictly increasing and rounded to 3 decimals. Presets: subtle (1.08), normal (1.15),
punchy (1.25).

REF RAME PATH. `merge_path_zoom(path, zoom)` folds the zoom into a P31 reframe path: the result has the union of the times,
each keyframe carrying the interpolated cx / cy / scale of the path and the interpolated zoom. `mt.templates.t4.reframe`
turns the zoom into one more piecewise-linear ffmpeg expression, so the renderer zooms without a second pass.

DETERMINISM. Nothing here samples randomness: the same words, peaks and preset give the same keyframes, byte for byte, and
the sort is stable (time, then reason, then weight) so equal timestamps cannot reorder.

Public: PRESETS, DEFAULT_KEYWORDS, load_words, emphasis_moments, zoom_keyframes, merge_path_zoom, rms_peaks, parse_rms_metadata."""
import math

PRESETS = {
    "subtle": {"zoom": 1.08, "attack": 0.25, "hold": 0.60, "release": 0.45, "min_gap": 3.0},
    "normal": {"zoom": 1.15, "attack": 0.22, "hold": 0.55, "release": 0.40, "min_gap": 2.5},
    "punchy": {"zoom": 1.25, "attack": 0.16, "hold": 0.50, "release": 0.35, "min_gap": 2.0},
}
ZOOM_MIN, ZOOM_MAX = 1.0, 1.6
DEFAULT_KEYWORDS = (
    # Arabic (Egyptian) emphasis words, then English
    "أهم", "اهم", "مهم", "خطير", "جديد", "أقوى", "اقوى", "أكبر", "اكبر", "أسرع", "اسرع",
    "مجانا", "مجانًا", "ببلاش", "السر", "الحقيقة", "غلط", "صح", "أكيد", "اكيد", "خد بالك",
    "important", "key", "best", "worst", "biggest", "fastest", "free", "secret", "truth",
    "wrong", "right", "never", "always", "now",
)
SENTENCE_END = (".", "!", "?", "؟", "،", ":", ";", "…", "。", "！", "？")
PAUSE = 0.6
EPS = 1e-6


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


def load_words(words):
    """A words.json as a dict, a path to one, or None -> the word list [{start, end, text}] ([] when unavailable)."""
    import json
    if words is None:
        return []
    if isinstance(words, str):
        try:
            with open(words, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            return []
    elif isinstance(words, dict):
        data = words
    else:
        return []
    lst = data.get("words") if isinstance(data, dict) else None
    return [w for w in lst if isinstance(w, dict)] if isinstance(lst, list) else []


def preset(name):
    """A complete preset dict for 'subtle' / 'normal' / 'punchy' (unknown or junk -> normal)."""
    key = str(name or "").strip().lower()
    return dict(PRESETS.get(key, PRESETS["normal"]))


def _norm_word(text):
    return str(text or "").strip().strip("\"'«»()[]{}").casefold()


def _ends_sentence(text):
    t = str(text or "").strip()
    return bool(t) and t[-1] in SENTENCE_END


# ---- moments -----------------------------------------------------------------------------------------------------------------
def emphasis_moments(words, audio_peaks=None, keywords=None, min_gap=None, sentence_starts=True, pause=PAUSE):
    """[{t, reason, weight}] for the emphasis moments of a take, kept `min_gap` seconds apart.

    words: the P24 word list [{start, end, text}]. audio_peaks: [{t, rms}] (see rms_peaks), optional.
    keywords: the emphasis words (defaults to DEFAULT_KEYWORDS); pass () to switch keyword hits off.
    Ties are impossible: the list is sorted by (t, reason) before the spacing pass, so the output is deterministic."""
    kw = {_norm_word(w) for w in (DEFAULT_KEYWORDS if keywords is None else keywords)}
    gap = _num(min_gap, 0.0, None, PRESETS["normal"]["min_gap"])
    raw = []
    prev_end = None
    for i, w in enumerate(words or []):
        try:
            start = float(w["start"])
        except (KeyError, TypeError, ValueError):
            continue
        text = w.get("text", "")
        if kw and _norm_word(text) in kw:
            raw.append((start, "keyword", 1.0))
        if sentence_starts:
            started = i == 0 or _ends_sentence(prev_end[1]) if prev_end else i == 0
            if not started and prev_end is not None and start - prev_end[0] >= pause:
                started = True
            if started:
                raw.append((start, "sentence", 0.6))
        prev_end = (float(w.get("end", start)), text)
    for peak in audio_peaks or []:
        t = _num(peak.get("t"), 0.0, None, None)
        if t is None:
            continue
        raw.append((t, "peak", 0.8))
    raw.sort(key=lambda m: (round(m[0], 3), m[1], -m[2]))
    out = []
    for t, reason, weight in raw:
        if out and t - out[-1]["t"] < gap - EPS:
            continue
        out.append({"t": round(t, 3), "reason": reason, "weight": round(weight, 3)})
    return out


# ---- audio peaks -------------------------------------------------------------------------------------------------------------
def parse_rms_metadata(text, window=None):
    """ffmpeg ametadata RMS lines -> [{t, rms}]. Accepts `lavfi.astats.Overall.RMS_level=-23.4` with `pts_time:1.2`
    above it, which is what `-af astats=metadata=1:reset=1,ametadata=print` writes."""
    out = []
    t = None
    for line in str(text or "").splitlines():
        line = line.strip()
        if line.startswith("frame:") and "pts_time:" in line:
            try:
                t = float(line.split("pts_time:")[1].split()[0])
            except (IndexError, ValueError):
                t = None
        elif "RMS_level=" in line and t is not None:
            try:
                rms = float(line.split("RMS_level=")[1].split()[0])
            except (IndexError, ValueError):
                continue
            if math.isfinite(rms):
                out.append({"t": round(t, 3), "rms": rms})
            t = None
    return out


def rms_peaks(media, window=0.5, top=12, relative=1.5):
    """Local RMS peaks of a clip: ONE ffmpeg pass (astats per `window` seconds), the loudest local maxima at least
    `relative` dB above the median. Returns [{t, rms}]. Empty when ffmpeg cannot analyse the file."""
    import subprocess
    from mt import common as _c
    rate = 8000
    n = max(160, int(rate * float(window)))
    af = "aresample=%d,asetnsamples=n=%d,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level" % (rate, n)
    try:
        r = subprocess.run([_c.FFMPEG, "-v", "info", "-nostdin", "-i", str(media), "-vn", "-af", af, "-f", "null", "-"],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           text=True, encoding="utf-8", errors="replace")
    except (OSError, ValueError, subprocess.SubprocessError):
        return []
    samples = parse_rms_metadata((r.stderr or "") + "\n" + (r.stdout or ""))
    if len(samples) < 3:
        return []
    values = sorted(s["rms"] for s in samples)
    median = values[len(values) // 2]
    peaks = []
    for i, s in enumerate(samples):
        left = samples[i - 1]["rms"] if i > 0 else -120.0
        right = samples[i + 1]["rms"] if i + 1 < len(samples) else -120.0
        if s["rms"] >= left and s["rms"] >= right and s["rms"] >= median + float(relative):
            peaks.append(s)
    peaks.sort(key=lambda s: (-s["rms"], s["t"]))
    return sorted(peaks[: int(top)], key=lambda s: s["t"])


# ---- keyframes ---------------------------------------------------------------------------------------------------------------
def zoom_keyframes(moments, preset_name="normal", duration=None, base=1.0):
    """[{t, zoom}] ramps for the given moments: 1.0 -> zoom -> hold -> 1.0, symmetric, never below 1.0.
    Times are strictly increasing and rounded to 3 decimals; a ramp that would overlap the previous one is skipped."""
    p = preset(preset_name) if isinstance(preset_name, str) else dict(PRESETS["normal"])
    zoom = _num(p.get("zoom"), ZOOM_MIN, ZOOM_MAX, PRESETS["normal"]["zoom"])
    attack = _num(p.get("attack"), 0.01, None, 0.2)
    hold = _num(p.get("hold"), 0.0, None, 0.5)
    release = _num(p.get("release"), 0.01, None, 0.4)
    base = _num(base, ZOOM_MIN, ZOOM_MAX, 1.0)
    limit = _num(duration, 0.0, None, None)
    keys = []
    last_t = -1.0
    for m in moments or []:
        t = _num(m.get("t") if isinstance(m, dict) else m, 0.0, None, None)
        if t is None:
            continue
        start = max(0.0, t - attack)
        if t - start < 0.02:
            start = max(0.0, t - 0.02)                # a moment at the very start still gets a (short) ramp
        if start <= last_t + EPS:
            continue                                  # would overlap the previous ramp: skip this moment
        if limit is not None and t >= limit:
            continue
        peak = max(t, start + 0.02)
        seq = [(start, base), (peak, zoom), (peak + hold, zoom), (peak + hold + release, base)]
        if limit is not None:
            seq = [(min(tt, limit), zz) for tt, zz in seq if tt <= limit + EPS]
        for tt, zz in seq:
            tt = round(tt, 3)
            if keys and tt <= keys[-1]["t"] + EPS:
                keys[-1]["zoom"] = round(max(keys[-1]["zoom"], zz), 4)   # same instant: keep the larger zoom
                continue
            keys.append({"t": tt, "zoom": round(zz, 4)})
        last_t = keys[-1]["t"] if keys else last_t
    return keys


def _lerp(points, t, default):
    """Piecewise-linear value at t through [(t, v)] (already sorted)."""
    if not points:
        return default
    if t <= points[0][0]:
        return points[0][1]
    for (t0, v0), (t1, v1) in zip(points, points[1:]):
        if t <= t1:
            span = t1 - t0
            return v0 if span <= EPS else v0 + (v1 - v0) * (t - t0) / span
    return points[-1][1]


def merge_path_zoom(path, zoom, centre=(0.5, 0.5)):
    """Fold the zoom keyframes into a P31 reframe path: the union of the times, each keyframe carrying the interpolated
    cx / cy / scale of the path plus the zoom (1.0 where the zoom says nothing). Deterministic: times are sorted and
    rounded to 3 decimals, duplicate times collapse to the later value."""
    pkeys = []
    for k in path or []:
        if not isinstance(k, dict):
            continue
        t = _num(k.get("t"), 0.0, None, None)
        if t is None:
            continue
        pkeys.append({"t": t, "cx": _num(k.get("cx"), 0.0, 1.0, centre[0]),
                      "cy": _num(k.get("cy"), 0.0, 1.0, centre[1]),
                      "scale": _num(k.get("scale"), 0.0, 1.0, 0.0) or 0.0})
    pkeys.sort(key=lambda k: k["t"])
    zkeys = [(k["t"], k["zoom"]) for k in (zoom or []) if isinstance(k, dict) and _num(k.get("t")) is not None]
    zkeys.sort()
    times = sorted({round(k["t"], 3) for k in pkeys} | {round(t, 3) for t, _ in zkeys})
    px = [(k["t"], k["cx"]) for k in pkeys]
    py = [(k["t"], k["cy"]) for k in pkeys]
    ps = [(k["t"], k["scale"]) for k in pkeys]
    out = []
    for t in times:
        out.append({"t": t,
                    "cx": round(_lerp(px, t, centre[0]), 5),
                    "cy": round(_lerp(py, t, centre[1]), 5),
                    "scale": round(_lerp(ps, t, 0.0), 5),
                    "zoom": round(max(ZOOM_MIN, _lerp(zkeys, t, 1.0)), 4)})
    return out
