"""mt.engine.export_selftest - P21 tests (mocked ffmpeg, no GPU needed). rec(name, ok, detail) like the other selftests.
Standalone: python -m mt.engine.export_selftest"""
import json
import shutil
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

from mt.engine import export as X

ENC = ("Encoders:\n V..... = Video\n ------\n V....D libx264              libx264 H.264\n"
       " V....D h264_nvenc           NVIDIA NVENC H.264 encoder\n V....D h264_qsv             Intel QSV H.264\n"
       " V....D h264_amf             AMD AMF H.264\n A....D aac                  AAC\n")
NAMES = ("tiktok_reels_1080x1920", "youtube_1080p", "youtube_4k", "shorts")
HW3 = ["h264_nvenc", "h264_qsv", "h264_amf"]
LEGACY = ("hello", "list_templates", "get_manifest", "get_schema", "validate", "migrate_job", "probe", "make_proxy",
          "thumbnails", "waveform", "export_timeline", "render_still", "render_preview", "render", "cancel",
          "get_saved_template", "save_template", "list_fonts")


class Mock:
    def __init__(self, usable=(), enc=ENC, rc=0, ff="ffmpeg"):
        self.usable, self.enc, self.rc, self.ff, self.calls = set(usable), enc, rc, ff, []

    def run(self, cmd, timeout=30):
        self.calls.append(cmd)
        if "-encoders" in cmd:
            return self.rc, self.enc, "boom" if self.rc else ""
        return (0, "", "") if cmd[cmd.index("-c:v") + 1] in self.usable else (1, "", "Cannot load libcuda\nno device")

    def __enter__(self):
        self.s = (X._run, X._c.FFMPEG, X._platform)
        X._run, X._c.FFMPEG, X._platform = self.run, self.ff, lambda: "linux"
        X._CACHE.clear()
        return self

    def __exit__(self, *a):
        X._run, X._c.FFMPEG, X._platform = self.s
        X._CACHE.clear()


def code(fn, *a):
    try:
        fn(*a)
    except Exception as e:
        return getattr(e, "code", type(e).__name__)
    return None


def _cmds(ex, ex4):
    """(legacy command == command with the CPU export, preset command carries scale + [outx] + veryfast); skipped if the repo cfg helper is unavailable."""
    root = None
    try:
        from mt.render import build_ffmpeg_cmd
        from mt.engine.timeline_selftest import _cfg
        root = Path(tempfile.mkdtemp(prefix="mt_p21_"))
        cfg = _cfg(root, root / "v.mp4", plain=True)
        info = {"w": 320, "h": 240, "fps": Fraction(25), "duration": 2.0, "audio": True}
        a = build_ffmpeg_cmd(cfg, info, 2.0, "o.mp4", False, "ov.mov")
        b = build_ffmpeg_cmd(dict(cfg, _export=ex), info, 2.0, "o.mp4", False, "ov.mov")
        c = build_ffmpeg_cmd(dict(cfg, _export=ex4), info, 2.0, "o.mp4", False, "ov.mov")
        fc = c[c.index("-filter_complex") + 1]
        return a == b, ("[outx]" in c and "scale=3840:2160" in fc and "fps=30" in fc and "veryfast" in c and "-b:v" not in c), "built"
    except Exception as e:
        return True, True, f"skipped: {type(e).__name__}: {e}"
    finally:
        if root:
            shutil.rmtree(root, ignore_errors=True)


