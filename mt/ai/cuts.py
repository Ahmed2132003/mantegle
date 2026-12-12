"""mt.ai.cuts - automatic cut suggestions from silence and filler words (P29). Stdlib + ffmpeg only; nothing is imported
unless a caller asks for it.

suggest_cuts(media, words=None, params=None, *, fillers=None, cache_dir=None, on_event=None, cancel=None) -> dict
    media   a video or audio file. Silence comes from ffmpeg silencedetect (`-af silencedetect=noise=<db>dB:d=<s>`, output
            discarded with `-f null -`; nothing is encoded).
    words   a P24 words.json dict, or the path of one. Optional: without it only silence is suggested.
    params  {"silence_db": -35.0, "min_silence": 0.45, "pad": 0.08, "min_keep": 0.30}; any subset may be passed.
    fillers None (the bundled mt/ai/fillers.json), a path to a JSON file {"ar": [...], "en": [...]}, or such a dict.
    result  {"version": 1, "media", "duration", "params", "cuts": [{"start","end","reason","confidence","detail"}],
             "silence": [...], "filler": [...], "summary": {...}}. Times are SOURCE seconds rounded to 3 decimals;
             reason is "silence", "filler" or "mixed"; confidence is 0..1.
apply_cuts(edl, accepted, duration=None) -> {"segments": [{"src_in", "src_out", "speed"}]}
    the complement of the accepted cuts inside the EDL's segments (source time). edl may be an mt.edl.Edl, a
    {"segments": [...]} dict, or None - then duration is required and the base is one segment 0..duration.

RULES (documented behaviour, no hidden magic)
 1. A silence longer than params["min_silence"] is a cut; a run of filler words is a cut.
 2. Every cut grows by params["pad"] on both sides, clipped to [0, duration].
 3. Cuts that overlap, or that would leave less than params["min_keep"] of audio between them (or before the first / after
    the last), are merged; a kept piece shorter than min_keep is never produced.
 4. Cuts shorter than 0.01 s after merging are dropped: there is nothing to remove.
 5. Filler matching is case- and punctuation-insensitive, matches single words and multi-word phrases in order, and never
    matches inside a longer word. The lists are DATA (fillers.json, or whatever path the caller passes), never code.
"""
import json
import math
import os
import re
import subprocess
from pathlib import Path

from mt.engine.api import EngineError

__all__ = ["DEFAULTS", "CUTS_VERSION", "FILLERS_PATH", "load_fillers", "parse_silencedetect", "detect_silences",
           "match_fillers", "build_cuts", "suggest_cuts", "apply_cuts"]

CUTS_VERSION = 1
DEFAULTS = {"silence_db": -35.0, "min_silence": 0.45, "pad": 0.08, "min_keep": 0.30}
FILLERS_PATH = Path(__file__).with_name("fillers.json")
_MIN_CUT = 0.01
_PUNCT = "\u060c.,:;!?؟\"'\u201c\u201d\u2018\u2019()[]{}<>-_\u2013\u2014\u2026\u0640"


def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _r3(v):
    return round(float(v) + 0.0, 3)


def _bad(msg, param):
    return EngineError("BAD_ARGUMENT", msg, {"param": param})


def _norm_phrase(text):
    """Lower case, punctuation removed, spaces collapsed: the form both the filler list and the transcript are compared in."""
    t = str(text or "").lower()
    t = "".join(" " if ch in _PUNCT else ch for ch in t)
    return " ".join(t.split())


# ----------------------------------------------------------------------------------------------------------- parameters
def _params(p):
    """Validated copy of DEFAULTS updated with p (unknown keys and out-of-range values raise BAD_ARGUMENT)."""
    out = dict(DEFAULTS)
    if p is None:
        return out
    if not isinstance(p, dict):
        raise _bad("params must be an object", "params")
    for k in p:
        if k not in DEFAULTS:
            raise _bad("unknown parameter %r" % (k,), str(k))
    for k in ("silence_db", "min_silence", "pad", "min_keep"):
        if k in p:
            v = p[k]
            if not _isnum(v):
                raise _bad("%s must be a finite number" % k, k)
            out[k] = float(v)
    if not -100.0 <= out["silence_db"] < 0.0:
        raise _bad("silence_db must be between -100 and 0 (dB)", "silence_db")
    if out["min_silence"] <= 0.0:
        raise _bad("min_silence must be above 0 seconds", "min_silence")
    if not 0.0 <= out["pad"] <= 5.0:
        raise _bad("pad must be between 0 and 5 seconds", "pad")
    if not 0.0 <= out["min_keep"] <= 60.0:
        raise _bad("min_keep must be between 0 and 60 seconds", "min_keep")
    return out


