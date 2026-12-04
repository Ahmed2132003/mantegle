"""mt.engine.karaoke_selftest - body of the P25 selftest (registered in mt/selftest.py): words.json grouping, karaoke steps (literal
golden), RTL token order, SRT fallback, OFF identity, schema/manifest fields and T4 frames. The frame check needs the selftest helpers
and records a SKIP without them. `python -m mt.engine.karaoke_selftest` runs it alone."""
import json
import shutil
import sys
import tempfile
from pathlib import Path

from mt.captions import karaoke_steps, load_words_doc, parse_srt, stream_groups, visual_order, words_groups
from mt.fonts import is_rtl_text

ROOT = Path(__file__).resolve().parents[2]
SRT = ("1\n00:00:00,000 --> 00:00:01,500\nhello *brave* new world.\n\n"
       "2\n00:00:02,000 --> 00:00:03,200\nمرحبا بكم في البرنامج\n")
TINY = [("one", 0.0, 0.4), ("two", 0.5, 0.9), ("three.", 1.0, 1.5), ("four", 2.5, 3.0)]
GOLD_HIGHLIGHT = [
    (0.0, 0.5, [["one", True], ["two", False], ["three.", False]]),
    (0.5, 1.0, [["one", False], ["two", True], ["three.", False]]),
    (1.0, 1.5, [["one", False], ["two", False], ["three.", True]]),
    (2.5, 3.0, [["four", True]]),
]
GOLD_FOLLOW = [
    (0.0, 0.5, [["one", True], ["two", False], ["three.", False]]),
    (0.5, 1.0, [["one", True], ["two", True], ["three.", False]]),
    (1.0, 1.5, [["one", True], ["two", True], ["three.", True]]),
    (2.5, 3.0, [["four", True]]),
]
AR = [("مرحبا", 0.0, 0.5), ("بكم", 0.5, 1.0), ("جميعا", 1.0, 1.5)]
FRAME = [("hello", 0.0, 0.55), ("brave", 0.55, 1.1), ("new", 1.1, 1.65), ("world", 1.65, 2.2)]


def _doc(words, version=1):
    return {"version": version, "language": "en", "duration": 4.0, "model": "base",
            "words": [{"start": s, "end": e, "text": t, "prob": None} for t, s, e in words], "segments": []}


def _write(path, doc):
    path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return str(path)


def _texts(groups):
    return [[w[0] for w in g] for g in groups]


def _grouping(d):
    bad = []
    five = [(t, i * 0.2, i * 0.2 + 0.2) for i, t in enumerate("abcde")]
    if _texts(words_groups(five, {"karaoke_words": 2})) != [["a", "b"], ["c", "d"], ["e"]]:
        bad.append("n per group")
    for c in ({}, {"karaoke_words": "x"}, {"karaoke_words": 0}):
        if [len(g) for g in words_groups(five, c)] != [4, 1]:
            bad.append("default n for %r" % c)
    punct = [("hi,", 0.0, 0.2), ("there.", 0.2, 0.4), ("x", 0.4, 0.6), ("y", 0.6, 0.8)]
    if _texts(words_groups(punct, {})) != [["hi,", "there."], ["x", "y"]]:
        bad.append("punctuation")
    pause = [("a", 0.0, 0.2), ("b", 1.0, 1.2)]
    if len(words_groups(pause, {})) != 2 or len(words_groups(pause, {"karaoke_gap": 1.0})) != 1:
        bad.append("pause")
    if [w[3] for w in words_groups(five, {"keywords": "b"})[0]] != [False, True, False, False]:
        bad.append("keywords")
    if words_groups(None, {}) or words_groups([("broken",)], {}):
        bad.append("junk input")
    return bad


def _steps(d):
    bad = []
    wj = _write(d / "tiny.json", _doc(TINY))
    cues = parse_srt(str(d / "s.srt"))
    for mode, gold in (("highlight", GOLD_HIGHLIGHT), ("follow", GOLD_FOLLOW), ("pop", GOLD_HIGHLIGHT)):
        got = stream_groups(cues, {"karaoke": mode, "words_json": wj})
        if got != gold:
            bad.append("golden %s: %s" % (mode, ascii(got)))
    over = karaoke_steps(words_groups([("a", 0.0, 1.0), ("b", 0.5, 1.5)], {"karaoke_words": 1}), "highlight")
    if [(s, e) for s, e, _ in over] != [(0.0, 0.5), (0.5, 1.5)]:
        bad.append("overlap: %r" % [(s, e) for s, e, _ in over])
    return bad


def _rtl(d):
    wj = _write(d / "ar.json", _doc(AR))
    got = stream_groups(parse_srt(str(d / "s.srt")), {"karaoke": "highlight", "words_json": wj})
    logical = [t for t, _s, _e in AR]
    if len(got) != 3 or any([t for t, _ in toks] != logical for _s, _e, toks in got):
        return ["logical order: " + ascii(got)]
    toks = got[0][2]
    vis = visual_order(toks, is_rtl_text(" ".join(logical)))
    if [t[0] for t in vis] != logical[::-1] or [bool(t[1]) for t in vis] != [False, False, True]:
        return ["visual order: " + ascii(vis)]
    return []


