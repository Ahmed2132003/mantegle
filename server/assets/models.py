"""The asset record: a file being uploaded into a project, with the checksum the client promised."""
import uuid

from django.conf import settings
from django.db import models


class Asset(models.Model):
    """One uploaded file.

    `size` and `sha256` are what the client declared at initiate time; `received` is how many bytes are on disk. The asset
    becomes `ready` only when the received bytes hash to the declared checksum (see assets/storage.py and the complete view).
    """

    class Status(models.TextChoices):
        UPLOADING = "uploading", "uploading"
        READY = "ready", "ready"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="assets")
    project = models.ForeignKey("projects.Project", on_delete=models.CASCADE, related_name="assets")
    name = models.CharField(max_length=255)
    size = models.BigIntegerField()
    sha256 = models.CharField(max_length=64)
    received = models.BigIntegerField(default=0)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.UPLOADING)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["project", "-created_at"], name="asset_project_created_idx")]

    def __str__(self):
        return self.name