# --------------------------------------------------------------------------------------------------------------- filler
def load_fillers(src=None):
    """{"ar": [...], "en": [...]} of normalised phrases, from a JSON path, a dict, or the bundled fillers.json.
    A missing file is FILLERS_NOT_FOUND, malformed JSON or a wrong shape is FILLERS_INVALID."""
    if src is None:
        src = FILLERS_PATH
    if isinstance(src, (str, os.PathLike)):
        try:
            doc = json.loads(Path(str(src)).read_text(encoding="utf-8"))
        except OSError as e:
            raise EngineError("FILLERS_NOT_FOUND", "cannot read the filler list: %s" % (src,), {"path": str(src)}) from e
        except ValueError as e:
            raise EngineError("FILLERS_INVALID", "the filler list is not valid JSON: %s" % (e,), {"path": str(src)}) from e
    else:
        doc = src
    if not isinstance(doc, dict):
        raise EngineError("FILLERS_INVALID", "the filler list must be an object {\"ar\": [...], \"en\": [...]}", {})
    out = {}
    for lang in ("ar", "en"):
        vals = doc.get(lang, [])
        if vals is None:
            vals = []
        if not isinstance(vals, list) or any(not isinstance(v, str) for v in vals):
            raise EngineError("FILLERS_INVALID", "fillers.%s must be a list of strings" % lang, {"param": "fillers"})
        out[lang] = [p for p in (_norm_phrase(v) for v in vals) if p]
    return out


def match_fillers(words, fillers):
    """Cuts over filler words. words = the P24 words list [{"start", "end", "text", "prob"}]. Multi-word phrases match
    consecutive words. -> [{"start", "end", "reason": "filler", "confidence", "detail"}] in transcript order.
    confidence is the mean of the matched words' probabilities when they all carry one, else 0.7."""
    toks = []
    for w in words or []:
        if not isinstance(w, dict):
            continue
        t = _norm_phrase(w.get("text"))
        s, e = w.get("start"), w.get("end")
        if not t or not _isnum(s) or not _isnum(e):
            continue
        toks.append((t, float(s), float(e), w.get("prob")))
    phrases = sorted({p for lst in fillers.values() for p in lst if p}, key=len, reverse=True)
    singles = {p for p in phrases if " " not in p}
    multi = [p.split(" ") for p in phrases if " " in p]
    hits, i = [], 0
    while i < len(toks):
        span = None
        for parts in multi:
            n = len(parts)
            if i + n <= len(toks) and all(toks[i + k][0] == parts[k] for k in range(n)):
                span = n
                break
        if span is None and toks[i][0] in singles:
            span = 1
        if span:
            probs = [toks[i + k][3] for k in range(span)]
            conf = round(sum(float(p) for p in probs) / span, 3) if all(_isnum(p) for p in probs) else 0.7
            hits.append({"start": _r3(toks[i][1]), "end": _r3(toks[i + span - 1][2]), "reason": "filler",
                         "confidence": conf, "detail": " ".join(toks[i + k][0] for k in range(span))})
            i += span
        else:
            i += 1
    return hits


# -------------------------------------------------------------------------------------------------------------- silence
_SIL_START = re.compile(r"silence_start:\s*(-?[0-9]+(?:\.[0-9]+)?)")
_SIL_END = re.compile(r"silence_end:\s*(-?[0-9]+(?:\.[0-9]+)?)")


def parse_silencedetect(text, duration=None):
    """[(start, end)] of an ffmpeg silencedetect log (stderr). A silence that is still open when the log ends is closed at
    `duration` when one is given, and dropped otherwise. Starts are clipped at 0 and reversed ranges are ignored."""
    out, start = [], None
    for line in str(text or "").splitlines():
        m = _SIL_START.search(line)
        if m:
            start = max(0.0, float(m.group(1)))
            continue
        m = _SIL_END.search(line)
        if m and start is not None:
            end = float(m.group(1))
            if end > start:
                out.append((_r3(start), _r3(end)))
            start = None
    if start is not None and _isnum(duration) and float(duration) > start:
        out.append((_r3(start), _r3(float(duration))))
    return out


