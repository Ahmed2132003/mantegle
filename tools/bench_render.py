"""P54: render speed against real time, per export preset.

Renders the same short timeline once per preset and prints wall time, the realtime factor (seconds of video produced per second
of work) and the output size. The clip is generated with ffmpeg when --clip is not given, so the numbers are reproducible on any
machine with ffmpeg.

    python tools/bench_render.py                       # 4 s, the three 1080p/vertical presets
    python tools/bench_render.py --seconds 10 --preset youtube_4k
"""
import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

PRESETS = ["tiktok_reels_1080x1920", "youtube_1080p", "shorts"]


def make_clip(path, seconds):
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
         "-i", "testsrc2=size=1280x720:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
         "-t", str(seconds), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)],
        check=True,
    )


def job_for(clip, out, seconds):
    return {"schema_version": 1, "template": 1, "canvas": [1080, 1920],
            "video_box": {"x": 0, "y": 420, "w": 1080, "h": 1080, "mode": "fit"},
            "background": {"type": "color", "value": "#101820"},
            "video": str(clip), "layers": [],
            "output": str(out)}


def main(argv=None):
    parser = argparse.ArgumentParser(description="P54 render benchmark")
    parser.add_argument("--seconds", type=float, default=4.0)
    parser.add_argument("--preset", action="append", choices=PRESETS + ["youtube_4k", "custom"],
                        help="preset to measure (repeatable)")
    parser.add_argument("--clip", help="media to render (default: a generated test clip)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    from mt.engine import api

    work = Path(tempfile.mkdtemp(prefix="bench-"))
    clip = Path(args.clip) if args.clip else work / "bench.mp4"
    if not args.clip:
        make_clip(clip, args.seconds)
    presets = args.preset or PRESETS
    rows = []
    for preset in presets:
        out = work / ("%s.mp4" % preset)
        started = time.time()
        try:
            api.render_job(job_for(clip, out, args.seconds), preset=preset)
        except Exception as exc:                                  # noqa: BLE001 - a failure is a row, not a crash
            rows.append({"preset": preset, "seconds": args.seconds, "error": "%s: %s" % (type(exc).__name__, exc)})
            continue
        elapsed = time.time() - started
        rows.append({
            "preset": preset,
            "seconds": args.seconds,
            "wall": round(elapsed, 2),
            "realtime_factor": round(args.seconds / elapsed, 2) if elapsed else None,
            "mb": round(out.stat().st_size / (1024 * 1024), 2) if out.is_file() else None,
        })
    if args.json:
        print(json.dumps(rows, indent=1))
    else:
        print("clip: %s (%.1fs, %s)" % (clip, args.seconds, "given" if args.clip else "generated"))
        for row in rows:
            if "error" in row:
                print("FAIL  %-24s %s" % (row["preset"], row["error"]))
            else:
                print("      %-24s wall %5.2fs  realtime x%-5.2f  %5.2f MB" % (row["preset"], row["wall"], row["realtime_factor"], row["mb"]))
    return 0 if all("error" not in row for row in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