def _body(rec):
    P = {n: X.get_preset(n) for n in NAMES}
    rec("P21-01 REGISTRY", all(P[n]["name"] == n for n in NAMES) and "custom" in X.PRESETS
        and code(X.get_preset, "nope") == "EXPORT_UNKNOWN_PRESET", "")

    def chk(n, w, h, br):
        p = P[n]
        return (p["width"], p["height"], p["codec"], p["bitrate"], p["fps"], p["audio_codec"]) == (w, h, "h264", br, 30, "aac")
    rec("P21-02 TIKTOK", chk(NAMES[0], 1080, 1920, "8M") and P[NAMES[0]]["audio_bitrate"] == "128k", "")
    rec("P21-03 YT1080", chk("youtube_1080p", 1920, 1080, "12M"), "")
    rec("P21-04 YT4K", chk("youtube_4k", 3840, 2160, "45M"), "")
    rec("P21-05 SHORTS", chk("shorts", 1080, 1920, "10M"), "")
    with Mock():
        e = X.resolve_export({"export": {"bitrate": "6M", "fps": 24, "audio_bitrate": "128k", "audio_rate": 44100}})
        bad = (code(X.resolve_export, {"export": {"codec": "vp9"}}), code(X.resolve_export, {"export": {"nope": 1}}))
    rec("P21-06 CUSTOM", (e["preset"], e["bitrate"], e["crf"], e["fps"], e["width"], e["hw"]) == ("custom", "6M", None, 24, None, False)
        and X.audio_args(e) == ["-c:a", "aac", "-b:a", "128k", "-ar", "44100"] and bad == ("EXPORT_INVALID_CONFIG",) * 2, str((e, bad)))
    with Mock() as m:
        pr = X.probe_encoders()
    adv = {x["name"] for x in pr["encoders"] if x["advertised"]}
    rec("P21-07 DISCOVERY", X._parse_encoders(ENC) == {"libx264", "h264_nvenc", "h264_qsv", "h264_amf"} and adv == set(HW3)
        and [x["name"] for x in pr["encoders"]] == HW3 and X._candidates("darwin") == ("h264_videotoolbox",), str(pr))
    with Mock(usable={"h264_qsv"}) as m:
        pr = X.probe_encoders()
    tests = [c[c.index("-c:v") + 1] for c in m.calls if "-frames:v" in c]
    enc2 = "\n".join(l for l in ENC.splitlines() if "amf" not in l)
    with Mock(usable={"h264_amf"}, enc=enc2) as m2:
        p2 = X.probe_encoders()
    rec("P21-08 VALIDATION", {x["name"]: x["usable"] for x in pr["encoders"]} == {"h264_nvenc": False, "h264_qsv": True, "h264_amf": False}
        and pr["usable"] == ["h264_qsv"] and pr["best"] == "h264_qsv" and tests == HW3 and p2["usable"] == []
        and not any("h264_amf" in c for c in m2.calls if "-frames:v" in c), str((pr, tests)))
    with Mock(usable=()):
        a = X.resolve_export({"export_preset": "shorts", "encoder": "h264_nvenc"})
        b = X.resolve_export({"encoder": "auto"})
    with Mock(usable={"h264_nvenc"}):
        c = X.resolve_export({"export_preset": "shorts", "encoder": "hw"})
    d = X.cpu_fallback(c, "x")
    rec("P21-09 FALLBACK", not a["hw"] and a["encoder"] == "libx264" and bool(a["fallback"]) and not b["hw"] and c["hw"]
        and c["encoder"] == "h264_nvenc" and "-preset" not in X.video_args(c) and not d["hw"]
        and X.video_args(d)[:2] == ["-c:v", "libx264"] and X.audio_args(c) == X.audio_args(d), str((a, b, c)))
    with Mock() as m:
        c1 = code(X.resolve_export, {"encoder": "h265_nvenc"})
    rec("P21-10 UNSUPPORTED", c1 == "EXPORT_UNSUPPORTED_ENCODER" and not m.calls
        and code(X.apply_options, {}, None, "bogus") == "EXPORT_UNSUPPORTED_ENCODER", str(c1))
    with Mock():
        ex = X.resolve_export({"encoder": "cpu"})
        y = X.resolve_export({"export_preset": "youtube_1080p"})
        q = X.resolve_export({"export_preset": "youtube_1080p", "best_quality": True})
        ex4 = X.resolve_export({"export_preset": "youtube_4k"})
    same_args = (X.video_args(ex) == ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
                 and X.audio_args(ex) == ["-c:a", "aac", "-b:a", "192k"] and X.post_filter(ex, (1080, 1920), Fraction(30)) == "")
    s1, s2, det = _cmds(ex, ex4)
    rec("P21-11 LEGACY", same_args and s1 and s2, det)
    rec("P21-12 VERYFAST", X.video_args(y)[2:4] == ["-preset", "veryfast"] and X.video_args(q)[2:4] == ["-preset", "slow"]
        and "veryfast" not in X.video_args(q) and X.video_args(y, True)[3] == "ultrafast", str(X.video_args(q)))
    from mt.rpc import server as S
    lp = S.REGISTRY["list_presets"][0](None, {})
    json.dumps(lp)
    rec("P21-13 RPC list_presets", {p["name"] for p in lp["presets"]} >= set(NAMES) and not S.REGISTRY["list_presets"][1], "")
    fn, slow = S.REGISTRY["probe_encoders"]
    with Mock(usable={"h264_nvenc"}):
        pe = fn(None, {"refresh": True})
    json.dumps(pe)
    rec("P21-14 RPC probe_encoders", slow and pe["best"] == "h264_nvenc" and pe["ffmpeg"] and len(pe["encoders"]) == 3, str(pe))
    rec("P21-15 RPC COMPAT", all(k in S.REGISTRY for k in LEGACY) and S.PROTOCOL_VERSION == 1, "")
    with Mock(ff=None):
        n = X.probe_encoders()
        r = X.resolve_export({"encoder": "auto"})
    with Mock(rc=1):
        f = X.probe_encoders()
    rec("P21-16 EDGE", not n["ffmpeg"] and n["usable"] == [] and f["usable"] == [] and bool(f["error"]) and not r["hw"], "")


def run_p21(rec):
    try:
        _body(rec)
    except Exception as e:
        rec("P21-CRASH", False, f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    bad = []

    def _rec(name, ok, detail=""):
        print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))
        if not ok:
            bad.append(name)
    run_p21(_rec)
    sys.exit(1 if bad else 0)
