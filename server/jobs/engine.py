"""Talking to the engine from the server: always through a child process.

The engine prints an interactive dependency prompt when it is imported without its packages installed, so importing it
inside the web process could block a request forever. Every engine call therefore runs as a child process with a timeout,
which is also exactly what the worker needs for progress, timeout and cancel.
"""
import json
import subprocess
import sys

from django.conf import settings

# Runs in the child: read a job dict on stdin, print the issues as JSON on stdout.
VALIDATE_CODE = (
    "import json, sys\n"
    "from mt.engine.schema import validate_job\n"
    "issues = [{'path': i.path, 'code': i.code, 'message': i.message,"
    " 'severity': getattr(i, 'severity', 'error')} for i in validate_job(json.load(sys.stdin))]\n"
    "sys.stdout.write(json.dumps(issues))\n"
)


class EngineUnavailable(RuntimeError):
    """The engine could not be run at all (not installed, missing media tools, crashed on import)."""


def engine_python():
    return getattr(settings, "ENGINE_PYTHON", None) or sys.executable


def validate_cfg(cfg, timeout=60):
    """The engine's issues for a job dict, as plain dicts. Raises EngineUnavailable when it cannot ask the engine."""
    try:
        result = subprocess.run(
            [engine_python(), "-c", VALIDATE_CODE],
            input=json.dumps(cfg),
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(settings.REPO_ROOT),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise EngineUnavailable("could not start the engine: %s" % exc) from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        raise EngineUnavailable(detail[-1] if detail else "the engine exited with %d" % result.returncode)
    try:
        return json.loads((result.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError) as exc:
        raise EngineUnavailable("the engine returned no issue list") from exc


def runner_command(cfg_path, out_path, kind=None):
    """The argv that runs one job. Tests point JOB_RUNNER at their own script, so the real engine is not needed to test.

    P49A: kind says what the runner should do - a full render (default), a transcription, one still frame, or a proxy."""
    command = [*settings.JOB_RUNNER, "--job", str(cfg_path), "--out", str(out_path)]
    if kind:
        command += ["--kind", str(kind)]
    return command
