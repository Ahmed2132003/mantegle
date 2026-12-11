"""mt.engine.transcribe_selftest - body of the P24 selftest (registered in mt/selftest.py): SRT line breaking, words.json schema,
model manager (fake downloader), fake-backend transcribe end to end, AI_NOT_INSTALLED, RPC methods. The real tiny-model test runs only
when faster-whisper is installed AND MT_P24_CACHE_DIR points to a cache folder holding models/tiny; otherwise it records a SKIP (ok).
`python -m mt.engine.transcribe_selftest` runs it alone."""
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

EN = "the quick brown fox jumps over the lazy dog and keeps running through the green field until night falls"
AR = "مرحبا بكم في برنامج مانتيغل لتحرير الفيديو والترجمة التلقائية للكلمات العربية والإنجليزية بدقة عالية"


def _w(t, a, b, p=0.9):
    return {"start": a, "end": b, "word": " " + t, "probability": p}


SEGS = [
    {"start": 0.0, "end": 1.0, "text": " hello brave world", "words": [_w("hello", 0, .3), _w("brave", .3, .6), _w("world", .6, 1.0)]},
    {"start": 1.0, "end": 2.0, "text": " مرحبا بكم", "words": [_w("مرحبا", 1.0, 1.4), _w("بكم", 1.4, 2.0)]},
]


class _Fake:
    def __init__(self, segs=SEGS, language="en", duration=2.0):
        self.segs, self.language, self.duration, self.calls = segs, language, duration, []

    def __call__(self, model, device, path):
        self.calls.append(("load", model, device))
        return self

    def transcribe(self, audio, language=None, word_timestamps=True, initial_prompt=None):
        self.calls.append(("run", Path(audio).suffix, language, word_timestamps, initial_prompt))
        segs = [dict(s, words=(s["words"] if word_timestamps else [])) for s in self.segs]
        return iter(segs), {"language": self.language, "duration": self.duration}


def _mk(tr, text, per=0.4, words=True):
    toks = text.split()
    ws = [{"start": i * per, "end": (i + 1) * per, "word": " " + t, "probability": 0.9} for i, t in enumerate(toks)]
    return tr.build_doc([{"start": 0.0, "end": len(toks) * per, "text": text, "words": ws if words else []}], "en",
                        len(toks) * per, "tiny")


def _flat(cues):
    return " ".join(t.replace("\n", " ") for _, _, t in cues).split()


def _lines_ok(cues, mc):
    return all(len(ln) <= mc or " " not in ln for _, _, t in cues for ln in t.split("\n")) and all(t.count("\n") <= 1 for _, _, t in cues)


def _code(fn):
    try:
        fn()
    except Exception as e:
        return getattr(e, "code", type(e).__name__)
    return "NO-ERROR"


def _srt(R, tr):
    d = _mk(tr, EN)
    c = tr.build_cues(d)
    R("P24-01a SRT english", len(c) > 1 and _flat(c) == EN.split() and _lines_ok(c, 42), str(c)[:200])
    c = tr.build_cues(_mk(tr, EN, per=1.0))
    R("P24-01b SRT duration limit", len(c) > 3 and all(e - s <= 6.0 + 1e-9 for s, e, _ in c), str([(s, e) for s, e, _ in c]))
    c = tr.build_cues(_mk(tr, AR))
    R("P24-01c SRT arabic (words intact, order unchanged)", len(c) > 1 and _flat(c) == AR.split() and _lines_ok(c, 42), str(c)[:200])
    big = "x" * 60
    c = tr.build_cues(_mk(tr, "a " + big + " b"))
    R("P24-01d SRT never splits a word", _flat(c) == ["a", big, "b"] and any(big in t.split("\n") for _, _, t in c), str(c))
    R("P24-01e SRT custom max_chars", _lines_ok(tr.build_cues(d, max_chars=10), 10))
    txt = tr.srt_text(d)
    R("P24-01f SRT format", tr.srt_timestamp(3723.5) == "01:02:03,500" and txt.startswith("1\n00:00:00,000 --> ")
      and txt.endswith("\n\n"), txt[:80])
    c = tr.build_cues(_mk(tr, EN, words=False))
    R("P24-01g SRT without word timings", bool(c) and _flat(c) == EN.split() and c[0][0] == 0.0
      and abs(c[-1][1] - len(EN.split()) * 0.4) < 0.05, str(c)[:160])
    R("P24-01h SRT bad limits", _code(lambda: tr.build_cues(d, max_chars=0)) == "BAD_ARGUMENT")


