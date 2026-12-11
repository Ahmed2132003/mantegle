"""mt.engine.cuts_selftest - body of the P29 selftest (registered in mt/selftest.py): the silencedetect parser, the filler
matcher, the padding / merge rules, apply_cuts, a synthetic audio file with a known silence, and the RPC method.
`python -m mt.engine.cuts_selftest` runs it alone."""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

_LOG = """\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'in.mp4':
  Duration: 00:00:12.00, start: 0.000000, bitrate: 800 kb/s
[silencedetect @ 0x55d0] silence_start: 1.52
[silencedetect @ 0x55d0] silence_end: 4.02 | silence_duration: 2.5
[silencedetect @ 0x55d0] silence_start: 6.4
[silencedetect @ 0x55d0] silence_end: 7.9 | silence_duration: 1.5
[silencedetect @ 0x55d0] silence_start: 10.5
"""


def _w(t, a, b, p=0.9):
    return {"start": a, "end": b, "text": t, "prob": p}


def run_p29(rec):
    from mt.ai import cuts as C
    from mt.engine.api import EngineError

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P29-" + cid, bool(ok), detail)

    def raises(code, fn):
        try:
            fn()
        except EngineError as e:
            return e.code == code, "%s" % (e.code,)
        except Exception as e:
            return False, "%s: %s" % (type(e).__name__, e)
        return False, "no error"

    def t_parse():
        got = C.parse_silencedetect(_LOG, 12.0)
        open_only = C.parse_silencedetect(_LOG, None)
        empty = C.parse_silencedetect("no silence here", 5.0)
        junk = C.parse_silencedetect("silence_start: -0.5\nsilence_end: 1.0\nsilence_start: 2\nsilence_end: 2\n", None)
        ok = (got == [(1.52, 4.02), (6.4, 7.9), (10.5, 12.0)] and open_only == [(1.52, 4.02), (6.4, 7.9)]
              and empty == [] and junk == [(0.0, 1.0)])
        return ok, "got=%r open=%r junk=%r" % (got, open_only, junk)
    chk("PARSE", t_parse)

    def t_params():
        d = C._params(None)
        mix = C._params({"silence_db": -50, "pad": 0.2})
        bad = [raises("BAD_ARGUMENT", lambda: C._params({"nope": 1}))[0],
               raises("BAD_ARGUMENT", lambda: C._params({"pad": -1}))[0],
               raises("BAD_ARGUMENT", lambda: C._params({"min_silence": 0}))[0],
               raises("BAD_ARGUMENT", lambda: C._params({"silence_db": 5}))[0],
               raises("BAD_ARGUMENT", lambda: C._params({"pad": "x"}))[0],
               raises("BAD_ARGUMENT", lambda: C._params({"min_keep": True}))[0],
               raises("BAD_ARGUMENT", lambda: C._params([1]))[0]]
        ok = (d == C.DEFAULTS and mix["silence_db"] == -50.0 and mix["pad"] == 0.2 and mix["min_keep"] == 0.3
              and all(bad))
        return ok, "defaults=%r mix=%r bad=%r" % (d, mix, bad)
    chk("PARAMS", t_params)

    def t_fillers():
        words = [_w(" hello", 0.0, 0.3, 0.9), _w(" يعني", 0.3, 0.6, 0.8), _w(" fine", 0.6, 0.9, 0.95),
                 _w(" You", 1.0, 1.2, 0.7), _w(" know,", 1.2, 1.5, 0.6), _w(" يعني", 2.0, 2.2, None)]
        fl = C.load_fillers()
        hits = C.match_fillers(words, fl)
        custom = C.match_fillers(words, C.load_fillers({"ar": ["hello"], "en": ["fine"]}))
        ok = ([h["detail"] for h in hits] == ["يعني", "you know", "يعني"]
              and hits[0]["start"] == 0.3 and hits[0]["end"] == 0.6 and abs(hits[0]["confidence"] - 0.8) < 1e-9
              and hits[1]["start"] == 1.0 and hits[1]["end"] == 1.5 and hits[2]["confidence"] == 0.7
              and [h["detail"] for h in custom] == ["hello", "fine"]
              and "يعني" not in [h["detail"] for h in custom])
        return ok, "hits=%r custom=%r" % (hits, custom)
    chk("FILLERS", t_fillers)

    def t_filler_files():
        d = Path(tempfile.mkdtemp(prefix="p29_fl_"))
        try:
            p = d / "mine.json"
            p.write_text(json.dumps({"ar": ["يعني"], "en": ["UM"]}), encoding="utf-8")
            fl = C.load_fillers(p)
            bad = d / "bad.json"
            bad.write_text("{not json", encoding="utf-8")
            wrong = d / "wrong.json"
            wrong.write_text(json.dumps({"en": "um"}), encoding="utf-8")
            ok = (fl["en"] == ["um"] and fl["ar"] == ["يعني"]
                  and raises("FILLERS_NOT_FOUND", lambda: C.load_fillers(d / "nope.json"))[0]
                  and raises("FILLERS_INVALID", lambda: C.load_fillers(bad))[0]
                  and raises("FILLERS_INVALID", lambda: C.load_fillers(wrong))[0])
            return ok, "%r" % (fl,)
        finally:
            shutil.rmtree(d, ignore_errors=True)
    chk("FILLER-FILES", t_filler_files)

    def t_pad_merge():
        prm = dict(C.DEFAULTS, pad=0.1, min_keep=0.5)
        one = C.build_cuts([(2.0, 3.0)], [], prm, 10.0)
        near = C.build_cuts([(2.0, 3.0), (3.2, 4.0)], [], prm, 10.0)
        far = C.build_cuts([(2.0, 3.0), (6.0, 7.0)], [], prm, 10.0)
        head = C.build_cuts([(0.2, 1.0)], [], prm, 10.0)
        tail = C.build_cuts([(9.5, 9.95)], [], prm, 10.0)
        mixed = C.build_cuts([(2.0, 3.0)], [{"start": 3.1, "end": 3.4, "reason": "filler", "confidence": 0.8,
                                             "detail": "يعني"}], prm, 10.0)
        tiny = C.build_cuts([(2.0, 2.005)], [], dict(C.DEFAULTS, pad=0.0), 10.0)
        ok = ([(c["start"], c["end"]) for c in one] == [(1.9, 3.1)]
              and [(c["start"], c["end"]) for c in near] == [(1.9, 4.1)]
              and [(c["start"], c["end"]) for c in far] == [(1.9, 3.1), (5.9, 7.1)]
              and [(c["start"], c["end"]) for c in head] == [(0.0, 1.1)]
              and [(c["start"], c["end"]) for c in tail] == [(9.4, 10.0)]
              and len(mixed) == 1 and mixed[0]["reason"] == "mixed" and abs(mixed[0]["confidence"] - 1.0) < 1e-9
              and tiny == [])
        return ok, "one=%r near=%r far=%r head=%r tail=%r mixed=%r tiny=%r" % (one, near, far, head, tail, mixed, tiny)
    chk("PAD-MERGE", t_pad_merge)

    def t_apply():
        base = {"segments": [{"src_in": 0, "src_out": 10, "speed": 1.0},
                             {"src_in": 20, "src_out": 24, "speed": 2.0}]}
        a = C.apply_cuts(base, [{"start": 2, "end": 3}, {"start": 6, "end": 7}])
        b = C.apply_cuts(base, [(21, 22), (0, 1), (100, 101)])
        c = C.apply_cuts(None, [(1, 2)], duration=4)
        d = C.apply_cuts({"segments": [(0, 4)]}, [(0, 4)])
        ok = ([g["src_in"] for g in a["segments"]] == [0, 3, 7, 20]
              and [g["src_out"] for g in a["segments"]] == [2, 6, 10, 24]
              and [g["speed"] for g in a["segments"]] == [1.0, 1.0, 1.0, 2.0]
              and [(g["src_in"], g["src_out"], g["speed"]) for g in b["segments"]] == [(1.0, 10.0, 1.0), (20.0, 21.0, 2.0), (22.0, 24.0, 2.0)]
              and [(g["src_in"], g["src_out"]) for g in c["segments"]] == [(0.0, 1.0), (2.0, 4.0)]
              and d["segments"] == []
              and raises("BAD_ARGUMENT", lambda: C.apply_cuts(None, [(0, 1)]))[0]
              and raises("BAD_ARGUMENT", lambda: C.apply_cuts(base, [{"start": "x"}]))[0])
        return ok, "a=%r b=%r c=%r d=%r" % (a, b, c, d)
    chk("APPLY", t_apply)

    def t_synthetic():
        from mt import common
        if not (common.FFMPEG and common.FFPROBE):
            return True, "ffmpeg missing: skipped"
        d = Path(tempfile.mkdtemp(prefix="p29_audio_"))
        try:
            wav = d / "known.wav"
            r = subprocess.run([str(common.FFMPEG), "-y", "-v", "error",
                                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=1",
                                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=3",
                                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=2",
                                "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]", "-map", "[a]", str(wav)],
                               capture_output=True, text=True, timeout=120)
            if r.returncode != 0:
                return False, "could not build the test wav: " + (r.stderr or "")[-200:]
            words = {"version": 1, "language": "ar", "duration": 6.0, "model": "test",
                     "words": [_w(" يعني", 4.5, 4.9, 0.9)], "segments": []}
            doc = C.suggest_cuts(str(wav), words, {"silence_db": -40, "min_silence": 0.5, "pad": 0.1,
                                                   "min_keep": 0.3})
            sil = [c for c in doc["cuts"] if c["reason"] == "silence"]
            fil = [c for c in doc["cuts"] if c["reason"] == "filler"]
            ok = (len(doc["cuts"]) == 2 and len(sil) == 1 and len(fil) == 1
                  and abs(sil[0]["start"] - 0.9) <= 0.06 and abs(sil[0]["end"] - 4.1) <= 0.06
                  and abs(fil[0]["start"] - 4.4) <= 0.001 and abs(fil[0]["end"] - 5.0) <= 0.001
                  and doc["summary"]["cuts"] == 2 and doc["duration"] and abs(doc["duration"] - 6.0) <= 0.1)
            return ok, "cuts=%r summary=%r" % (doc["cuts"], doc["summary"])
        finally:
            shutil.rmtree(d, ignore_errors=True)
    chk("SYNTHETIC-AUDIO", t_synthetic)

    def t_errors():
        d = Path(tempfile.mkdtemp(prefix="p29_err_"))
        try:
            empty = d / "empty.mp4"
            empty.write_bytes(b"")
            ok = (raises("MEDIA_NOT_FOUND", lambda: C.suggest_cuts(str(d / "nope.mp4")))[0]
                  and raises("WORDS_INVALID", lambda: C.suggest_cuts(str(empty), {"words": "x"}))[0])
            return ok, "ok"
        finally:
            shutil.rmtree(d, ignore_errors=True)
    chk("ERRORS", t_errors)

    def t_rpc():
        from mt import common
        from mt.engine.rpc_selftest import _Cli
        d = Path(tempfile.mkdtemp(prefix="p29_rpc_"))
        c = None
        try:
            c = _Cli(d)
            hello = c.call("hello")
            bad = c.call("suggest_cuts", {"path": str(d / "missing.mp4")})
            okp = c.call("suggest_cuts", {"path": str(d / "missing.mp4"), "params": {"pad": -1}})
            ok = ("suggest_cuts" in (hello.get("result") or {}).get("methods", [])
                  and (bad.get("error") or {}).get("code") == "MEDIA_NOT_FOUND"
                  and (okp.get("error") or {}).get("code") in ("MEDIA_NOT_FOUND", "INVALID_ARGUMENT", "BAD_ARGUMENT"))
            return ok, "hello=%r bad=%r" % ((hello.get("result") or {}).get("methods"), bad.get("error"))
        finally:
            if c is not None:
                c.close()
            shutil.rmtree(d, ignore_errors=True)
    chk("RPC", t_rpc)


if __name__ == "__main__":
    rows = []

    def _rec(name, ok, detail=""):
        rows.append((name, bool(ok), detail))
        print("%-5s %s | %s" % ("PASS" if ok else "FAIL", name, detail))

    run_p29(_rec)
    print("%d checks, %d failed" % (len(rows), sum(1 for _n, ok, _d in rows if not ok)))
    sys.exit(0 if all(ok for _n, ok, _d in rows) else 1)
