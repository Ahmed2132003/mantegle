"""Assets API (P45A): a two-phase chunked upload with a declared size and sha256, plus download.

    1. POST /api/projects/<project id>/assets/   {"name", "size", "sha256"}  -> the asset id, its chunk size and its URLs
    2. PUT  /api/assets/<id>/chunks/?offset=<n>  raw application/octet-stream -> {"received", "size"}
       `offset` must equal the bytes already received; otherwise 409 {"received": n} so the client resumes from there.
    3. POST /api/assets/<id>/complete/           -> checks the size and the sha256, then status becomes "ready"
    4. GET  /api/assets/<id>/download/           -> the bytes back, as an attachment

Every view scopes the asset (or project) to request.user, so another user's asset is a 404 on every verb.
"""
from django.conf import settings
from django.http import FileResponse
from django.urls import path
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import parsers, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

import quota
from projects.models import Project

from . import storage
from .models import Asset

class RawBodyParser(parsers.BaseParser):
    """A chunk arrives as the raw request body, not as JSON."""

    media_type = "application/octet-stream"

    def parse(self, stream, media_type=None, parser_context=None):
        return stream.read()


class AssetInitSerializer(serializers.Serializer):
    """What the client declares before the first byte: the file name, its exact size, and its sha256."""

    name = serializers.CharField(max_length=255)
    size = serializers.IntegerField(min_value=1)
    sha256 = serializers.RegexField(r"^[0-9a-fA-F]{64}$")


class AssetSerializer(serializers.Serializer):
    """The public shape of an asset: what the client needs to upload, resume, check and download."""

    id = serializers.CharField(read_only=True)
    project = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
    size = serializers.IntegerField(read_only=True)
    sha256 = serializers.CharField(read_only=True)
    received = serializers.IntegerField(read_only=True)
    status = serializers.CharField(read_only=True)
    created_at = serializers.DateTimeField(read_only=True)
    chunk_size = serializers.IntegerField(read_only=True)
    upload_url = serializers.CharField(read_only=True)
    complete_url = serializers.CharField(read_only=True)
    download_url = serializers.CharField(read_only=True)


class ChunkStateSerializer(serializers.Serializer):
    """What one chunk answers: how far the upload has got."""

    id = serializers.CharField(read_only=True)
    received = serializers.IntegerField(read_only=True)
    size = serializers.IntegerField(read_only=True)
    status = serializers.CharField(read_only=True)


def asset_dict(asset):
    """The public shape of an asset: what the client needs to upload, resume, check and download."""
    return {
        "id": str(asset.id),
        "project": str(asset.project_id),
        "name": asset.name,
        "size": asset.size,
        "sha256": asset.sha256,
        "received": asset.received,
        "status": asset.status,
        "created_at": asset.created_at.isoformat(),
        "chunk_size": settings.MAX_CHUNK_BYTES,
        "upload_url": "/api/assets/%s/chunks/" % asset.id,
        "complete_url": "/api/assets/%s/complete/" % asset.id,
        "download_url": "/api/assets/%s/download/" % asset.id,
    }


def _owned(request, pk):
    """The caller's asset, or None. Another user's asset is invisible, not forbidden."""
    return Asset.objects.filter(owner=request.user, pk=pk).first()


class AssetInitView(APIView):
    """A project's assets, and starting a new upload.

    GET lists what the project holds (newest first): that is the asset registry the app shows, and how an interrupted upload
    finds itself again. POST declares a new file's name, size and sha256 and returns the id to send chunks to.
    """

    @extend_schema(responses=AssetSerializer(many=True), tags=["assets"])
    def get(self, request, project_id):
        project = Project.objects.filter(owner=request.user, pk=project_id).first()
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        return Response([asset_dict(asset) for asset in Asset.objects.filter(owner=request.user, project=project)])

    @extend_schema(request=AssetInitSerializer, responses={201: AssetSerializer}, tags=["assets"])
    def post(self, request, project_id):
        project = Project.objects.filter(owner=request.user, pk=project_id).first()
        if project is None:
            return Response({"detail": "no such project"}, status=status.HTTP_404_NOT_FOUND)
        declared = AssetInitSerializer(data=request.data)
        declared.is_valid(raise_exception=True)
        name = declared.validated_data["name"].strip()
        size = declared.validated_data["size"]
        sha256 = declared.validated_data["sha256"].lower()
        if not name:
            return Response({"name": ["a file name is required"]}, status=status.HTTP_400_BAD_REQUEST)
        # P46: the per-file limit and the account's storage quota, both refused before a byte is written.
        refused = quota.check_asset(request.user, size)
        if refused is not None:
            code, payload = refused
            return Response(payload, status=code)
        asset = Asset.objects.create(
            owner=request.user,
            project=project,
            name=name,
            size=size,
            sha256=sha256,
        )
        return Response(asset_dict(asset), status=status.HTTP_201_CREATED)


