"""Health and readiness (P46).

`/api/health/` answers 200 whenever the process is alive: it must not touch the database or the engine, or a restart loop
would follow a database blip. `/api/ready/` answers 200 only when this process can do its job - the database answers and the
engine can be run - and 503 with the reason otherwise, which is what a load balancer or a compose healthcheck watches.
"""
import time

from django.db import connection
from django.http import JsonResponse
from drf_spectacular.utils import extend_schema
from rest_framework.permissions import AllowAny
from rest_framework.views import APIView

from jobs import engine

ENGINE_PROBE_TTL_SECONDS = 60
_probe = {"at": 0.0, "ok": None, "reason": ""}


def engine_status(force=False):
    """Is the engine runnable from this process? Cached briefly: the probe starts a child process."""
    now = time.monotonic()
    if not force and _probe["ok"] is not None and now - _probe["at"] < ENGINE_PROBE_TTL_SECONDS:
        return _probe["ok"], _probe["reason"]
    try:
        engine.validate_cfg({"canvas": [2, 2], "output": "probe.mp4"})
    except engine.EngineUnavailable as exc:
        _probe.update(at=now, ok=False, reason=str(exc))
    else:
        _probe.update(at=now, ok=True, reason="")
    return _probe["ok"], _probe["reason"]


def database_status():
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except Exception as exc:  # any database error means "not ready", and the reason belongs in the answer
        return False, "%s: %s" % (type(exc).__name__, exc)
    return True, ""


class HealthView(APIView):
    """Liveness only: the process answers."""

    permission_classes = [AllowAny]
    authentication_classes = []

    @extend_schema(responses={200: None}, tags=["health"])
    def get(self, request):
        return JsonResponse({"status": "ok"})


class ReadyView(APIView):
    """Readiness: database and engine both usable."""

    permission_classes = [AllowAny]
    authentication_classes = []

    @extend_schema(responses={200: None, 503: None}, tags=["health"])
    def get(self, request):
        db_ok, db_reason = database_status()
        engine_ok, engine_reason = engine_status()
        payload = {
            "status": "ready" if db_ok and engine_ok else "not ready",
            "database": {"ok": db_ok, "reason": db_reason},
            "engine": {"ok": engine_ok, "reason": engine_reason},
        }
        return JsonResponse(payload, status=200 if db_ok and engine_ok else 503)
