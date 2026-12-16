"""`python manage.py cleanup` - retention (P46).

Deletes what has outlived RETENTION_DAYS: finished jobs (with their result files and folders) and uploads that never
completed. `--dry-run` prints what it would delete and touches nothing. `--days N` overrides the setting for one run.
"""
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from assets.models import Asset
from jobs.models import Job


def _remove_tree(path):
    if not path.exists():
        return
    for child in sorted(path.rglob("*"), reverse=True):
        child.unlink() if child.is_file() else child.rmdir()
    path.rmdir()


class Command(BaseCommand):
    help = "Delete finished jobs and abandoned uploads older than the retention window."

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=None, help="retention window in days (default: RETENTION_DAYS)")
        parser.add_argument("--dry-run", action="store_true", help="report what would go, delete nothing")

    def handle(self, *args, **options):
        days = options["days"] if options["days"] is not None else settings.RETENTION_DAYS
        dry = options["dry_run"]
        cutoff = timezone.now() - timedelta(days=days)
        jobs_root = Path(settings.MEDIA_ROOT) / "jobs"

        finished = Job.objects.filter(
            status__in=[Job.Status.DONE, Job.Status.FAILED, Job.Status.CANCELED], finished_at__lt=cutoff
        )
        stale_uploads = Asset.objects.filter(status=Asset.Status.UPLOADING, created_at__lt=cutoff)

        # A folder under MEDIA_ROOT/jobs with no row is a leak from a crashed worker.
        known = {str(pk) for pk in Job.objects.values_list("id", flat=True)}
        orphans = [p for p in jobs_root.glob("*") if p.is_dir() and p.name not in known] if jobs_root.exists() else []

        self.stdout.write(
            "cleanup: %d finished jobs, %d abandoned uploads, %d orphan folders older than %d days%s"
            % (finished.count(), stale_uploads.count(), len(orphans), days, " (dry run)" if dry else "")
        )
        if dry:
            for job in finished:
                self.stdout.write("  would delete job %s (%s)" % (job.id, job.status))
            for asset in stale_uploads:
                self.stdout.write("  would delete upload %s (%s)" % (asset.id, asset.name))
            for path in orphans:
                self.stdout.write("  would delete folder %s" % path)
            return

        from assets import storage

        for job in finished:
            _remove_tree(jobs_root / str(job.id))
            job.delete()
        for asset in stale_uploads:
            storage.remove(asset)
            asset.delete()
        for path in orphans:
            _remove_tree(path)
        self.stdout.write("cleanup: done")