def _schema(R, tr):
    messy = [{"start": 1.0, "end": 0.5, "text": "x", "words": [_w("a", 1.0, 0.5, 0.5), {"start": 0.2, "end": 0.4, "word": "  "},
                                                              {"start": 0.3, "end": 0.9, "word": "b", "probability": None}]},
             {"start": 0.1, "end": 0.2, "text": "", "words": []}]
    d = tr.build_doc(messy, "en", 3.0, "tiny")
    R("P24-02a words.json built + valid", tr.validate_words_doc(d) == [] and [w["text"] for w in d["words"]] == ["a", "b"]
      and d["words"][1]["start"] >= d["words"][0]["start"] and d["words"][1]["prob"] is None
      and d["segments"][0]["words"] == [0, 1] and len(d["segments"]) == 1, str(d)[:200])
    bad = dict(d, version=2, words=[dict(d["words"][0], end=-1.0)] + d["words"][1:])
    R("P24-02b words.json problems detected", len(tr.validate_words_doc(bad)) >= 2, str(tr.validate_words_doc(bad)))


def _models(R, tr, tmp, CancelToken, validate_event):
    cd = tmp / "mc"
    lm = tr.list_models(cache_dir=cd)
    R("P24-03a list_models empty", [m["name"] for m in lm] == list(tr.MODELS) and not any(m["installed"] for m in lm)
      and all(m["path"] is None and m["size_mb"] > 0 for m in lm), str(lm)[:200])
    (cd / "models" / "tiny").mkdir(parents=True)
    (cd / "models" / "tiny" / "model.bin").write_bytes(b"x")
    (cd / "models" / "tiny" / "config.json").write_text("{}")
    R("P24-03b list_models installed", tr.list_models(cache_dir=cd)[0]["installed"] is True
      and tr.list_models(cache_dir=cd)[0]["path"] is not None)
    seen, evs = [], []

    def dl(repo, local_dir, progress):
        seen.append(repo)
        progress(0, 100)
        (Path(local_dir) / "config.json").write_text("{}")
        progress(40, 100)
        (Path(local_dir) / "model.bin").write_bytes(b"x" * 10)
        progress(100, 100)
    r = tr.download_model("base", cache_dir=cd, on_event=evs.append, downloader=dl)
    pcts = [e["pct"] for e in evs if e["type"] == "progress"]
    R("P24-03c download_model", r["installed"] and not r["already_installed"] and Path(r["path"]).is_dir()
      and seen == ["Systran/faster-whisper-base"] and all(validate_event(e) == [] for e in evs)
      and pcts == sorted(pcts) and pcts[-1] == 100.0 and not list((cd / "models").glob("*.part")), str((r, pcts)))
    r2 = tr.download_model("base", cache_dir=cd, downloader=dl)
    R("P24-03d download skipped when installed", r2["already_installed"] and len(seen) == 1)

    def off(repo, local_dir, progress):
        raise ConnectionError("no route to host")
    R("P24-03e offline -> OFFLINE", _code(lambda: tr.download_model("small", cache_dir=cd, downloader=off)) == "OFFLINE"
      and not (cd / "models" / "small").exists() and not list((cd / "models").glob("*.part")))
    tok = CancelToken()
    tok.cancel()
    R("P24-03f download cancel", _code(lambda: tr.download_model("medium", cache_dir=cd, cancel=tok, downloader=dl)) == "CANCELLED"
      and not (cd / "models" / "medium").exists())


