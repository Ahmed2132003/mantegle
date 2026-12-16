"""P46 checklist: quotas, limits, retention, health, logs, CORS and the settings that must fail loudly when misconfigured."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import timedelta
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

import health
from assets.models import Asset
from jobs import engine, worker
from jobs.models import Job
from projects.models import Project

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"
CFG = {"canvas": [1080, 1920], "output": "/tmp/out.mp4", "template_id": 4}


class QuotaTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p46-media-")
        self.override = override_settings(MEDIA_ROOT=self.media)
        self.override.enable()
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.project = Project.objects.create(owner=self.user, name="p")

    def tearDown(self):
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def declare(self, size, name="clip.mp4"):
        return self.client.post(
            "/api/projects/%s/assets/" % self.project.pk,
            {"name": name, "size": size, "sha256": "a" * 64},
            format="json",
        )

    @override_settings(QUOTA_ASSET_BYTES=1024)
    def test_a_file_over_the_per_file_limit_is_refused_with_a_message(self):
        r = self.declare(4096)
        self.assertEqual(r.status_code, 413)
        self.assertIn("per-file limit", r.data["detail"])
        self.assertEqual(r.data["limit_bytes"], 1024)
        self.assertEqual(Asset.objects.count(), 0)

    @override_settings(QUOTA_ASSET_BYTES=10 ** 9, QUOTA_USER_BYTES=1000)
    def test_the_account_storage_quota_stops_a_second_upload(self):
        Asset.objects.create(owner=self.user, project=self.project, name="a.mp4", size=900, sha256="b" * 64)
        r = self.declare(200)
        self.assertEqual(r.status_code, 413)
        self.assertIn("storage quota", r.data["detail"])
        self.assertEqual(r.data["used_bytes"], 900)

    def submit(self, **extra):
        body = {"kind": "render", "cfg": CFG, **extra}
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            return self.client.post("/api/projects/%s/jobs/" % self.project.pk, body, format="json")

    @override_settings(QUOTA_JOBS_PER_DAY=1)
    def test_the_daily_job_quota_is_enforced(self):
        self.assertEqual(self.submit().status_code, 202)
        second = self.submit()
        self.assertEqual(second.status_code, 429)
        self.assertIn("last 24 hours", second.data["detail"])

    @override_settings(QUOTA_JOBS_RUNNING=1)
    def test_only_so_many_jobs_may_wait_at_once(self):
        self.assertEqual(self.submit().status_code, 202)
        second = self.submit()
        self.assertEqual(second.status_code, 429)
        self.assertIn("waiting or running", second.data["detail"])

    @override_settings(JOB_MAX_TIMEOUT_SECONDS=600)
    def test_a_job_may_not_ask_for_more_than_the_timeout_cap(self):
        r = self.submit(timeout_seconds=601)
        self.assertEqual(r.status_code, 400)
        self.assertIn("at most 600 seconds", r.data["timeout_seconds"][0])

    @override_settings(JOB_MAX_CFG_BYTES=200)
    def test_an_oversized_job_is_refused(self):
        r = self.submit(cfg=dict(CFG, filler="x" * 500))
        self.assertEqual(r.status_code, 400)
        self.assertIn("larger than", r.data["cfg"][0])


class RetentionTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p46-ret-")
        self.override = override_settings(MEDIA_ROOT=self.media, RETENTION_DAYS=7)
        self.override.enable()
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.project = Project.objects.create(owner=self.user, name="p")

    def tearDown(self):
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def make_job(self, status, finished_days_ago=None):
        job = Job.objects.create(owner=self.user, project=self.project, kind=Job.Kind.RENDER, cfg=CFG, status=status)
        folder = worker.job_dir(job)
        (folder / "result.mp4").write_bytes(b"x")
        if finished_days_ago is not None:
            Job.objects.filter(pk=job.pk).update(finished_at=timezone.now() - timedelta(days=finished_days_ago))
        return job

    def test_cleanup_deletes_expired_jobs_with_their_files_and_keeps_fresh_ones(self):
        old = self.make_job(Job.Status.DONE, finished_days_ago=30)
        fresh = self.make_job(Job.Status.DONE, finished_days_ago=1)
        call_command("cleanup", verbosity=0)
        self.assertFalse(Job.objects.filter(pk=old.pk).exists())
        self.assertTrue(Job.objects.filter(pk=fresh.pk).exists())
        self.assertFalse((Path(self.media) / "jobs" / str(old.pk)).exists())
        self.assertTrue((Path(self.media) / "jobs" / str(fresh.pk)).exists())

    def test_cleanup_removes_uploads_that_never_completed(self):
        stale = Asset.objects.create(owner=self.user, project=self.project, name="a.mp4", size=10, sha256="c" * 64)
        Asset.objects.filter(pk=stale.pk).update(created_at=timezone.now() - timedelta(days=30))
        ready = Asset.objects.create(
            owner=self.user, project=self.project, name="b.mp4", size=10, sha256="d" * 64, status=Asset.Status.READY
        )
        call_command("cleanup", verbosity=0)
        self.assertFalse(Asset.objects.filter(pk=stale.pk).exists())
        self.assertTrue(Asset.objects.filter(pk=ready.pk).exists())

    def test_dry_run_deletes_nothing(self):
        old = self.make_job(Job.Status.FAILED, finished_days_ago=30)
        call_command("cleanup", "--dry-run", verbosity=0)
        self.assertTrue(Job.objects.filter(pk=old.pk).exists())
        self.assertTrue((Path(self.media) / "jobs" / str(old.pk) / "result.mp4").exists())

    def test_an_orphan_folder_is_cleaned(self):
        orphan = Path(self.media) / "jobs" / "00000000-0000-0000-0000-000000000000"
        orphan.mkdir(parents=True)
        (orphan / "junk.bin").write_bytes(b"x")
        call_command("cleanup", verbosity=0)
        self.assertFalse(orphan.exists())


class HealthTests(TestCase):
    def setUp(self):
        health._probe.update(at=0.0, ok=None, reason="")

    def test_health_answers_without_a_token_or_the_engine(self):
        with mock.patch.object(engine, "validate_cfg", side_effect=AssertionError("health must not probe the engine")):
            r = APIClient().get("/api/health/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "ok")

    def test_ready_reports_the_engine_and_the_database(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            r = APIClient().get("/api/ready/")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertTrue(body["database"]["ok"])
        self.assertTrue(body["engine"]["ok"])

    def test_ready_is_503_with_the_reason_when_the_engine_is_missing(self):
        with mock.patch.object(engine, "validate_cfg", side_effect=engine.EngineUnavailable("no ffmpeg here")):
            r = APIClient().get("/api/ready/")
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["engine"]["reason"], "no ffmpeg here")


class ChecklistTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("alice", password=PASSWORD)
        token = Token.objects.create(user=self.user)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION="Token " + token.key)

    def test_a_bad_host_is_refused(self):
        r = APIClient().get("/api/health/", HTTP_HOST="evil.example")
        self.assertEqual(r.status_code, 400)

    @override_settings(CORS_ALLOWED_ORIGINS=["https://app.example"])
    def test_cors_is_open_only_for_configured_origins(self):
        allowed = self.client.get("/api/projects/", HTTP_ORIGIN="https://app.example")
        self.assertEqual(allowed["Access-Control-Allow-Origin"], "https://app.example")
        other = self.client.get("/api/projects/", HTTP_ORIGIN="https://evil.example")
        self.assertNotIn("Access-Control-Allow-Origin", other)

    def test_every_response_carries_a_request_id(self):
        r = self.client.get("/api/projects/", HTTP_X_REQUEST_ID="abc123")
        self.assertEqual(r["X-Request-ID"], "abc123")
        generated = self.client.get("/api/projects/")
        self.assertEqual(len(generated["X-Request-ID"]), 32)

    def test_the_log_formatter_writes_one_json_object(self):
        import logging

        from config.logs import JsonFormatter

        record = logging.LogRecord("mantegle.request", logging.INFO, __file__, 1, "request", None, None)
        record.fields = {"event": "request", "status": 200}
        line = JsonFormatter().format(record)
        payload = json.loads(line)
        self.assertEqual(payload["event"], "request")
        self.assertEqual(payload["status"], 200)
        self.assertEqual(payload["message"], "request")
        self.assertNotIn("\n", line)

    def test_the_login_endpoint_is_rate_limited(self):
        from rest_framework.throttling import ScopedRateThrottle

        # SimpleRateThrottle binds THROTTLE_RATES to the settings dict at import, so the class attribute is what to change.
        with mock.patch.object(ScopedRateThrottle, "THROTTLE_RATES", {"user": "600/min", "anon": "60/min", "auth": "2/min"}):
            cache.clear()
            anonymous = APIClient()
            codes = [
                anonymous.post("/api/auth/login/", {"username": "alice", "password": "wrong"}, format="json").status_code
                for _ in range(4)
            ]
            self.assertIn(429, codes, codes)
            cache.clear()

    def test_the_server_refuses_to_start_without_a_secret_in_production(self):
        root = Path(__file__).resolve().parent
        env = {k: v for k, v in os.environ.items() if k != "DJANGO_SECRET_KEY"}
        env.update(DJANGO_DEBUG="0", PYTHONPATH=str(root))
        result = subprocess.run(
            [sys.executable, "-c", "import config.settings"],
            capture_output=True,
            text=True,
            env=env,
            cwd=str(root),
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("DJANGO_SECRET_KEY", result.stderr)
