"""mt.ai.transcribe - automatic speech transcription with word timings (P24). Optional dependency: faster-whisper.

Public API (`cache_dir` is keyword-only everywhere; models live in <cache_dir>/models/<name>):
    transcribe(media, language, model, device, word_timestamps, initial_prompt, *, cache_dir, out_dir, on_event, cancel, backend)
    list_models(*, cache_dir) | download_model(name, *, cache_dir, on_event, cancel, downloader) | models_dir(cache_dir)
    build_doc / validate_words_doc (words.json, version 1) | build_cues / srt_text / write_srt / srt_timestamp
Backend contract (injectable, CI uses a fake): backend(model_name, device, model_path) -> obj with
    obj.transcribe(audio_path, language=None|"ar"|"en", word_timestamps=True, initial_prompt=None)
        -> (iterable of {"start","end","text","words":[{"start","end","word","probability"}]}, {"language","duration"})
Downloader contract (injectable): downloader(repo_id, local_dir, progress) where progress(done_bytes, total_bytes).
faster-whisper / huggingface_hub are imported lazily; without them the engine raises EngineError AI_NOT_INSTALLED.
Progress/cancellation use the P03 context through the mt.engine.media helpers. Nothing here draws text: no shaping."""
import importlib.util
import json
import math
import os
import shutil
import socket
from pathlib import Path

from mt.engine import events as _ev
from mt.engine.api import EngineError
from mt.engine.media import (_begin, _check, _ffmpeg, _finish, _fresh_file, _name, _root, _service, _source,
                             _write_json, probe_media)

__all__ = ["LANGUAGES", "MODELS", "DEVICES", "ai_available", "models_dir", "list_models", "download_model",
           "transcribe", "build_doc", "validate_words_doc", "build_cues", "srt_text", "write_srt", "srt_timestamp"]

LANGUAGES = ("auto", "ar", "en")
MODELS = ("tiny", "base", "small", "medium")
DEVICES = ("auto", "cpu", "cuda")
WORDS_VERSION = 1
_REPOS = {m: f"Systran/faster-whisper-{m}" for m in MODELS}
_SIZE_MB = {"tiny": 75, "base": 141, "small": 464, "medium": 1456}      # approximate download sizes
_FILES = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"]
_SR = 16000
_EXTRACT_SHARE = 0.1                                                    # first 10 % of the progress = audio extraction
_OFFLINE_NAMES = ("ConnectionError", "ConnectTimeout", "ReadTimeout", "Timeout", "NewConnectionError", "MaxRetryError",
                  "NameResolutionError", "LocalEntryNotFoundError", "OfflineModeIsEnabled", "gaierror", "ProxyError")


# ------------------------------------------------------------------------------------------------------------- helpers
def _bad(msg, param):
    return EngineError("BAD_ARGUMENT", msg, {"param": param})


def _choice(v, allowed, param):
    if not isinstance(v, str) or v not in allowed:
        raise _bad(f"{param} must be one of: {', '.join(allowed)}", param)
    return v


def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _num(v, d=0.0):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return d
    return f if math.isfinite(f) else d


def _r3(v):
    return abs(round(v, 3) - v) < 1e-9


def _atomic(path, data):
    tmp = path.with_name(f"{path.name}.{os.getpid()}.part")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def ai_available():
    """True when faster-whisper can be imported (checked without importing it)."""
    try:
        return importlib.util.find_spec("faster_whisper") is not None
    except (ImportError, ValueError):
        return False


def _not_installed():
    return EngineError("AI_NOT_INSTALLED", "faster-whisper is not installed. Install it with: pip install faster-whisper",
                       {"package": "faster-whisper", "hint": "pip install faster-whisper"})


def _require_ai():
    if not ai_available():
        raise _not_installed()


class _Scaled:
    """Stands in for the run context while ffmpeg runs: maps 0..100 % onto the first share of the progress."""

    def __init__(self, ctx, k):
        self.ctx, self.k = ctx, k

    def progress(self, pct, t_out=None, fps=None, final=False):
        self.ctx.progress(pct * self.k, t_out=t_out, fps=fps)

    def check_cancel(self):
        self.ctx.check_cancel()


