"""The project record: a name, an owner, and the engine job as JSON."""
import uuid

from django.conf import settings
from django.db import models


class Project(models.Model):
    """One editing project.

    `job` is stored exactly as the client sends it. Checking it against the engine schema belongs to the job submit path
    (P45B); this record only insists that it is a JSON object.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="projects")
    name = models.CharField(max_length=200)
    job = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["owner", "-created_at"], name="project_owner_created_idx")]

    def __str__(self):
        return self.name

    # P49A: the cues the app shows and edits, and when they last changed (so a second device can tell it is stale).
    captions = models.JSONField(default=dict, blank=True)
    captions_updated_at = models.DateTimeField(null=True, blank=True)

    # P51A: which revision of the project this is. A sync says which one it started from; a mismatch is a conflict.
    version = models.PositiveIntegerField(default=1)
