"""Jobs API (P45B): submit, follow, cancel, download.

    POST /api/projects/<id>/jobs/   {"kind", "cfg", "timeout_seconds"?}  -> 202 with the job (queued)
    GET  /api/jobs/                 -> the caller's jobs, newest last
    GET  /api/jobs/<id>/            -> status, progress, message, error, result_url
    POST /api/jobs/<id>/cancel/     -> 200; a queued job is canceled at once, a running one is stopped by its worker
    GET  /api/jobs/<id>/download/   -> the result file, only when the job is done

The job dict is checked by the engine before it is queued: error-severity issues are a 400 listing them. When the engine
cannot be run at all the submit answers 503 with the reason instead of queueing a job that can never finish.
"""
import json
from pathlib import Path

from django.conf import settings
from django.http import FileResponse
from django.urls import path
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

import catalog
import quota
from projects.models import Project

from . import engine, worker
from .models import Job


class JobSubmitSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=Job.Kind.choices, default=Job.Kind.RENDER)
    cfg = serializers.JSONField()
    timeout_seconds = serializers.IntegerField(min_value=1, required=False)


class JobSerializer(serializers.Serializer):
    id = serializers.CharField(read_only=True)
    project = serializers.CharField(read_only=True)
    kind = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    progress = serializers.FloatField(read_only=True)
    message = serializers.CharField(read_only=True)
    error = serializers.CharField(read_only=True)
    created_at = serializers.DateTimeField(read_only=True)
    started_at = serializers.DateTimeField(read_only=True, allow_null=True)
    finished_at = serializers.DateTimeField(read_only=True, allow_null=True)
    download_url = serializers.CharField(read_only=True, allow_null=True)


def job_dict(job):
    return {
        "id": str(job.id),
        "project": str(job.project_id),
        "kind": job.kind,
        "status": job.status,
        "progress": round(job.progress, 4),
        "message": job.message,
        "error": job.error,
        "created_at": job.created_at.isoformat(),
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "download_url": "/api/jobs/%s/download/" % job.id if job.status == Job.Status.DONE else None,
    }


def _owned(request, pk):
    return Job.objects.filter(owner=request.user, pk=pk).first()


class JobSubmitView(APIView):
    @extend_schema(request=JobSubmitSerializer, responses={202: JobSerializer}, tags=["jobs"])
    def post(self, request, project_id):
        project = Project.objects.filter(owner=request.user, pk=project_id).first()
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        submitted = JobSubmitSerializer(data=request.data)
        submitted.is_valid(raise_exception=True)
        cfg = submitted.validated_data["cfg"]
        if not isinstance(cfg, dict):
            return Response({"cfg": ["the job must be a JSON object"]}, status=status.HTTP_400_BAD_REQUEST)
        if len(json.dumps(cfg)) > settings.JOB_MAX_CFG_BYTES:
            return Response(
                {"cfg": ["the job is larger than %d bytes of JSON" % settings.JOB_MAX_CFG_BYTES]},
                status=status.HTTP_400_BAD_REQUEST,
            )
        refused = quota.check_job(request.user, submitted.validated_data.get("timeout_seconds"))
        if refused is not None:
            code, payload = refused
            return Response(payload, status=code)
        try:
            issues = engine.validate_cfg(cfg)
        except engine.EngineUnavailable as exc:
            return Response(
                {"detail": "the engine is not available on this server", "reason": str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        errors = [issue for issue in issues if issue.get("severity", "error") == "error"]
        template_id = cfg.get("template")
        if isinstance(template_id, int) and not isinstance(template_id, bool):
            errors = errors + [issue for issue in catalog.check_cfg(template_id, cfg)
                               if issue.get("severity", "error") == "error"]
        if errors:
            return Response({"cfg": errors}, status=status.HTTP_400_BAD_REQUEST)
        job = Job.objects.create(
            owner=request.user,
            project=project,
            kind=submitted.validated_data["kind"],
            cfg=cfg,
            timeout_seconds=min(
                submitted.validated_data.get("timeout_seconds", settings.JOB_TIMEOUT_SECONDS),
                settings.JOB_MAX_TIMEOUT_SECONDS,
            ),
        )
        return Response(job_dict(job), status=status.HTTP_202_ACCEPTED)


class JobListView(APIView):
    @extend_schema(responses=JobSerializer(many=True), tags=["jobs"])
    def get(self, request):
        jobs = Job.objects.filter(owner=request.user)
        project = request.query_params.get("project")
        if project:
            jobs = jobs.filter(project_id=project)
        return Response([job_dict(job) for job in jobs])


class JobDetailView(APIView):
    @extend_schema(responses=JobSerializer, tags=["jobs"])
    def get(self, request, pk):
        job = _owned(request, pk)
        if job is None:
            return Response({"detail": "no such job"}, status=status.HTTP_404_NOT_FOUND)
        return Response(job_dict(job))


class JobCancelView(APIView):
    @extend_schema(request=None, responses=JobSerializer, tags=["jobs"])
    def post(self, request, pk):
        job = _owned(request, pk)
        if job is None:
            return Response({"detail": "no such job"}, status=status.HTTP_404_NOT_FOUND)
        if job.finished:
            return Response({"detail": "this job already finished", "status": job.status}, status=status.HTTP_409_CONFLICT)
        job.cancel_requested = True
        if job.status == Job.Status.QUEUED:
            # nothing has started, so cancel it here rather than waiting for a worker
            job.status = Job.Status.CANCELED
            from django.utils import timezone

            job.finished_at = timezone.now()
            job.save(update_fields=["cancel_requested", "status", "finished_at"])
        else:
            job.save(update_fields=["cancel_requested"])
        return Response(job_dict(job))


class JobDownloadView(APIView):
    @extend_schema(responses={(200, "application/octet-stream"): OpenApiTypes.BINARY}, tags=["jobs"])
    def get(self, request, pk):
        job = _owned(request, pk)
        if job is None:
            return Response({"detail": "no such job"}, status=status.HTTP_404_NOT_FOUND)
        if job.status != Job.Status.DONE:
            return Response({"detail": "this job has no result", "status": job.status}, status=status.HTTP_409_CONFLICT)
        path = worker.job_dir(job) / job.result_name if job.result_name else None
        if path is None or not Path(path).exists():
            return Response({"detail": "the result file is gone"}, status=status.HTTP_410_GONE)
        return FileResponse(open(path, "rb"), as_attachment=True, filename=job.result_name)


urlpatterns = [
    path("projects/<uuid:project_id>/jobs/", JobSubmitView.as_view(), name="job-submit"),
    path("jobs/", JobListView.as_view(), name="job-list"),
    path("jobs/<uuid:pk>/", JobDetailView.as_view(), name="job-detail"),
    path("jobs/<uuid:pk>/cancel/", JobCancelView.as_view(), name="job-cancel"),
    path("jobs/<uuid:pk>/download/", JobDownloadView.as_view(), name="job-download"),
]