def _errors(R, tr, tmp):
    dummy = tmp / "dummy.wav"
    dummy.write_bytes(b"RIFF")
    cd = tmp / "ec"
    R("P24-04a bad arguments", _code(lambda: tr.transcribe(str(dummy), language="xx", cache_dir=cd)) == "BAD_ARGUMENT"
      and _code(lambda: tr.transcribe(str(dummy), model="huge", cache_dir=cd)) == "BAD_ARGUMENT"
      and _code(lambda: tr.download_model("huge", cache_dir=cd)) == "BAD_ARGUMENT")
    orig = tr.ai_available
    try:
        tr.ai_available = lambda: False
        try:
            tr.transcribe(str(dummy), cache_dir=cd)
            code, hint = "NO-ERROR", ""
        except Exception as e:
            code, hint = getattr(e, "code", "?"), str((getattr(e, "details", None) or {}).get("hint"))
        R("P24-04b AI_NOT_INSTALLED", code == "AI_NOT_INSTALLED" and "pip install" in hint, f"{code} {hint}")
        tr.ai_available = lambda: True
        R("P24-04c MODEL_NOT_INSTALLED", _code(lambda: tr.transcribe(str(dummy), cache_dir=cd)) == "MODEL_NOT_INSTALLED")
    finally:
        tr.ai_available = orig


def _sine(C, path):
    subprocess.run([str(C.FFMPEG), "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", str(path)],
                   check=True, timeout=60)


def _fake(R, tr, tmp, C, CancelToken, validate_event):
    if not (C.FFMPEG and C.FFPROBE):
        R("P24-05 fake backend", True, "SKIP: ffmpeg not found")
        return
    wav = tmp / "in.wav"
    _sine(C, wav)
    cache, evs, fk = tmp / "fc", [], _Fake()
    r = tr.transcribe(str(wav), "auto", "tiny", "cpu", initial_prompt="Mantegle, RPC", cache_dir=cache, on_event=evs.append,
                      backend=fk)
    doc = tr.json.loads(Path(r["words_path"]).read_text(encoding="utf-8"))
    pcts = [e["pct"] for e in evs if e["type"] == "progress"]
    R("P24-05a transcribe result + files", set(r) == {"words_path", "srt_path", "language", "duration", "model", "n_words"}
      and r["n_words"] == 5 == len(doc["words"]) and r["language"] == "en" and r["model"] == "tiny"
      and tr.validate_words_doc(doc) == [] and "-->" in Path(r["srt_path"]).read_text(encoding="utf-8")
      and "مرحبا بكم" in Path(r["srt_path"]).read_text(encoding="utf-8"), str(r))
    R("P24-05b backend call", fk.calls == [("load", "tiny", "cpu"), ("run", ".wav", None, True, "Mantegle, RPC")], str(fk.calls))
    R("P24-05c events", bool(evs) and all(validate_event(e) == [] for e in evs) and pcts == sorted(pcts) and pcts[-1] == 100.0,
      str(pcts))
    w = next((cache / "asr").glob("*.wav"))
    with wave.open(str(w)) as f:
        ok = f.getframerate() == 16000 and f.getnchannels() == 1 and f.getsampwidth() == 2
    R("P24-05d audio is 16 kHz mono", ok)
    fk2, od = _Fake(), tmp / "od"
    r2 = tr.transcribe(str(wav), "ar", "tiny", word_timestamps=False, cache_dir=cache, out_dir=od, backend=fk2)
    d2 = tr.json.loads(Path(r2["words_path"]).read_text(encoding="utf-8"))
    R("P24-05e no word timestamps + out_dir", Path(r2["words_path"]).parent == od and d2["words"] == [] and len(d2["segments"]) == 2
      and fk2.calls[1][2:4] == ("ar", False) and Path(r2["srt_path"]).read_text(encoding="utf-8").startswith("1\n"), str(fk2.calls))
    tok = CancelToken()
    tok.cancel()
    R("P24-05f transcribe cancel", _code(lambda: tr.transcribe(str(wav), cache_dir=cache, cancel=tok, backend=_Fake())) == "CANCELLED")


