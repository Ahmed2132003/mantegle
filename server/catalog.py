"""Template catalogue and the project's asset list (P48A).

Both are reads the mobile app needs before it can upload anything: what templates exist and what fields they ask for, and
which assets a project already holds (so an interrupted upload can be found again instead of started over).

The catalogue lives in the engine, so it is asked for in a child process for the same reason as job validation: importing the
engine inside the web process can block on its interactive dependency prompt.
"""
import json
import subprocess
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.http import JsonResponse
from django.urls import path
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

import manifest_cfg
from jobs import engine
LIST_CODE = (
    "import json, sys\n"
    "from mt.engine.api import list_templates\n"
    "sys.stdout.write(json.dumps(list_templates()))\n"
)

MANIFEST_CODE = (
    "import json, sys\n"
    "from mt.engine.api import get_manifest\n"
    "sys.stdout.write(json.dumps(get_manifest(int(sys.argv[1]))))\n"
)


def _engine_json(code, *args, timeout=30):
    """Run a snippet in the engine's interpreter and parse its stdout as JSON."""
    try:
        result = subprocess.run(
            [engine.engine_python(), "-c", code, *[str(a) for a in args]],
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(settings.REPO_ROOT),
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise engine.EngineUnavailable("could not start the engine: %s" % exc) from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        raise engine.EngineUnavailable(detail[-1] if detail else "the engine exited with %d" % result.returncode)
    try:
        return json.loads((result.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError) as exc:
        raise engine.EngineUnavailable("the engine returned no JSON") from exc


class TemplateSerializer(serializers.Serializer):
    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)
    desc = serializers.CharField(read_only=True)
    coming_soon = serializers.BooleanField(read_only=True)


class AssetSerializer(serializers.Serializer):
    id = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
    size = serializers.IntegerField(read_only=True)
    sha256 = serializers.CharField(read_only=True)
    received = serializers.IntegerField(read_only=True)
    status = serializers.CharField(read_only=True)
    created_at = serializers.DateTimeField(read_only=True)
    upload_url = serializers.CharField(read_only=True)
    complete_url = serializers.CharField(read_only=True)
    download_url = serializers.CharField(read_only=True)


class CheckSerializer(serializers.Serializer):
    cfg = serializers.JSONField()


@lru_cache(maxsize=32)
def manifest_for(template_id):
    """A template's manifest, asked for once per process: the file only changes when the server is redeployed.
    Raises LookupError when the template has no manifest, engine.EngineUnavailable when the engine cannot answer."""
    try:
        return _engine_json(MANIFEST_CODE, template_id)
    except engine.EngineUnavailable as exc:
        reason = str(exc)
        if "MANIFEST_UNKNOWN_TEMPLATE" in reason or "unknown template" in reason.lower():
            raise LookupError(reason) from exc
        raise


def check_cfg(template_id, cfg):
    """The manifest's own issues for cfg, or [] when the manifest cannot be read (the engine's schema check still runs)."""
    try:
        manifest = manifest_for(template_id)
    except (LookupError, engine.EngineUnavailable):
        return []
    return manifest_cfg.issues(manifest, cfg)


class TemplateListView(APIView):
    @extend_schema(responses=TemplateSerializer(many=True), tags=["templates"])
    def get(self, request):
        try:
            templates = _engine_json(LIST_CODE)
        except engine.EngineUnavailable as exc:
            return Response(
                {"detail": "the engine is not available on this server", "reason": str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(templates)


class TemplateManifestView(APIView):
    @extend_schema(responses={(200, "application/json"): OpenApiTypes.OBJECT}, tags=["templates"])
    def get(self, request, template_id):
        try:
            manifest = _engine_json(MANIFEST_CODE, template_id)
        except engine.EngineUnavailable as exc:
            reason = str(exc)
            missing = "MANIFEST_UNKNOWN_TEMPLATE" in reason or "unknown template" in reason.lower()
            return Response(
                {"detail": "no manifest for that template" if missing else "the engine could not answer",
                 "reason": reason},
                status=status.HTTP_404_NOT_FOUND if missing else status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return JsonResponse(manifest)


class TemplateCheckView(APIView):
    """Check a draft cfg before anything is uploaded or queued: the manifest's field checks plus the engine's schema."""

    @extend_schema(request=CheckSerializer, responses={(200, "application/json"): OpenApiTypes.OBJECT},
                   tags=["templates"])
    def post(self, request, template_id):
        submitted = CheckSerializer(data=request.data)
        submitted.is_valid(raise_exception=True)
        cfg = submitted.validated_data["cfg"]
        if not isinstance(cfg, dict):
            return Response({"cfg": ["the job must be a JSON object"]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            manifest = manifest_for(template_id)
        except LookupError:
            return Response({"detail": "no manifest for that template"}, status=status.HTTP_404_NOT_FOUND)
        except engine.EngineUnavailable as exc:
            return Response({"detail": "the engine is not available on this server", "reason": str(exc)},
                            status=status.HTTP_503_SERVICE_UNAVAILABLE)
        issues = manifest_cfg.issues(manifest, cfg)
        engine_checked, engine_note = True, ""
        try:
            issues = issues + engine.validate_cfg(cfg)
        except engine.EngineUnavailable as exc:
            engine_checked, engine_note = False, str(exc)
        errors = [issue for issue in issues if issue.get("severity", "error") == "error"]
        return Response({"ok": not errors, "issues": issues, "engine_checked": engine_checked,
                         "engine_note": engine_note})


urlpatterns = [
    path("templates/", TemplateListView.as_view(), name="template-list"),
    path("templates/<int:template_id>/", TemplateManifestView.as_view(), name="template-manifest"),
    path("templates/<int:template_id>/check/", TemplateCheckView.as_view(), name="template-check"),
]