# ------------------------------------------------------------------------------------------------------ model manager
def models_dir(cache_dir):
    return Path(str(cache_dir)) / "models"


def _installed(path):
    return path.is_dir() and (path / "model.bin").is_file() and (path / "config.json").is_file()


def _disk_mb(path):
    total = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
    return int(round(total / 1048576.0))


def list_models(*, cache_dir):
    """[{name, size_mb, installed, path|None}] for tiny/base/small/medium (size_mb = real size when installed, else approximate download size)."""
    if cache_dir in (None, ""):
        raise _bad("cache_dir is required", "cache_dir")
    out = []
    for name in MODELS:
        p = models_dir(cache_dir) / name
        ok = _installed(p)
        out.append({"name": name, "size_mb": _disk_mb(p) if ok else _SIZE_MB[name], "installed": ok,
                    "path": str(p) if ok else None})
    return out


def _is_offline(e):
    for _ in range(8):
        if e is None:
            return False
        if isinstance(e, (ConnectionError, TimeoutError, socket.gaierror)) or type(e).__name__ in _OFFLINE_NAMES:
            return True
        e = e.__cause__ or e.__context__
    return False


def _require_online(timeout=3.0):
    try:
        socket.create_connection(("huggingface.co", 443), timeout=timeout).close()
    except OSError as e:
        raise EngineError("OFFLINE", "no internet connection: the model cannot be downloaded now",
                          {"host": "huggingface.co"}) from e


def _hf_download(repo, local_dir, progress):
    try:
        from huggingface_hub import snapshot_download
        from huggingface_hub.utils import tqdm as base
    except ImportError as e:
        raise _not_installed() from e
    _require_online()
    state = {}

    class _Bar(base):
        def update(self, n=1):
            r = super().update(n)
            if getattr(self, "unit", "") == "B":
                state[id(self)] = (self.n, self.total or 0)
                progress(sum(a for a, _ in state.values()), sum(b for _, b in state.values()))
            return r
    snapshot_download(repo, local_dir=str(local_dir), allow_patterns=_FILES, tqdm_class=_Bar)


@_service
def download_model(name, *, cache_dir, on_event=None, cancel=None, downloader=None):
    """Download one model into <cache_dir>/models/<name> (via a .part folder, renamed when complete).
    -> {model, path, size_mb, installed, already_installed}. Errors: BAD_ARGUMENT, AI_NOT_INSTALLED, OFFLINE, MODEL_DOWNLOAD_FAILED, CANCELLED."""
    name = _choice(name, MODELS, "model")
    if downloader is None:
        _require_ai()
    root = _root(cache_dir)
    final = models_dir(root) / name
    if _installed(final):
        return {"model": name, "path": str(final), "size_mb": _disk_mb(final), "installed": True, "already_installed": True}
    ctx, owned = _begin(on_event, cancel)
    ctx.log(f"downloading the '{name}' model (about {_SIZE_MB[name]} MB)")
    part = final.with_name(f"{name}.{os.getpid()}.part")
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True, exist_ok=True)

    def progress(done, total):
        _check(ctx, cancel)
        if total and total > 0:
            ctx.progress(100.0 * min(done, total) / total)
    try:
        try:
            (downloader or _hf_download)(_REPOS[name], part, progress)
        except (EngineError, _ev.RenderCancelled):
            raise
        except Exception as e:
            if _is_offline(e):
                raise EngineError("OFFLINE", "no internet connection: the model cannot be downloaded now", {"model": name}) from e
            raise EngineError("MODEL_DOWNLOAD_FAILED", f"downloading the '{name}' model failed: {e}", {"model": name}) from e
        if not _installed(part):
            raise EngineError("MODEL_DOWNLOAD_FAILED", f"the downloaded '{name}' model is incomplete", {"model": name})
        shutil.rmtree(final, ignore_errors=True)
        os.replace(part, final)
    finally:
        shutil.rmtree(part, ignore_errors=True)
    _finish(ctx, owned, 0)
    return {"model": name, "path": str(final), "size_mb": _disk_mb(final), "installed": True, "already_installed": False}