def _fallback(d):
    bad = []
    cues = parse_srt(str(d / "s.srt"))
    junk = d / "junk.json"
    junk.write_text("{not json", encoding="utf-8")
    paths = [None, "", str(d / "missing.json"), str(junk), _write(d / "v2.json", _doc(TINY, 2)), _write(d / "empty.json", _doc([])), str(d)]
    for base in ({"mode": "words", "words_per_group": 2}, {"mode": "phrase", "max_words": 8, "keywords": "world"}):
        want = stream_groups(cues, dict(base))
        for p in paths:
            if load_words_doc(p) is not None:
                bad.append("loaded " + ascii(p))
            if stream_groups(cues, dict(base, karaoke="highlight", words_json=p)) != want:
                bad.append("fallback differs for " + ascii(p))
    return bad


def _off(d):
    bad = []
    cues = parse_srt(str(d / "s.srt"))
    wj = _write(d / "off.json", _doc(TINY))
    for base in ({"mode": "words", "words_per_group": 1}, {"mode": "words", "words_per_group": 3}, {"mode": "phrase", "max_words": 8}):
        want = stream_groups(cues, dict(base))
        for extra in ({}, {"karaoke": None}, {"karaoke": ""}, {"karaoke": "bogus"}):
            c = dict(base, words_json=wj, **extra)
            keep = dict(c)
            if stream_groups(cues, c) != want or c != keep:
                bad.append("%s %s" % (base["mode"], ascii(extra)))
    return bad


def _fields(d):
    bad = []
    schema = json.loads((ROOT / "schema" / "job.schema.json").read_text(encoding="utf-8"))
    props = schema["properties"]["captions"]["items"].get("properties", {})
    for k in ("karaoke", "words_json", "karaoke_words", "karaoke_gap"):
        if k not in props:
            bad.append("schema " + k)
    text = (ROOT / "manifests" / "t4.json").read_text(encoding="utf-8")
    json.loads(text)
    for k in ("captions[].karaoke", "captions[].words_json"):
        if '"%s"' % k not in text:
            bad.append("manifest " + k)
    return bad


def _frames(d, env):
    bad = []
    wj = _write(d / "frame.json", _doc(FRAME))
    quiet, tmp = env["quiet"], env["tmp"]
    td = env["dir"](tmp)
    for cv, (W, H) in env["canvases"].items():
        base = env["still"](quiet, env["job"](td, cv), tmp, "p25b_%s" % cv, 1.0)
        for style in ("pill", "glow", "twoline"):
            cap = env["cap"](env["A"], style, karaoke="highlight", words_json=wj, karaoke_words=4, keywords="", words1=1)
            job = env["job"](td, cv, caps=[cap])
            a = env["still"](quiet, job, tmp, "p25a_%s_%s" % (style, cv), 1.0)
            b = env["still"](quiet, job, tmp, "p25c_%s_%s" % (style, cv), 1.55)
            diff = env["bbox"](a, b)
            if not diff or diff[1] <= 0.5 * H:
                bad.append("%s/%s: highlight diff=%s" % (style, cv, diff))
            for img in (a, b):
                ink = env["bbox"](img, base)
                if not env["inside"](ink, W, H):
                    bad.append("%s/%s: ink=%s" % (style, cv, ink))
    return bad


def run_p25(rec, env=None):
    d = Path(tempfile.mkdtemp(prefix="mt_p25_"))
    try:
        (d / "s.srt").write_text(SRT, encoding="utf-8")
        checks = [("P25-01 grouping: words per group, punctuation, pause, keywords", _grouping),
                  ("P25-02 steps: literal golden for highlight / follow / pop, no overlap", _steps),
                  ("P25-03 RTL: logical token order, right-to-left drawing order", _rtl),
                  ("P25-04 fallback: missing or invalid words.json gives the SRT groups", _fallback),
                  ("P25-05 off: without a karaoke mode the groups are unchanged", _off),
                  ("P25-06 schema and manifest fields", _fields)]
        name = "P25-07 T4 frames: pill / glow / twoline highlight moves, inside the margin"
        if env is None:
            rec(name, "SKIP", "needs the selftest frame helpers (python montage.py --selftest)")
        else:
            checks.append((name, lambda p: _frames(p, env)))
        for title, fn in checks:
            try:
                bad = fn(d)
            except Exception as e:
                bad = [ascii(e)]
            rec(title, "PASS" if not bad else "FAIL", " | ".join(bad))
    finally:
        shutil.rmtree(str(d), ignore_errors=True)


def _main():
    fails = []

    def rec(name, status, detail=""):
        print("%-4s %s%s" % (status, name, " - " + detail if detail else ""))
        if status == "FAIL":
            fails.append(name)

    run_p25(rec)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(_main())
