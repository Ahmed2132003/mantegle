"""Runs one engine job as a child process (P45B, extended in P49A).

    python jobs/engine_runner.py --job <cfg.json> --out <result file> [--kind render|transcribe|still|proxy]

It prints one JSON object per line and nothing else, so the worker can follow progress without parsing engine logs:
    {"progress": 0.42, "message": "rendering"}   while it works
    {"result": "<path>"}                          on success (exit 0)
    {"error": "<why>"}                            on failure (exit 1)
"""
import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
REPO_ROOT = HERE.parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def emit(payload):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True, help="path to the job dict (JSON)")
    parser.add_argument("--out", required=True, help="where the result file must land")
    parser.add_argument("--kind", default="render", choices=("render", "transcribe", "still", "proxy"),
                        help="what to run: a full render, a transcription, one still frame, or a proxy video")
    args = parser.parse_args(argv)

    cfg = json.loads(Path(args.job).read_text(encoding="utf-8"))
    if args.kind == "still":
        return _still(cfg, args.out)
    if args.kind == "proxy":
        return _proxy(cfg, args.out)
    if args.kind == "transcribe":
        return _transcribe(cfg, args.out)
    cfg["output"] = args.out

    try:
        from mt.engine.api import render_job
    except BaseException as exc:  # a missing engine is a job failure, not a crash of the worker
        emit({"error": "the engine could not be imported: %s: %s" % (type(exc).__name__, exc)})
        return 1

    def on_event(event):
        kind = event.get("type")
        if kind == "progress":
            emit({"progress": round(float(event.get("pct", 0)) / 100.0, 4), "message": "rendering"})
        elif kind == "error":
            emit({"error": str(event.get("message", "the engine reported an error"))})

    try:
        output = render_job(cfg, on_event=on_event)
    except BaseException as exc:
        emit({"error": "%s: %s" % (type(exc).__name__, exc)})
        return 1
    emit({"result": str(output or args.out)})
    return 0


def _still(cfg, out):
    """One PNG of the composite at cfg['t']: the preview the app scrubs with."""
    try:
        # The engine's own API, not mt.render.render_still: it takes a job dict and normalises it (template block, defaults,
        # migrations), which a raw cfg from a form does not have yet.
        from mt.engine.api import render_still
    except BaseException as exc:
        emit({"error": "the engine could not be imported: %s: %s" % (type(exc).__name__, exc)})
        return 1
    try:
        render_still(cfg.get("cfg") or {}, float(cfg.get("t", 0.5)), out)
    except BaseException as exc:
        emit({"error": "%s: %s" % (type(exc).__name__, exc)})
        return 1
    emit({"result": out})
    return 0


def _proxy(cfg, out):
    """A low-resolution copy of one media file, so a phone can play it without downloading the original."""
    import shutil
    try:
        from mt.engine.media import make_proxy
    except BaseException as exc:
        emit({"error": "the engine could not be imported: %s: %s" % (type(exc).__name__, exc)})
        return 1

    def on_event(event):
        if isinstance(event, dict) and event.get("type") == "progress":
            emit({"progress": round(float(event.get("pct", 0)) / 100.0, 4), "message": "proxy"})

    try:
        made = make_proxy(cfg["asset"], int(cfg.get("height", 540)),
                          cache_dir=cfg.get("cache_dir") or str(Path(out).parent), on_event=on_event)
        shutil.copyfile(made["path"], out)
    except BaseException as exc:
        emit({"error": "%s: %s" % (type(exc).__name__, exc)})
        return 1
    emit({"result": out})
    return 0


def _transcribe(cfg, out):
    """Automatic captions: transcribe the asset's audio and write cues next to the result file."""
    try:
        from mt.ai.transcribe import transcribe
    except BaseException as exc:
        emit({"error": "the engine could not be imported: %s: %s" % (type(exc).__name__, exc)})
        return 1

    def on_event(event):
        if isinstance(event, dict) and event.get("type") == "progress":
            emit({"progress": round(float(event.get("pct", 0)) / 100.0, 4), "message": "transcribing"})

    out_dir = Path(out).parent
    try:
        made = transcribe(cfg["asset"], language=cfg.get("language", "auto"), model=cfg.get("model", "base"),
                          cache_dir=cfg.get("cache_dir") or str(out_dir), out_dir=str(out_dir), on_event=on_event)
        cues = _cues_from_srt(Path(made["srt_path"]))
        Path(out).write_text(json.dumps({"language": made.get("language"), "model": made.get("model"),
                                         "duration": made.get("duration"), "cues": cues}, ensure_ascii=False),
                             encoding="utf-8")
    except BaseException as exc:
        emit({"error": "%s: %s" % (type(exc).__name__, exc)})
        return 1
    emit({"result": out})
    return 0


def _cues_from_srt(path):
    """[{'start','end','text'}] out of an SRT file, which is the shape the editor and the manifest both speak."""
    import re
    cues = []
    text = Path(path).read_text(encoding="utf-8", errors="replace")
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = [line for line in block.splitlines() if line.strip()]
        if len(lines) < 2:
            continue
        stamp = lines[0] if "-->" in lines[0] else (lines[1] if len(lines) > 1 else "")
        if "-->" not in stamp:
            continue
        start, _, end = stamp.partition("-->")
        cues.append({"start": _seconds(start), "end": _seconds(end), "text": " ".join(lines[lines.index(stamp) + 1:])})
    return cues


def _seconds(text):
    """'00:00:01,500' -> 1.5"""
    text = text.strip().replace(",", ".")
    total = 0.0
    for part in text.split(":"):
        total = total * 60 + float(part or 0)
    return round(total, 3)


if __name__ == "__main__":
    sys.exit(main())