# --------------------------------------------------------------------------------------------------------- words.json
def build_doc(segments, language, duration, model):
    """Backend segments -> words.json dict (version 1): 3-decimal times, starts non-decreasing, end >= start, prob float|None."""
    words, segs, lastw, lasts = [], [], 0.0, 0.0
    for sg in segments:
        idx = []
        for w in sg.get("words") or []:
            t = str(w.get("word", w.get("text", "")) or "").strip()
            if not t:
                continue
            s = round(max(_num(w.get("start"), lastw), lastw), 3)
            e = round(max(_num(w.get("end"), s), s), 3)
            pr = w.get("probability", w.get("prob"))
            words.append({"start": s, "end": e, "text": t, "prob": round(float(pr), 4) if _isnum(pr) else None})
            idx.append(len(words) - 1)
            lastw = s
        text = str(sg.get("text") or "").strip() or " ".join(words[i]["text"] for i in idx)
        if not text:
            continue
        s = round(max(_num(sg.get("start"), lasts), lasts), 3)
        e = round(max(_num(sg.get("end"), s), s), 3)
        segs.append({"start": s, "end": e, "text": text, "words": idx})
        lasts = s
    return {"version": WORDS_VERSION, "language": str(language), "duration": round(max(_num(duration), 0.0), 3),
            "model": str(model), "words": words, "segments": segs}


def validate_words_doc(doc):
    """List of schema problems of a words.json dict (empty list = valid)."""
    if not isinstance(doc, dict):
        return ["document is not an object"]
    p = []
    if doc.get("version") != WORDS_VERSION:
        p.append("version must be 1")
    for k in ("language", "model"):
        if not isinstance(doc.get(k), str):
            p.append(f"{k} must be a string")
    if not _isnum(doc.get("duration")) or doc["duration"] < 0:
        p.append("duration must be a number >= 0")
    words, segs = doc.get("words"), doc.get("segments")
    if not isinstance(words, list) or not isinstance(segs, list):
        return p + ["words and segments must be lists"]
    last = -1.0
    for i, w in enumerate(words):
        if not isinstance(w, dict) or not isinstance(w.get("text"), str) or not w["text"].strip():
            p.append(f"words[{i}]: text must be a non-empty string")
            continue
        s, e = w.get("start"), w.get("end")
        if not (_isnum(s) and _isnum(e)):
            p.append(f"words[{i}]: start/end must be numbers")
            continue
        if not (_r3(s) and _r3(e)):
            p.append(f"words[{i}]: times must be rounded to 3 decimals")
        if s < last:
            p.append(f"words[{i}]: start goes backwards")
        if e < s:
            p.append(f"words[{i}]: end < start")
        if "prob" not in w or (w["prob"] is not None and not (_isnum(w["prob"]) and 0 <= w["prob"] <= 1)):
            p.append(f"words[{i}]: prob must be null or a number 0..1")
        last = s
    last = -1.0
    for i, g in enumerate(segs):
        if not isinstance(g, dict) or not isinstance(g.get("text"), str):
            p.append(f"segments[{i}]: bad segment")
            continue
        s, e = g.get("start"), g.get("end")
        if not (_isnum(s) and _isnum(e)):
            p.append(f"segments[{i}]: start/end must be numbers")
            continue
        if s < last:
            p.append(f"segments[{i}]: start goes backwards")
        if e < s:
            p.append(f"segments[{i}]: end < start")
        ix = g.get("words")
        if not isinstance(ix, list) or any(isinstance(j, bool) or not isinstance(j, int) or not 0 <= j < len(words) for j in ix):
            p.append(f"segments[{i}]: words must be indices into words")
        last = s
    return p


# ------------------------------------------------------------------------------------------------------------------ SRT
def srt_timestamp(x):
    ms = max(0, int(round(float(x) * 1000)))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def _wrap(tokens, max_chars):
    lines, cur = [], ""
    for t in tokens:
        if cur and len(cur) + 1 + len(t) > max_chars:
            lines.append(cur)
            cur = t
        else:
            cur = f"{cur} {t}" if cur else t
    if cur:
        lines.append(cur)
    return lines


