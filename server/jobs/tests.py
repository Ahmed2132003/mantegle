"""Jobs API and worker tests (P45B).

The worker is exercised through a real child process, but a script written by the test instead of the engine, so the
timeout, cancel and progress machinery is proven without a real render. The engine's own validation call is patched.
"""
import json
import os
import shutil
import sys
import tempfile
import textwrap
import time
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from projects.models import Project

from . import engine, worker
from .models import Job

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"

GOOD_CFG = {"schema_version": 1, "canvas": [1080, 1920], "texts": [{"text": "مرحبا"}]}

FAKE_RUNNER = textwrap.dedent(
    """
    import argparse, json, sys, time
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--kind", default="render")
    args = parser.parse_args()
    mode = open(args.job, encoding="utf-8").read()
    for pct in (0.25, 0.5, 0.75):
        print(json.dumps({"progress": pct, "message": "working"}), flush=True)
        time.sleep(0.01)
    if "SLOW" in mode:
        time.sleep(30)
    if "FAIL" in mode:
        print(json.dumps({"error": "the fake engine refused"}), flush=True)
        sys.exit(1)
    open(args.out, "w", encoding="utf-8").write("result bytes")
    print(json.dumps({"result": args.out}), flush=True)
    """
)


class JobApiTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p45b-media-")
        self.runner = Path(tempfile.mkdtemp(prefix="p45b-runner-")) / "fake_runner.py"
        self.runner.write_text(FAKE_RUNNER, encoding="utf-8")
        self.override = override_settings(
            MEDIA_ROOT=self.media,
            JOB_RUNNER=[sys.executable, str(self.runner)],
            JOB_TIMEOUT_SECONDS=60,
        )
        self.override.enable()
        self.alice = User.objects.create_user("alice", password=PASSWORD)
        self.bob = User.objects.create_user("bob", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.alice)
        self.project = Project.objects.create(owner=self.alice, name="p")

    def tearDown(self):
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)
        shutil.rmtree(self.runner.parent, ignore_errors=True)

    def submit(self, cfg=None, **extra):
        body = {"kind": "render", "cfg": cfg if cfg is not None else GOOD_CFG, **extra}
        return self.client.post("/api/projects/%s/jobs/" % self.project.pk, body, format="json")

    # ---- submit ----------------------------------------------------------------------------------------------------
    def test_the_same_client_key_does_not_make_a_second_job(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            first = self.submit(client_key="phone-abc")
            second = self.submit(client_key="phone-abc")
        self.assertEqual(202, first.status_code, first.data)
        self.assertEqual(202, second.status_code, second.data)
        self.assertEqual(first.data["id"], second.data["id"])
        self.assertEqual(1, Job.objects.count())

    def test_different_client_keys_are_different_jobs(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            first = self.submit(client_key="phone-abc")
            second = self.submit(client_key="phone-def")
        self.assertNotEqual(first.data["id"], second.data["id"])
        self.assertEqual(2, Job.objects.count())

    def test_a_resubmit_of_a_finished_job_answers_with_that_job(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            first = self.submit(client_key="phone-abc")
        Job.objects.filter(pk=first.data["id"]).update(status=Job.Status.DONE)
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            again = self.submit(client_key="phone-abc")
        self.assertEqual(Job.Status.DONE, again.data["status"])
        self.assertEqual(1, Job.objects.count())

    def test_a_cfg_without_an_output_is_validated_with_one_and_stored_without(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]) as validate:
            r = self.submit(cfg={"template": 1, "canvas": [1080, 1920], "video": "clip.mp4"})
        self.assertEqual(202, r.status_code, r.data)
        self.assertIn("output", validate.call_args[0][0])
        self.assertNotIn("output", Job.objects.first().cfg)

    def test_the_job_detail_carries_the_cfg_but_the_list_does_not(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            created = self.submit()
        detail = self.client.get("/api/jobs/%s/" % created.data["id"])
        self.assertEqual(200, detail.status_code)
        self.assertEqual(GOOD_CFG, detail.data["cfg"])
        listing = self.client.get("/api/jobs/")
        self.assertEqual(200, listing.status_code)
        self.assertNotIn("cfg", listing.data[0])

    def test_a_valid_job_is_queued(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            r = self.submit()
        self.assertEqual(r.status_code, 202, r.data)
        self.assertEqual(r.data["status"], "queued")
        self.assertEqual(Job.objects.count(), 1)
        self.assertIsNone(r.data["download_url"])

    def test_an_invalid_job_is_refused_with_the_engine_issues(self):
        issues = [{"path": "canvas", "code": "WRONG_TYPE", "message": "canvas must be a list", "severity": "error"}]
        with mock.patch.object(engine, "validate_cfg", return_value=issues):
            r = self.submit()
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.data["cfg"][0]["path"], "canvas")
        self.assertEqual(Job.objects.count(), 0)

    def test_warnings_do_not_block_a_job(self):
        issues = [{"path": "", "code": "OLD_SCHEMA", "message": "older schema", "severity": "warning"}]
        with mock.patch.object(engine, "validate_cfg", return_value=issues):
            self.assertEqual(self.submit().status_code, 202)

    def test_no_engine_means_503_and_no_job(self):
        with mock.patch.object(engine, "validate_cfg", side_effect=engine.EngineUnavailable("no mt here")):
            r = self.submit()
        self.assertEqual(r.status_code, 503)
        self.assertIn("no mt here", r.data["reason"])
        self.assertEqual(Job.objects.count(), 0)

    def test_another_users_project_cannot_take_a_job(self):
        stranger = APIClient()
        stranger.force_authenticate(self.bob)
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            r = stranger.post("/api/projects/%s/jobs/" % self.project.pk, {"kind": "render", "cfg": GOOD_CFG}, format="json")
        self.assertEqual(r.status_code, 404)

    # ---- the worker ------------------------------------------------------------------------------------------------
    def test_the_worker_runs_a_job_to_done_and_the_result_downloads(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit().data["id"]
        job = worker.run_once()
        self.assertEqual(str(job.id), job_id)
        self.assertEqual(job.status, Job.Status.DONE)
        self.assertEqual(job.progress, 1.0)

        detail = self.client.get("/api/jobs/%s/" % job_id)
        self.assertEqual(detail.data["status"], "done")
        self.assertTrue(detail.data["download_url"])
        response = self.client.get("/api/jobs/%s/download/" % job_id)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"result bytes")

    def test_progress_reaches_the_job_record(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            self.submit()
        seen = []
        original = Job.save

        def spy(self, *args, **kwargs):
            seen.append(self.progress)
            return original(self, *args, **kwargs)

        with mock.patch.object(Job, "save", spy):
            worker.run_once()
        self.assertTrue(any(0 < p < 1 for p in seen), seen)

    def test_a_failing_engine_fails_the_job_with_its_message(self):
        cfg = dict(GOOD_CFG, marker="FAIL")
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit(cfg).data["id"]
        worker.run_once()
        job = Job.objects.get(pk=job_id)
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("the fake engine refused", job.error)
        self.assertEqual(self.client.get("/api/jobs/%s/download/" % job_id).status_code, 409)

    def test_a_job_that_runs_too_long_times_out(self):
        cfg = dict(GOOD_CFG, marker="SLOW")
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit(cfg, timeout_seconds=1).data["id"]
        started = time.monotonic()
        worker.run_once()
        self.assertLess(time.monotonic() - started, 20, "the timeout must kill the child, not wait for it")
        job = Job.objects.get(pk=job_id)
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("timed out after 1 seconds", job.error)

    def test_cancelling_a_queued_job_is_immediate(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit().data["id"]
        r = self.client.post("/api/jobs/%s/cancel/" % job_id)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["status"], "canceled")
        self.assertIsNone(worker.run_once())  # nothing left to claim

    def test_a_finished_job_cannot_be_cancelled(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit().data["id"]
        worker.run_once()
        self.assertEqual(self.client.post("/api/jobs/%s/cancel/" % job_id).status_code, 409)

    def test_jobs_are_private_to_their_owner(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            job_id = self.submit().data["id"]
        stranger = APIClient()
        stranger.force_authenticate(self.bob)
        self.assertEqual(stranger.get("/api/jobs/%s/" % job_id).status_code, 404)
        self.assertEqual(stranger.post("/api/jobs/%s/cancel/" % job_id).status_code, 404)
        self.assertEqual(stranger.get("/api/jobs/%s/download/" % job_id).status_code, 404)
        self.assertEqual(stranger.get("/api/jobs/").data, [])

    def test_two_workers_never_claim_the_same_job(self):
        with mock.patch.object(engine, "validate_cfg", return_value=[]):
            self.submit()
        first = worker.claim_next()
        second = worker.claim_next()
        self.assertIsNotNone(first)
        self.assertIsNone(second)


class JobCancelWhileRunningTests(TransactionTestCase):
    """Cancelling a running job needs a real second connection: the worker runs in a thread and must see the job the
    request wrote, which a TestCase transaction would hide."""

    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p45b-media-")
        self.runner = Path(tempfile.mkdtemp(prefix="p45b-runner-")) / "fake_runner.py"
        self.runner.write_text(FAKE_RUNNER, encoding="utf-8")
        self.override = override_settings(
            MEDIA_ROOT=self.media,
            JOB_RUNNER=[sys.executable, str(self.runner)],
            JOB_TIMEOUT_SECONDS=60,
        )
        self.override.enable()
        self.alice = User.objects.create_user("alice", password=PASSWORD)
        self.project = Project.objects.create(owner=self.alice, name="p")
        self.client = APIClient()
        self.client.force_authenticate(self.alice)

    def tearDown(self):
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)
        shutil.rmtree(self.runner.parent, ignore_errors=True)

    def test_cancelling_a_running_job_stops_the_child(self):
        import threading

        job = Job.objects.create(
            owner=self.alice, project=self.project, kind=Job.Kind.RENDER,
            cfg=dict(GOOD_CFG, marker="SLOW"), timeout_seconds=60,
        )
        thread = threading.Thread(target=worker.run_once)
        thread.start()
        for _ in range(200):
            if Job.objects.get(pk=job.pk).status == Job.Status.RUNNING:
                break
            time.sleep(0.05)
        self.assertEqual(Job.objects.get(pk=job.pk).status, Job.Status.RUNNING)

        self.assertEqual(self.client.post("/api/jobs/%s/cancel/" % job.pk).status_code, 200)
        thread.join(timeout=30)
        self.assertFalse(thread.is_alive(), "the worker must notice the cancel and stop the child")
        self.assertEqual(Job.objects.get(pk=job.pk).status, Job.Status.CANCELED)