def _rpc(R, tr, tmp):
    from mt.engine.rpc_selftest import _Cli
    root = tmp / "rpc"
    root.mkdir()
    c = _Cli(root)
    try:
        h = c.call("hello").get("result") or {}
        lm = c.call("list_models", {"cache_dir": str(root / "c")}).get("result") or {}
        rt = c.call("transcribe", {"media": str(root / "missing.wav"), "cache_dir": str(root / "c")}, 60)
        code = (rt.get("error") or {}).get("code")
        expect = "AI_NOT_INSTALLED" if not tr.ai_available() else "MEDIA_NOT_FOUND"
        R("P24-06a RPC registered + list_models", {"transcribe", "list_models", "download_model"} <= set(h.get("methods", []))
          and [m["name"] for m in lm.get("models", [])] == list(tr.MODELS) and lm.get("ai_installed") == tr.ai_available(), str(lm)[:200])
        R("P24-06b RPC transcribe error", code == expect, f"{code} (expected {expect})")
        R("P24-06c RPC argument errors", (c.call("download_model", {"model": "huge"}).get("error") or {}).get("code") == "BAD_ARGUMENT"
          and (c.call("transcribe", {}).get("error") or {}).get("code") == "INVALID_ARGUMENT"
          and (c.call("cancel", {"jobId": "req-999"}).get("error") or {}).get("code") == "JOB_NOT_FOUND")
    finally:
        rc = c.close()
    R("P24-06d RPC clean exit", rc == 0 and not c.bad, f"exit {rc}, {len(c.bad)} non-JSON lines")


def _real(R, tr, tmp, C):
    cd = os.environ.get("MT_P24_CACHE_DIR", "")
    if not tr.ai_available():
        R("P24-07 real tiny model", True, "SKIP: faster-whisper is not installed")
    elif not (C.FFMPEG and C.FFPROBE):
        R("P24-07 real tiny model", True, "SKIP: ffmpeg not found")
    elif not cd or not (Path(cd) / "models" / "tiny" / "model.bin").is_file():
        R("P24-07 real tiny model", True, "SKIP: set MT_P24_CACHE_DIR to a cache folder with models/tiny (download_model first)")
    else:
        wav = tmp / "real.wav"
        _sine(C, wav)
        r = tr.transcribe(str(wav), "en", "tiny", cache_dir=cd, out_dir=tmp / "real_out")
        doc = tr.json.loads(Path(r["words_path"]).read_text(encoding="utf-8"))
        R("P24-07 real tiny model", tr.validate_words_doc(doc) == [] and r["model"] == "tiny", str(r))


def run_p24(rec):
    from mt import common as C
    from mt.ai import transcribe as tr
    from mt.engine import CancelToken
    from mt.engine.events import validate_event
    from mt.engine.media_selftest import _recorder
    R = _recorder(rec)
    tmp = Path(tempfile.mkdtemp(prefix="p24_"))
    try:
        _srt(R, tr)
        _schema(R, tr)
        _models(R, tr, tmp, CancelToken, validate_event)
        _errors(R, tr, tmp)
        _fake(R, tr, tmp, C, CancelToken, validate_event)
        _rpc(R, tr, tmp)
        _real(R, tr, tmp, C)
    except Exception as e:
        R("P24-CRASH", False, f"{type(e).__name__}: {e}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    bad = []

    def _rec(name, ok, detail=""):
        print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))
        if not ok:
            bad.append(name)
    run_p24(_rec)
    sys.exit(1 if bad else 0)
