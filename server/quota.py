"""Per-account quotas and limits (P46).

Each function returns None when the action is allowed, or (http_status, payload) with a message a person can act on. The
counters are read from the database every time: a quota that can drift from the truth is worse than a query.
"""
from datetime import timedelta

from django.conf import settings
from django.utils import timezone

from assets.models import Asset
from jobs.models import Job


def check_asset(user, declared_size):
    """Storage quotas before a byte is written: the per-file limit and the account's total."""
    if declared_size > settings.QUOTA_ASSET_BYTES:
        return 413, {
            "detail": "this file is larger than the per-file limit",
            "limit_bytes": settings.QUOTA_ASSET_BYTES,
            "size": declared_size,
        }
    used = sum(Asset.objects.filter(owner=user).values_list("size", flat=True))
    if used + declared_size > settings.QUOTA_USER_BYTES:
        return 413, {
            "detail": "this upload would pass the account's storage quota",
            "limit_bytes": settings.QUOTA_USER_BYTES,
            "used_bytes": used,
            "size": declared_size,
        }
    return None


def check_job(user, requested_timeout=None):
    """Job limits: the largest timeout a job may ask for, how many in a day, and how many at once."""
    if requested_timeout is not None and requested_timeout > settings.JOB_MAX_TIMEOUT_SECONDS:
        return 400, {"timeout_seconds": ["a job may ask for at most %d seconds" % settings.JOB_MAX_TIMEOUT_SECONDS]}
    since = timezone.now() - timedelta(days=1)
    today = Job.objects.filter(owner=user, created_at__gte=since).count()
    if today >= settings.QUOTA_JOBS_PER_DAY:
        return 429, {
            "detail": "this account has used its jobs for the last 24 hours",
            "limit": settings.QUOTA_JOBS_PER_DAY,
            "used": today,
        }
    active = Job.objects.filter(owner=user, status__in=[Job.Status.QUEUED, Job.Status.RUNNING]).count()
    if active >= settings.QUOTA_JOBS_RUNNING:
        return 429, {
            "detail": "this account already has jobs waiting or running",
            "limit": settings.QUOTA_JOBS_RUNNING,
            "active": active,
        }
    return None
