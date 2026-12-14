"""Preview and captions (P49A): a still frame per scrub position, a proxy video, and automatic captions.

Everything here is the server's half of what the app's preview screen needs:

    POST /api/projects/<id>/preview/still/        {"cfg", "t"}  -> image/png of the composite at t, cached
    POST /api/projects/<id>/preview/proxy/        {"asset"}     -> {"url", "height", "size"} of a 540p copy
    GET  /api/projects/<id>/preview/proxy/<name>               -> the proxy, with Range so a player can seek
    GET  /api/projects/<id>/captions/                          -> {"cues": [...], "language", "updated_at"}
    PUT  /api/projects/<id>/captions/             {"cues"}     -> the edited cues, stored on the project
    POST /api/projects/<id>/captions/transcribe/  {"asset"}    -> 202 with a queued transcribe job

A still or a proxy runs the engine in a child process (the engine cannot be imported into the web process) and is cached on
disk by a hash of exactly what was asked for, so scrubbing back and forth costs one render per distinct frame.
"""
import hashlib
import json
import os
import subprocess
from pathlib import Path

from django.conf import settings
from django.http import Http404, HttpResponse, StreamingHttpResponse
from django.utils import timezone
from django.urls import path
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

import quota
from assets.models import Asset
from assets.storage import asset_path
from jobs import engine
from jobs.models import Job
from projects.models import Project


def _owned_project(request, pk):
    return Project.objects.filter(owner=request.user, pk=pk).first()


def _cache_dir(*parts):
    root = Path(settings.MEDIA_ROOT) / "preview" / Path(*parts)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _run_runner(cfg, out_path, kind, timeout):
    """Run the engine's runner for one still/proxy. Synchronous: a preview is one short answer, not a queued job."""
    work = Path(out_path).parent
    job_path = work / (Path(out_path).stem + ".job.json")
    job_path.write_text(json.dumps(cfg), encoding="utf-8")
    command = engine.runner_command(job_path, out_path, kind)
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                              cwd=str(settings.REPO_ROOT), stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        return False, "could not start the engine: %s" % exc
    failure = ""
    for line in (done.stdout or "").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if "error" in event:
            failure = str(event["error"])
    if done.returncode != 0 or failure:
        lines = (done.stderr or "").strip().splitlines()
        detail = failure or (lines[-1] if lines else "the engine exited with %d" % done.returncode)
        return False, detail
    return (Path(out_path).exists(), "the engine finished without a result file")


def resolve_assets(project, value):
    """Swap any asset id in the cfg for the file it stands for, so the app can send ids and the engine gets paths."""
    if isinstance(value, dict):
        return {key: resolve_assets(project, item) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve_assets(project, item) for item in value]
    if isinstance(value, str):
        asset = Asset.objects.filter(project=project, pk=value).first() if _looks_like_uuid(value) else None
        if asset is not None:
            return str(asset_path(asset))
    return value


def _looks_like_uuid(value):
    return len(value) == 36 and value.count("-") == 4


class StillRequest(serializers.Serializer):
    cfg = serializers.JSONField()
    t = serializers.FloatField(min_value=0.0, default=0.5)