def _seg_items(doc):
    ws = doc["words"]
    for sg in doc["segments"]:
        items = [(ws[i]["start"], ws[i]["end"], ws[i]["text"]) for i in sg.get("words", [])]
        if not items:                                   # no word timings: spread the segment text over its time span
            toks = sg["text"].split()
            a, b = sg["start"], max(sg["end"], sg["start"])
            tot = sum(len(t) for t in toks) or 1
            for t in toks:
                nxt = a + (sg["end"] - sg["start"]) * len(t) / tot
                items.append((a, nxt, t))
                a = nxt
        if items:
            yield items


def build_cues(doc, max_chars=42, max_duration=6.0, max_lines=2):
    """[(start, end, text)]: words are never split, text is never altered (RTL stays logical order), a cue has at most
    `max_lines` lines of `max_chars` characters (a single longer word keeps its own line) and lasts at most `max_duration` s."""
    if any(isinstance(v, bool) or not isinstance(v, int) or v < 1 for v in (max_chars, max_lines)):
        raise _bad("max_chars and max_lines must be integers >= 1", "max_chars")
    if not _isnum(max_duration) or max_duration <= 0:
        raise _bad("max_duration must be a number > 0", "max_duration")
    groups = []
    for items in _seg_items(doc):
        cur = []
        for it in items:
            if cur and (len(_wrap([x[2] for x in cur + [it]], max_chars)) > max_lines or it[1] - cur[0][0] > max_duration):
                groups.append(cur)
                cur = [it]
            else:
                cur.append(it)
        if cur:
            groups.append(cur)
    out = []
    for g in groups:
        s = g[0][0]
        e = max(g[-1][1], s + 0.04)
        out.append((s, e, "\n".join(_wrap([x[2] for x in g], max_chars))))
    return out


def srt_text(doc, max_chars=42, max_duration=6.0, max_lines=2):
    cues = build_cues(doc, max_chars, max_duration, max_lines)
    return "".join(f"{i}\n{srt_timestamp(s)} --> {srt_timestamp(e)}\n{t}\n\n" for i, (s, e, t) in enumerate(cues, 1))


def write_srt(doc, path, **limits):
    path = Path(path)
    _atomic(path, srt_text(doc, **limits).encode("utf-8"))
    return path


# ------------------------------------------------------------------------------------------------------------ transcribe
class _Adapter:
    def __init__(self, wm):
        self.wm = wm

    def transcribe(self, audio, language=None, word_timestamps=True, initial_prompt=None):
        segs, info = self.wm.transcribe(audio, language=language, word_timestamps=word_timestamps,
                                        initial_prompt=initial_prompt)

        def gen():
            for s in segs:
                yield {"start": s.start, "end": s.end, "text": s.text,
                       "words": [{"start": w.start, "end": w.end, "word": w.word, "probability": w.probability}
                                 for w in (s.words or [])]}
        return gen(), {"language": info.language, "duration": info.duration}


def _real_backend(model, device, model_path):
    try:
        from faster_whisper import WhisperModel
    except ImportError as e:
        raise _not_installed() from e
    dev = device
    if device == "auto":
        try:
            import ctranslate2
            dev = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
        except Exception:
            dev = "cpu"
    return _Adapter(WhisperModel(str(model_path), device=dev, compute_type="float16" if dev == "cuda" else "int8"))