def detect_silences(media, silence_db=DEFAULTS["silence_db"], min_silence=DEFAULTS["min_silence"], duration=None):
    """[(start, end)] of the silent stretches of `media`, from one ffmpeg silencedetect pass (no output written)."""
    from mt import common
    p = Path(str(media))
    if not p.is_file():
        raise EngineError("MEDIA_NOT_FOUND", "media file not found: %s" % p, {"path": str(p)})
    ff = common.FFMPEG
    if not ff:
        raise EngineError("FFMPEG_MISSING", "FFmpeg was not found on this computer")
    cmd = [str(ff), "-hide_banner", "-nostdin", "-v", "info", "-i", str(p),
           "-af", "silencedetect=noise=%gdB:d=%g" % (float(silence_db), float(min_silence)), "-f", "null", "-"]
    try:
        r = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           text=True, encoding="utf-8", errors="replace", timeout=900)
    except (OSError, subprocess.SubprocessError) as e:
        raise EngineError("SILENCE_FAILED", "ffmpeg could not run silencedetect: %s" % (e,), {"path": str(p)}) from e
    text = (r.stderr or "") + (r.stdout or "")
    if r.returncode != 0 and "silence_" not in text:
        raise EngineError("SILENCE_FAILED", "ffmpeg silencedetect failed", {"stderr": text[-400:]})
    return parse_silencedetect(text, duration)


# ----------------------------------------------------------------------------------------------------------------- cuts
def build_cuts(silences, filler_hits, params, duration):
    """The suggestion list: silence and filler ranges padded by params["pad"], merged while the gap between them (or
    before the first / after the last) is under params["min_keep"], and dropped when under 0.01 s. -> list of cut dicts."""
    pad, keep = float(params["pad"]), float(params["min_keep"])
    dur = float(duration) if _isnum(duration) and float(duration) > 0 else None
    raw = []
    for s, e in silences or []:
        if _isnum(s) and _isnum(e) and float(e) > float(s):
            raw.append({"start": float(s), "end": float(e), "reason": "silence", "confidence": 1.0,
                        "detail": "%.2f s silent" % (float(e) - float(s))})
    for h in filler_hits or []:
        raw.append({"start": float(h["start"]), "end": float(h["end"]), "reason": "filler",
                    "confidence": float(h.get("confidence", 0.7)), "detail": h.get("detail", "filler")})
    grown = []
    for c in raw:
        a, b = c["start"] - pad, c["end"] + pad
        if dur is not None:
            a, b = max(0.0, a), min(dur, b)
        else:
            a = max(0.0, a)
        if b > a:
            grown.append(dict(c, start=a, end=b))
    grown.sort(key=lambda c: (c["start"], c["end"]))
    merged = []
    for c in grown:
        if merged and c["start"] - merged[-1]["end"] < keep:
            m = merged[-1]
            m["end"] = max(m["end"], c["end"])
            m["confidence"] = max(m["confidence"], c["confidence"])
            if c["reason"] != m["reason"]:
                m["reason"] = "mixed"
                m["detail"] = "%s + %s" % (m["detail"], c["detail"])
            elif c["detail"] not in m["detail"]:
                m["detail"] = "%s + %s" % (m["detail"], c["detail"])
            continue
        merged.append(dict(c))
    if merged and merged[0]["start"] < keep:                     # a kept piece shorter than min_keep at the head
        merged[0]["start"] = 0.0
    if merged and dur is not None and dur - merged[-1]["end"] < keep:
        merged[-1]["end"] = dur
    out = []
    for c in merged:
        if c["end"] - c["start"] < _MIN_CUT:
            continue
        out.append({"start": _r3(c["start"]), "end": _r3(c["end"]), "reason": c["reason"],
                    "confidence": _r3(c["confidence"]), "detail": c["detail"]})
    return out


def _words_of(words):
    """(list of word dicts, duration | None) from a P24 words.json dict or the path of one."""
    if words is None:
        return [], None
    if isinstance(words, (str, os.PathLike)):
        try:
            doc = json.loads(Path(str(words)).read_text(encoding="utf-8"))
        except OSError as e:
            raise EngineError("WORDS_NOT_FOUND", "cannot read the transcript: %s" % (words,), {"path": str(words)}) from e
        except ValueError as e:
            raise EngineError("WORDS_INVALID", "the transcript is not valid JSON: %s" % (e,), {"path": str(words)}) from e
    else:
        doc = words
    if not isinstance(doc, dict) or not isinstance(doc.get("words"), list):
        raise EngineError("WORDS_INVALID", "the transcript must be a words.json object with a 'words' list", {})
    dur = doc.get("duration")
    return doc["words"], (float(dur) if _isnum(dur) and float(dur) > 0 else None)


def _media_duration(media):
    from mt import common
    try:
        return float(common.probe(str(media))["duration"])
    except Exception:                                  # no ffprobe / unreadable: the cut list is still useful
        return None


