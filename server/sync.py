"""Moving a project between devices (P51A): the package endpoints and the conflict policy.

    GET  /api/projects/<id>/package/     -> the project as a .mtproj zip (project.json + media)
    POST /api/projects/import/           -> a .mtproj becomes a new project
    POST /api/projects/<id>/sync/        -> a .mtproj built from version N

The conflict policy is "keep both copies and let the user decide": a sync whose `base_version` is not the project's current
version never overwrites anything. The incoming package becomes its own project, named after the original with the version
it came from, and the response says so. Nothing is lost, and the user picks.
"""
import io
import tempfile
from pathlib import Path

from django.http import HttpResponse
from django.urls import path
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

import package as mtpackage
from assets.models import Asset
from assets.storage import asset_path
from projects.models import Project


def _owned(request, pk):
    return Project.objects.filter(owner=request.user, pk=pk).first()


def _project_media(project):
    """(the name the project knows the file by, where it lives on disk) for every finished asset."""
    return [(asset.name, Path(asset_path(asset))) for asset in project.assets.filter(status=Asset.Status.READY)]


class PackageUploadSerializer(serializers.Serializer):
    package = serializers.FileField()


def _safe_name(name):
    keep = [character if character.isalnum() or character in "-_ " else "_" for character in name.strip()]
    return "".join(keep)[:60] or "project"


class PackageView(APIView):
    @extend_schema(responses={(200, "application/zip"): OpenApiTypes.BINARY}, tags=["sync"])
    def get(self, request, project_id):
        project = _owned(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        buffer = io.BytesIO()
        try:
            with tempfile.TemporaryDirectory() as work:
                target = Path(work) / "project.mtproj"
                job = project.job or {}
                mtpackage.build(target, project.name, project.version, job.get("template") or 1, job,
                                [item for item in _project_media(project) if item[1].is_file()])
                buffer.write(target.read_bytes())
        except mtpackage.PackageError as exc:
            return Response({"detail": "the package could not be built", "reason": str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)
        response = HttpResponse(buffer.getvalue(), content_type="application/zip")
        response["Content-Disposition"] = 'attachment; filename="%s.mtproj"' % _safe_name(project.name)
        return response


def _store(request, document, extracted, name):
    """Create a project from a package document and attach its media as assets."""
    project = Project.objects.create(owner=request.user, name=name, job=document.get("cfg") or {},
                                     version=int(document.get("version") or 1))
    for asset in document.get("assets", []):
        path = extracted.get(asset["name"])
        if not path or not Path(path).is_file():
            continue
        stored = Asset.objects.create(owner=request.user, project=project, name=asset["name"],
                                      size=asset["size"], sha256=asset["sha256"], received=asset["size"],
                                      status=Asset.Status.READY)
        target = asset_path(stored)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(Path(path).read_bytes())
    return project


def _project_dict(project):
    return {"id": str(project.pk), "name": project.name, "version": project.version,
            "template": (project.job or {}).get("template"), "updated_at": project.updated_at.isoformat()}


def _read_upload(uploaded, work):
    source = Path(work) / "upload.mtproj"
    source.write_bytes(uploaded.read())
    return mtpackage.read(source, into=Path(work) / "media")


class ImportView(APIView):
    parser_classes = [MultiPartParser]

    @extend_schema(request=PackageUploadSerializer, responses={201: OpenApiTypes.OBJECT}, tags=["sync"])
    def post(self, request):
        uploaded = request.FILES.get("package")
        if uploaded is None:
            return Response({"package": ["send the .mtproj file as 'package'"]},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            with tempfile.TemporaryDirectory() as work:
                document, extracted = _read_upload(uploaded, work)
                project = _store(request, document, extracted, name=document["name"])
        except mtpackage.PackageError as exc:
            return Response({"package": [str(exc)], "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)
        return Response(_project_dict(project), status=status.HTTP_201_CREATED)


class SyncSerializer(serializers.Serializer):
    base_version = serializers.IntegerField(min_value=1)
    package = serializers.FileField()


class SyncView(APIView):
    parser_classes = [MultiPartParser]

    @extend_schema(request=SyncSerializer, responses={200: OpenApiTypes.OBJECT, 409: OpenApiTypes.OBJECT},
                   tags=["sync"])
    def post(self, request, project_id):
        project = _owned(request, project_id)
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        base = SyncSerializer(data=request.data)
        base.is_valid(raise_exception=True)
        uploaded = request.FILES.get("package")
        if uploaded is None:
            return Response({"package": ["send the .mtproj file as 'package'"]},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            with tempfile.TemporaryDirectory() as work:
                document, extracted = _read_upload(uploaded, work)
                if base.validated_data["base_version"] != project.version:
                    # Keep both copies: the incoming work becomes its own project and nothing is overwritten.
                    copy = _store(request, document, extracted, name="%s (from version %s, %s)" % (
                        document["name"], base.validated_data["base_version"],
                        timezone.now().strftime("%Y-%m-%d %H:%M")))
                    return Response({
                        "conflict": True,
                        "detail": "this device started from version %s and the project is at version %s; "
                                  "both copies were kept" % (base.validated_data["base_version"], project.version),
                        "server_version": project.version,
                        "copy": _project_dict(copy),
                        "project": _project_dict(project),
                    }, status=status.HTTP_409_CONFLICT)
        except mtpackage.PackageError as exc:
            return Response({"package": [str(exc)], "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)

        project.name = document["name"]
        project.job = document.get("cfg") or {}
        project.version = project.version + 1
        project.save(update_fields=["name", "job", "version", "updated_at"])
        return Response({"conflict": False, "project": _project_dict(project)})


urlpatterns = [
    path("projects/<uuid:project_id>/package/", PackageView.as_view(), name="project-package"),
    path("projects/import/", ImportView.as_view(), name="project-import"),
    path("projects/<uuid:project_id>/sync/", SyncView.as_view(), name="project-sync"),
]
