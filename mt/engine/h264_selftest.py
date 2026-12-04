"""mt.engine.h264_selftest - P23A: LGPL H.264 fallback (fake probe; ffmpeg only for the last check)."""
import os
import sys

from mt import common, h264
from mt.engine import export

_FAKE = "fake-ffmpeg"


def _probe(advertised, working):
    def run(ff, args):
        if "-encoders" in args:
            return 0, "".join(f" V....D {n}  x\n" for n in advertised), ""
        return (0 if args[args.index("-c:v") + 1] in working else 1), "", ""
    return run


def run_p23a2(rec):
    def check(name, got, want):
        rec("P23A h264 " + name, "PASS" if got == want else "FAIL", "" if got == want else f"{got!r} != {want!r}")

    saved_env = os.environ.pop("MT_H264", None)
    saved_pick = export.pick_cpu_encoder
    order = h264.H264_CPU_ORDER
    x264, oh, mf = order

    def pick(advertised, working):
        return h264.pick_cpu_encoder(_FAKE, refresh=True, probe=_probe(advertised, working))

    try:
        check("libx264 first", pick(order, order), x264)
        check("then libopenh264", pick((oh, mf), order), oh)
        check("then h264_mf", pick((mf,), order), mf)
        check("none usable", pick((), ()), x264)
        check("failed test encode skipped", pick(order, (mf,)), mf)
        os.environ["MT_H264"] = oh
        check("MT_H264 override", pick(order, order), oh)
        os.environ["MT_H264"] = "nope"
        check("unknown MT_H264 ignored", pick(order, order), x264)
        os.environ.pop("MT_H264")

        args = h264.h264_cpu_args
        check("render args", args("veryfast", crf=18, encoder=x264),
              ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"])
        check("preview args", args("ultrafast", crf=23, encoder=x264),
              ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "23"])
        check("proxy args", args("veryfast", crf=23, gop=15, encoder=x264),
              ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", "15", "-keyint_min", "15",
               "-sc_threshold", "0"])
        for enc in (oh, mf):
            check(enc + " args", args("veryfast", crf=23, gop=15, encoder=enc), ["-c:v", enc, "-b:v", "5M", "-g", "15"])

        check("crf table", [h264.crf_to_bitrate(c) for c in (0, 16, 18, 23, 28, 51)],
              ["16M", "16M", "12M", "5M", "2M", "2M"])
        rates = [h264.crf_to_bitrate(c) for c in range(52)]
        kbps = [int(r[:-1]) * (1000 if r.endswith("M") else 1) for r in rates]
        check("crf monotonic", kbps, sorted(kbps, reverse=True))

        ex = {"hw": False, "bitrate": "12M", "crf": 18, "best_quality": False}
        check("export libx264", export.video_args(dict(ex, encoder=x264)),
              ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-maxrate", "12M", "-bufsize", "24M"])
        for enc in (oh, mf):
            check("export " + enc, export.video_args(dict(ex, encoder=enc)), ["-c:v", enc, "-b:v", "12M"])

        export.pick_cpu_encoder = lambda *a, **k: mf
        res = export.resolve_export({})
        check("resolve_export", (res["encoder"], res["hw"]), (mf, False))
        check("cpu_fallback", export.cpu_fallback(res, "x")["encoder"], mf)
        export.pick_cpu_encoder = saved_pick

        if common.FFMPEG:
            check("real pick", h264.pick_cpu_encoder(refresh=True) in order, True)
        else:
            rec("P23A h264 real pick", "PASS", "skipped")
    finally:
        export.pick_cpu_encoder = saved_pick
        h264._CACHE.pop(_FAKE, None)
        os.environ.pop("MT_H264", None)
        if saved_env is not None:
            os.environ["MT_H264"] = saved_env


if __name__ == "__main__":
    rows = []
    run_p23a2(lambda name, status, detail="": rows.append((name, status, detail)))
    for row in rows:
        print(" | ".join(row))
    sys.exit(1 if any(r[1] == "FAIL" for r in rows) else 0)
