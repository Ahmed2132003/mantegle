"""The queue worker (P45B): claim one job, run the engine in a child process, follow progress, honour cancel and timeout.

The child prints one JSON object per line: {"progress": 0..1, "message": "..."} while it works, then
{"result": "<path>"} on success or {"error": "..."} on failure. Nothing about the engine is imported here.
"""
import json
import os
import queue
import signal
import subprocess
import threading
import time
from pathlib import Path

from django.conf import settings
from django.utils import timezone

from . import engine
from .models import Job

POLL_SECONDS = 0.2

# The child gets the engine's environment and nothing of the server's secrets: no DJANGO_SECRET_KEY, no database path, no
# tokens. A render has no business reading them, and a compromised job could otherwise print them into its result.
CHILD_ENV_KEEP = (
    "PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE",
    "LANG", "LC_ALL", "PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV", "VIRTUAL_ENV_PROMPT",
)


def child_env():
    env = {k: v for k, v in os.environ.items() if k in CHILD_ENV_KEEP or k.startswith("MANTEGLE_")}
    env["PYTHONUNBUFFERED"] = "1"
    return env


def stop_child(proc, hard=False):
    """Stop the whole child process group, so a render's own ffmpeg children die with it."""
    try:
        if os.name == "posix":
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL if hard else signal.SIGTERM)
        else:
            proc.kill() if hard else proc.terminate()
    except (ProcessLookupError, PermissionError, OSError):
        pass


def claim_next():
    """The next queued job, now marked running. The conditional UPDATE is the claim: a second worker's update matches
    nothing, so two workers can never take the same job (sqlite has no SKIP LOCKED)."""
    candidate = Job.objects.filter(status=Job.Status.QUEUED).order_by("created_at").first()
    if candidate is None:
        return None
    claimed = Job.objects.filter(pk=candidate.pk, status=Job.Status.QUEUED).update(
        status=Job.Status.RUNNING, started_at=timezone.now(), progress=0.0
    )
    return Job.objects.get(pk=candidate.pk) if claimed else None


def job_dir(job):
    path = Path(settings.MEDIA_ROOT) / "jobs" / str(job.id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def _finish(job, status, **fields):
    job.status = status
    job.finished_at = timezone.now()
    for key, value in fields.items():
        setattr(job, key, value)
    job.save(update_fields=["status", "finished_at", "progress", "message", "error", "result_name"])
    return job


def run_job(job):
    """Run one claimed job to a final state. Never raises: a failure is the job's failure."""
    work = job_dir(job)
    cfg_path = work / "job.json"
    suffix = ".mp4" if job.kind == Job.Kind.RENDER else (".json" if job.kind == Job.Kind.TRANSCRIBE else ".txt")
    out_path = work / ("result" + suffix)
    cfg = dict(job.cfg or {})
    cfg_path.write_text(json.dumps(cfg), encoding="utf-8")

    try:
        proc = subprocess.Popen(
            engine.runner_command(cfg_path, out_path, job.kind),
            cwd=str(settings.REPO_ROOT),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            env=child_env(),
            start_new_session=(os.name == "posix"),  # its own group, so stop_child can take ffmpeg down too
        )
    except OSError as exc:
        return _finish(job, Job.Status.FAILED, error="could not start the engine: %s" % exc)

    lines = queue.Queue()

    def pump():
        for line in proc.stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    deadline = time.monotonic() + max(1, job.timeout_seconds)
    result_path = None
    failure = ""
    killed_for = None

    while True:
        if killed_for is None and Job.objects.filter(pk=job.pk, cancel_requested=True).exists():
            killed_for = Job.Status.CANCELED
            stop_child(proc)
        if killed_for is None and time.monotonic() > deadline:
            killed_for = Job.Status.FAILED
            failure = "timed out after %d seconds" % job.timeout_seconds
            stop_child(proc, hard=True)
        try:
            line = lines.get(timeout=POLL_SECONDS)
        except queue.Empty:
            if proc.poll() is not None:
                break
            continue
        if line is None:
            break
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if "progress" in event:
            job.progress = min(1.0, max(0.0, float(event["progress"])))
            job.message = str(event.get("message", ""))[:255]
            job.save(update_fields=["progress", "message"])
        elif "error" in event:
            failure = str(event["error"])
        elif "result" in event:
            result_path = event["result"]

    code = proc.wait()
    if killed_for == Job.Status.CANCELED:
        return _finish(job, Job.Status.CANCELED, message="canceled", progress=job.progress)
    if killed_for == Job.Status.FAILED:
        return _finish(job, Job.Status.FAILED, error=failure, message="")
    if code != 0:
        stderr = (proc.stderr.read() or "").strip().splitlines()
        return _finish(job, Job.Status.FAILED, error=failure or (stderr[-1] if stderr else "the engine exited with %d" % code))
    if result_path is None or not Path(result_path).exists():
        return _finish(job, Job.Status.FAILED, error=failure or "the engine finished without a result file")
    return _finish(job, Job.Status.DONE, progress=1.0, message="done", result_name=Path(result_path).name)


def run_once():
    """Claim and run a single job. Returns the job, or None when the queue was empty."""
    job = claim_next()
    if job is None:
        return None
    return run_job(job)