class StillView(APIView):
    @extend_schema(request=StillRequest, responses={(200, "image/png"): OpenApiTypes.BINARY}, tags=["preview"])
    def post(self, request, project_id):
        project = _owned_project(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        submitted = StillRequest(data=request.data)
        submitted.is_valid(raise_exception=True)
        cfg = submitted.validated_data["cfg"]
        if not isinstance(cfg, dict):
            return Response({"cfg": ["the job must be a JSON object"]}, status=status.HTTP_400_BAD_REQUEST)
        moment = float(submitted.validated_data["t"])
        cfg = resolve_assets(project, cfg)
        digest = hashlib.sha256(
            json.dumps({"cfg": cfg, "t": round(moment, 3)}, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest()[:32]
        folder = _cache_dir("stills", str(project.pk))
        out = folder / ("%s.png" % digest)
        if not out.exists():
            ok, message = _run_runner({"cfg": cfg, "t": moment}, str(out), "still",
                                      settings.PREVIEW_TIMEOUT_SECONDS)
            if not ok:
                return Response({"detail": "the still could not be rendered", "reason": message},
                                status=status.HTTP_502_BAD_GATEWAY)
        response = HttpResponse(out.read_bytes(), content_type="image/png")
        response["ETag"] = '"%s"' % digest
        response["Cache-Control"] = "private, max-age=3600"
        return response


class ProxyRequest(serializers.Serializer):
    asset = serializers.CharField()
    height = serializers.IntegerField(min_value=120, max_value=1080, required=False)


class ProxyView(APIView):
    @extend_schema(request=ProxyRequest, responses={(200, "application/json"): OpenApiTypes.OBJECT}, tags=["preview"])
    def post(self, request, project_id):
        project = _owned_project(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        submitted = ProxyRequest(data=request.data)
        submitted.is_valid(raise_exception=True)
        asset = Asset.objects.filter(owner=request.user, project=project, pk=submitted.validated_data["asset"]).first()
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        if asset.status != Asset.Status.READY:
            return Response({"detail": "that asset is still uploading"}, status=status.HTTP_409_CONFLICT)
        height = int(submitted.validated_data.get("height") or 540)
        folder = _cache_dir("proxies", str(project.pk))
        name = "%s-%d.mp4" % (asset.sha256[:32], height)
        out = folder / name
        if not out.exists():
            ok, message = _run_runner(
                {"asset": str(asset_path(asset)), "height": height, "cache_dir": str(folder / "engine")},
                str(out), "proxy", settings.PREVIEW_TIMEOUT_SECONDS)
            if not ok:
                return Response({"detail": "the proxy could not be made", "reason": message},
                                status=status.HTTP_502_BAD_GATEWAY)
        return Response({
            "url": "/api/projects/%s/preview/proxy/%s" % (project.pk, name),
            "height": height,
            "size": out.stat().st_size,
        })


class ProxyFileView(APIView):
    """The proxy itself, with Range so a phone player can seek without downloading the whole file."""

    @extend_schema(responses={(200, "video/mp4"): OpenApiTypes.BINARY, 206: OpenApiTypes.BINARY}, tags=["preview"])
    def get(self, request, project_id, name):
        project = _owned_project(request, project_id)
        if project is None or "/" in name or ".." in name:
            raise Http404("no such proxy")
        out = Path(settings.MEDIA_ROOT) / "preview" / "proxies" / str(project.pk) / name
        if not out.exists():
            raise Http404("no such proxy")
        return ranged_file(request, out, "video/mp4")


def ranged_file(request, path, content_type):
    """A file response that honours a single Range header, which is what seeking in a video needs."""
    size = os.path.getsize(path)
    header = request.headers.get("Range", "")
    start, end = 0, size - 1
    partial = False
    if header.startswith("bytes=") and "-" in header:
        first, _, last = header[len("bytes="):].partition("-")
        try:
            if first:
                start = int(first)
                end = int(last) if last else size - 1
            elif last:
                start = max(0, size - int(last))
            partial = True
        except ValueError:
            start, end, partial = 0, size - 1, False
    if start >= size:
        response = HttpResponse(status=416)
        response["Content-Range"] = "bytes */%d" % size
        return response
    end = min(end, size - 1)
    length = end - start + 1
    handle = open(path, "rb")
    handle.seek(start)
    response = StreamingHttpResponse(_chunks(handle, length), content_type=content_type)
    response["Content-Length"] = str(length)
    response["Accept-Ranges"] = "bytes"
    if partial:
        response.status_code = 206
        response["Content-Range"] = "bytes %d-%d/%d" % (start, end, size)
    return response


def _chunks(handle, length, block=64 * 1024):
    """Exactly `length` bytes from an open handle, then close it: a Range answer must not send the rest of the file."""
    remaining = length
    try:
        while remaining > 0:
            data = handle.read(min(block, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data
    finally:
        handle.close()


class CaptionsSerializer(serializers.Serializer):
    cues = serializers.ListField(child=serializers.DictField(), required=False)
    language = serializers.CharField(required=False, allow_blank=True)


class CaptionsView(APIView):
    @extend_schema(responses={(200, "application/json"): OpenApiTypes.OBJECT}, tags=["captions"])
    def get(self, request, project_id):
        project = _owned_project(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        stored = project.captions or {}
        return Response({"cues": stored.get("cues", []), "language": stored.get("language", ""),
                         "updated_at": project.captions_updated_at.isoformat() if project.captions_updated_at else None})

    @extend_schema(request=CaptionsSerializer, responses={(200, "application/json"): OpenApiTypes.OBJECT},
                   tags=["captions"])
    def put(self, request, project_id):
        project = _owned_project(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        submitted = CaptionsSerializer(data=request.data)
        submitted.is_valid(raise_exception=True)
        cues = submitted.validated_data.get("cues")
        if cues is None:
            return Response({"cues": ["send the cues you want stored"]}, status=status.HTTP_400_BAD_REQUEST)
        cleaned = []
        for index, cue in enumerate(cues):
            try:
                start = float(cue.get("start"))
                end = float(cue.get("end"))
            except (TypeError, ValueError):
                return Response({"cues": ["cue %d needs numeric start and end" % index]},
                                status=status.HTTP_400_BAD_REQUEST)
            if end < start:
                return Response({"cues": ["cue %d ends before it starts" % index]},
                                status=status.HTTP_400_BAD_REQUEST)
            cleaned.append({"start": round(start, 3), "end": round(end, 3), "text": str(cue.get("text", "")).strip()})
        project.captions = {"cues": cleaned, "language": submitted.validated_data.get("language", "")}
        project.captions_updated_at = timezone.now()
        project.save(update_fields=["captions", "captions_updated_at"])
        return Response({"cues": cleaned, "language": project.captions["language"],
                         "updated_at": project.captions_updated_at.isoformat()})


class TranscribeRequest(serializers.Serializer):
    asset = serializers.CharField()
    language = serializers.CharField(required=False, allow_blank=True, default="auto")
    # The engine's own set (mt.ai.transcribe.MODELS): anything else would be refused by the engine after a queue wait.
    model = serializers.ChoiceField(choices=("tiny", "base", "small", "medium"), default="base")


class TranscribeView(APIView):
    @extend_schema(request=TranscribeRequest, responses={202: OpenApiTypes.OBJECT}, tags=["captions"])
    def post(self, request, project_id):
        project = _owned_project(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        submitted = TranscribeRequest(data=request.data)
        submitted.is_valid(raise_exception=True)
        asset = Asset.objects.filter(owner=request.user, project=project, pk=submitted.validated_data["asset"]).first()
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        if asset.status != Asset.Status.READY:
            return Response({"detail": "that asset is still uploading"}, status=status.HTTP_409_CONFLICT)
        refused = quota.check_job(request.user, settings.CAPTIONS_TIMEOUT_SECONDS)
        if refused is not None:
            code, payload = refused
            return Response(payload, status=code)
        job = Job.objects.create(
            owner=request.user,
            project=project,
            kind=Job.Kind.TRANSCRIBE,
            cfg={"asset": str(asset_path(asset)),
                 "language": submitted.validated_data.get("language") or "auto",
                 "model": submitted.validated_data["model"],
                 "cache_dir": str(_cache_dir("captions", str(project.pk)))},
            timeout_seconds=settings.CAPTIONS_TIMEOUT_SECONDS,
        )
        return Response({"job": str(job.pk), "status": job.status}, status=status.HTTP_202_ACCEPTED)


urlpatterns = [
    path("projects/<uuid:project_id>/preview/still/", StillView.as_view(), name="preview-still"),
    path("projects/<uuid:project_id>/preview/proxy/", ProxyView.as_view(), name="preview-proxy"),
    path("projects/<uuid:project_id>/preview/proxy/<str:name>", ProxyFileView.as_view(), name="preview-proxy-file"),
    path("projects/<uuid:project_id>/captions/", CaptionsView.as_view(), name="captions"),
    path("projects/<uuid:project_id>/captions/transcribe/", TranscribeView.as_view(), name="captions-transcribe"),
]