def suggest_cuts(media, words=None, params=None, *, fillers=None, cache_dir=None, on_event=None, cancel=None):
    """Silence + filler cut suggestions for one media file. See the module docstring for the result shape and the rules.
    `cache_dir`, `on_event` and `cancel` are accepted for symmetry with the other AI/media services; the work is one
    ffmpeg pass and a pure-python match, so nothing is cached and no progress is emitted."""
    from mt import common
    if cancel is not None and hasattr(cancel, "raise_if_cancelled"):
        cancel.raise_if_cancelled()
    p = Path(str(media))
    if not p.is_file():
        raise EngineError("MEDIA_NOT_FOUND", "media file not found: %s" % p, {"path": str(p)})
    prm = _params(params)
    word_list, dur = _words_of(words)
    if dur is None:
        dur = _media_duration(p)
    fl = load_fillers(fillers)
    silences = detect_silences(p, prm["silence_db"], prm["min_silence"], dur) if common.FFMPEG else []
    hits = match_fillers(word_list, fl) if word_list else []
    cuts = build_cuts(silences, hits, prm, dur)
    if cancel is not None and hasattr(cancel, "raise_if_cancelled"):
        cancel.raise_if_cancelled()
    return {"version": CUTS_VERSION, "media": str(p), "duration": _r3(dur) if dur else None, "params": dict(prm),
            "cuts": cuts,
            "silence": [{"start": _r3(s), "end": _r3(e)} for s, e in silences],
            "filler": [dict(h) for h in hits],
            "summary": {"cuts": len(cuts),
                        "removed": _r3(sum(c["end"] - c["start"] for c in cuts)),
                        "silence": len(silences), "filler": len(hits),
                        "fillers": {k: len(v) for k, v in fl.items()}}}


# ---------------------------------------------------------------------------------------------------------- apply_cuts
def _base_segments(edl, duration):
    if edl is None:
        if not _isnum(duration) or float(duration) <= 0:
            raise _bad("apply_cuts needs a duration when there is no EDL", "duration")
        return [(0.0, float(duration), 1.0)]
    segs = edl.segments if hasattr(edl, "segments") else (
        (edl.get("segments") if isinstance(edl, dict) else None))
    if not isinstance(segs, (list, tuple)):
        raise _bad("edl must be an Edl or a {\"segments\": [...]} object", "edl")
    out = []
    for g in segs:
        if hasattr(g, "src_in"):
            out.append((float(g.src_in), float(g.src_out), float(getattr(g, "speed", 1.0) or 1.0)))
        elif isinstance(g, dict) and _isnum(g.get("src_in")) and _isnum(g.get("src_out")):
            sp = g.get("speed", 1.0)
            out.append((float(g["src_in"]), float(g["src_out"]), float(sp) if _isnum(sp) and sp > 0 else 1.0))
        elif isinstance(g, (list, tuple)) and len(g) >= 2 and _isnum(g[0]) and _isnum(g[1]):
            sp = g[2] if len(g) > 2 and _isnum(g[2]) and g[2] > 0 else 1.0
            out.append((float(g[0]), float(g[1]), float(sp)))
        else:
            raise _bad("a segment must be {src_in, src_out, speed}", "edl")
    return out


def _cut_ranges(accepted):
    out = []
    for c in accepted or []:
        if isinstance(c, dict):
            s, e = c.get("start"), c.get("end")
        elif isinstance(c, (list, tuple)) and len(c) >= 2:
            s, e = c[0], c[1]
        else:
            raise _bad("an accepted cut must be {\"start\", \"end\"} or (start, end)", "accepted")
        if not (_isnum(s) and _isnum(e)):
            raise _bad("cut times must be finite numbers", "accepted")
        if float(e) > float(s):
            out.append((float(s), float(e)))
    return sorted(out)


def apply_cuts(edl, accepted, duration=None):
    """The EDL that keeps everything EXCEPT the accepted cuts: each segment of `edl` is split around the cuts that fall
    inside it, the kept pieces stay in source order and keep their speed. Cuts outside the retained ranges are ignored;
    an empty result means the whole video is cut away (callers should refuse to render that)."""
    base = _base_segments(edl, duration)
    cuts = _cut_ranges(accepted)
    out = []
    for a, b, sp in base:
        pieces = [(a, b)]
        for cs, ce in cuts:
            nxt = []
            for ps, pe in pieces:
                if ce <= ps or cs >= pe:
                    nxt.append((ps, pe))
                    continue
                if cs > ps:
                    nxt.append((ps, min(cs, pe)))
                if ce < pe:
                    nxt.append((max(ce, ps), pe))
            pieces = nxt
        for ps, pe in pieces:
            if pe - ps > 1e-6:
                out.append({"src_in": _r3(ps), "src_out": _r3(pe), "speed": sp})
    return {"segments": out}
