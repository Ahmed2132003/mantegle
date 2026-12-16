"""Runs one engine job as a child process (P45B).

    python jobs/engine_runner.py --job <cfg.json> --out <result file>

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
    args = parser.parse_args(argv)

    cfg = json.loads(Path(args.job).read_text(encoding="utf-8"))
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


if __name__ == "__main__":
    sys.exit(main())