class AssetDetailView(APIView):
    """Read the upload state (this is how a client finds where to resume) or delete the asset and its bytes."""

    @extend_schema(responses=AssetSerializer, tags=["assets"])
    def get(self, request, pk):
        asset = _owned(request, pk)
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        return Response(asset_dict(asset))

    @extend_schema(responses={204: None}, tags=["assets"])
    def delete(self, request, pk):
        asset = _owned(request, pk)
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        storage.remove(asset)
        asset.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ChunkView(APIView):
    """Append one chunk. The offset must equal the bytes already received, so a retry is safe and a resume is exact."""

    parser_classes = [RawBodyParser]

    @extend_schema(request=OpenApiTypes.BINARY, responses=ChunkStateSerializer, tags=["assets"])
    def put(self, request, pk):
        asset = _owned(request, pk)
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        if asset.status == Asset.Status.READY:
            return Response({"detail": "this asset is already complete"}, status=status.HTTP_409_CONFLICT)
        try:
            offset = int(request.query_params.get("offset"))
        except (TypeError, ValueError):
            return Response({"offset": ["a byte offset is required"]}, status=status.HTTP_400_BAD_REQUEST)
        if offset < 0:
            return Response({"offset": ["the offset cannot be negative"]}, status=status.HTTP_400_BAD_REQUEST)
        data = request.data if isinstance(request.data, (bytes, bytearray)) else b""
        if offset != asset.received:
            return Response(
                {"detail": "the offset does not match the bytes received", "received": asset.received},
                status=status.HTTP_409_CONFLICT,
            )
        if not data:
            return Response({"detail": "an empty chunk adds nothing"}, status=status.HTTP_400_BAD_REQUEST)
        if len(data) > settings.MAX_CHUNK_BYTES:
            return Response(
                {"detail": "the chunk is larger than the limit", "max_chunk_bytes": settings.MAX_CHUNK_BYTES},
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )
        if asset.received + len(data) > asset.size:
            return Response(
                {"detail": "this chunk would pass the declared size", "size": asset.size, "received": asset.received},
                status=status.HTTP_400_BAD_REQUEST,
            )
        asset.received = storage.append_chunk(asset, offset, bytes(data))
        asset.save(update_fields=["received", "updated_at"])
        return Response({"id": str(asset.id), "received": asset.received, "size": asset.size, "status": asset.status})


class CompleteView(APIView):
    """Finish the upload: the received bytes must match the declared size and hash, or the asset stays incomplete."""

    @extend_schema(request=None, responses=AssetSerializer, tags=["assets"])
    def post(self, request, pk):
        asset = _owned(request, pk)
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        if asset.status == Asset.Status.READY:
            return Response(asset_dict(asset))  # completing twice is not an error
        if asset.received != asset.size:
            return Response(
                {"detail": "the upload is incomplete", "expected": asset.size, "actual": asset.received},
                status=status.HTTP_400_BAD_REQUEST,
            )
        path = storage.asset_path(asset)
        if not path.exists():
            return Response(
                {"detail": "no bytes were stored for this asset", "expected": asset.size, "actual": 0},
                status=status.HTTP_400_BAD_REQUEST,
            )
        actual = storage.sha256_of(path)
        if actual != asset.sha256:
            return Response(
                {"detail": "checksum mismatch", "expected": asset.sha256, "actual": actual},
                status=status.HTTP_400_BAD_REQUEST,
            )
        asset.status = Asset.Status.READY
        asset.save(update_fields=["status", "updated_at"])
        return Response(asset_dict(asset))


class DownloadView(APIView):
    @extend_schema(responses={(200, "application/octet-stream"): OpenApiTypes.BINARY}, tags=["assets"])
    def get(self, request, pk):
        asset = _owned(request, pk)
        if asset is None:
            return Response({"detail": "no such asset"}, status=status.HTTP_404_NOT_FOUND)
        if asset.status != Asset.Status.READY:
            return Response(
                {"detail": "this asset is not complete yet", "status": asset.status},
                status=status.HTTP_409_CONFLICT,
            )
        path = storage.asset_path(asset)
        if not path.exists():
            return Response({"detail": "the stored file is gone"}, status=status.HTTP_410_GONE)
        return FileResponse(open(path, "rb"), as_attachment=True, filename=asset.name)


urlpatterns = [
    path("projects/<uuid:project_id>/assets/", AssetInitView.as_view(), name="asset-init"),
    path("assets/<uuid:pk>/", AssetDetailView.as_view(), name="asset-detail"),
    path("assets/<uuid:pk>/chunks/", ChunkView.as_view(), name="asset-chunk"),
    path("assets/<uuid:pk>/complete/", CompleteView.as_view(), name="asset-complete"),
    path("assets/<uuid:pk>/download/", DownloadView.as_view(), name="asset-download"),
]