def _extract(p, sig, root, dur, ctx, cancel):
    """ffmpeg -> 16 kHz mono 16-bit wav inside <cache>/asr (reused while the source is unchanged)."""
    params = {"sr": _SR, "ch": 1}
    d = root / "asr"
    d.mkdir(parents=True, exist_ok=True)
    final = d / (_name(p, "asr", params) + ".wav")
    meta = final.with_suffix(".json")
    if _fresh_file(final, meta, sig, params):
        return final
    part = final.with_name(f"{final.stem}.{os.getpid()}.part.wav")
    try:
        _ffmpeg(["-i", str(p), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(_SR), "-c:a", "pcm_s16le", "-f", "wav",
                 str(part)], dur, _Scaled(ctx, _EXTRACT_SHARE), cancel)
        size = part.stat().st_size if part.is_file() else 0
        if size <= 0:
            raise EngineError("MEDIA_FFMPEG_FAILED", "ffmpeg produced no audio output", {"output": final.name})
        os.replace(part, final)
    finally:
        part.unlink(missing_ok=True)
    _write_json(meta, {"src": sig, "params": params, "bytes": size})
    return final


@_service
def transcribe(media, language="auto", model="base", device="auto", word_timestamps=True, initial_prompt=None, *,
               cache_dir, out_dir=None, on_event=None, cancel=None, backend=None):
    """Transcribe the first audio stream of `media` -> {words_path, srt_path, language, duration, model, n_words}.
    Writes words.json + transcript.srt into out_dir (default <cache_dir>/transcripts/<key>). The model must already be installed
    (download_model); errors: BAD_ARGUMENT, AI_NOT_INSTALLED, MODEL_NOT_INSTALLED, MEDIA_NOT_FOUND, MEDIA_NO_AUDIO, CANCELLED."""
    language = _choice(language, LANGUAGES, "language")
    mname = _choice(model, MODELS, "model")
    _choice(device, DEVICES, "device")
    if initial_prompt is not None and not isinstance(initial_prompt, str):
        raise _bad("initial_prompt must be a string", "initial_prompt")
    if backend is None:
        _require_ai()
    p, sig = _source(media)
    root = _root(cache_dir)
    mpath = models_dir(root) / mname
    if backend is None and not _installed(mpath):
        raise EngineError("MODEL_NOT_INSTALLED", f"the '{mname}' model is not installed: download it first (download_model)",
                          {"model": mname, "path": str(mpath)})
    info = probe_media(p, cache_dir=root)
    if not info["audio"]:
        raise EngineError("MEDIA_NO_AUDIO", f"no audio stream in {p.name}", {"path": str(p)})
    ctx, owned = _begin(on_event, cancel)
    ctx.log(f"extracting audio ({_SR} Hz mono)")
    wav = _extract(p, sig, root, info["duration"], ctx, cancel)
    _check(ctx, cancel)
    ctx.log(f"loading the '{mname}' model")
    engine = (backend or _real_backend)(mname, device, mpath)
    _check(ctx, cancel)
    ctx.log("transcribing")
    segs, binfo = engine.transcribe(str(wav), language=None if language == "auto" else language,
                                    word_timestamps=bool(word_timestamps), initial_prompt=initial_prompt)
    binfo = binfo or {}
    dur = _num(info.get("duration")) or _num(binfo.get("duration"))
    got = []
    for sg in segs:
        _check(ctx, cancel)
        got.append(sg)
        if dur > 0:
            ctx.progress(_EXTRACT_SHARE * 100 + (90.0 - 1.0) * min(1.0, _num(sg.get("end")) / dur))
    doc = build_doc(got, binfo.get("language") or (None if language == "auto" else language) or "und", dur, mname)
    probs = validate_words_doc(doc)
    if probs:
        raise EngineError("TRANSCRIBE_INVALID_OUTPUT", "the transcription is not valid: " + "; ".join(probs[:3]),
                          {"problems": probs[:10]})
    key = _name(p, "asr", {"model": mname, "lang": language, "wt": bool(word_timestamps), "prompt": initial_prompt or ""})
    od = Path(str(out_dir)) if out_dir else root / "transcripts" / key
    try:
        od.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise EngineError("OUT_DIR_UNUSABLE", f"cannot create the output folder {od}: {e}", {"path": str(od)}) from e
    wp = od / "words.json"
    _atomic(wp, (json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
    sp = write_srt(doc, od / "transcript.srt")
    _finish(ctx, owned, dur)
    return {"words_path": str(wp), "srt_path": str(sp), "language": doc["language"], "duration": doc["duration"],
            "model": mname, "n_words": len(doc["words"])}
