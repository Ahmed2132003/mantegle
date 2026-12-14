"""`python manage.py run_worker` - run queued jobs one at a time until the queue stays empty.

    python manage.py run_worker             # keep polling
    python manage.py run_worker --once      # run one job and exit (what the manual check uses)
    python manage.py run_worker --sleep 2   # seconds between empty polls
"""
import time

from django.core.management.base import BaseCommand

from jobs import worker


class Command(BaseCommand):
    help = "Run queued engine jobs, one at a time."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="run at most one job, then exit")
        parser.add_argument("--sleep", type=float, default=1.0, help="seconds to wait between empty polls")

    def handle(self, *args, **options):
        while True:
            job = worker.run_once()
            if job is not None:
                self.stdout.write("%s %s progress=%.2f %s" % (job.id, job.status, job.progress, job.error))
            if options["once"]:
                return
            if job is None:
                time.sleep(options["sleep"])
