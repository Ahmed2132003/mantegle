"""A queued render job and its state (P45B)."""
import uuid

from django.conf import settings
from django.db import models


class Job(models.Model):
    """One unit of engine work: a validated job dict, the queue state, and where its result lands.

    The worker owns every transition except submit and cancel: `queued` -> `running` -> `done` / `failed` / `canceled`.
    `cancel_requested` is the flag a running worker polls; a queued job is canceled on the spot.
    """

    class Kind(models.TextChoices):
        RENDER = "render", "render"
        TRANSCRIBE = "transcribe", "transcribe"
        PREVIEW = "preview", "preview"

    class Status(models.TextChoices):
        QUEUED = "queued", "queued"
        RUNNING = "running", "running"
        DONE = "done", "done"
        FAILED = "failed", "failed"
        CANCELED = "canceled", "canceled"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="jobs")
    project = models.ForeignKey("projects.Project", on_delete=models.CASCADE, related_name="jobs")
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.RENDER)
    cfg = models.JSONField()
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED)
    progress = models.FloatField(default=0.0)
    message = models.CharField(max_length=255, blank=True, default="")
    error = models.TextField(blank=True, default="")
    result_name = models.CharField(max_length=255, blank=True, default="")
    # P50A: the phone's own id for a submit, so a queue that survives being killed can retry without making a second job.
    client_key = models.CharField(max_length=64, blank=True, default="")
    cancel_requested = models.BooleanField(default=False)
    timeout_seconds = models.PositiveIntegerField(default=1800)
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["status", "created_at"], name="job_status_created_idx"),
            models.Index(fields=["owner", "-created_at"], name="job_owner_created_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["owner", "client_key"], condition=~models.Q(client_key=""),
                                    name="job_owner_client_key_unique"),
        ]

    def __str__(self):
        return "%s %s" % (self.kind, self.status)

    @property
    def finished(self):
        return self.status in (self.Status.DONE, self.Status.FAILED, self.Status.CANCELED)
