"""Preview stills, the proxy with Range, and captions (P49A).

The engine is never run here: `preview._run_runner` is the one place a still or a proxy starts a child process, and the
tests replace it. What they do check is the part that would be wrong in production anyway: the cache key, the Range
response, who may read whose project, and what the captions endpoint accepts.
"""
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

import preview
from assets.models import Asset
from jobs.models import Job
from projects.models import Project

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


class PreviewTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p49a-media-")
        self.override = override_settings(MEDIA_ROOT=self.media, PREVIEW_TIMEOUT_SECONDS=30)
        self.override.enable()
        self.alice = User.objects.create_user("alice", password=PASSWORD)
        self.bob = User.objects.create_user("bob", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.alice)
        self.project = Project.objects.create(owner=self.alice, name="p")
        self.asset = Asset.objects.create(owner=self.alice, project=self.project, name="clip.mp4", size=10,
                                          sha256="a" * 64, received=10, status=Asset.Status.READY)
        (Path(self.media) / "assets").mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        self.override.disable()

    def still(self, t=0.5, cfg=None, project=None):
        return self.client.post("/api/projects/%s/preview/still/" % (project or self.project.pk),
                                {"cfg": cfg if cfg is not None else {"template": 1}, "t": t}, format="json")

    # ---- still ------------------------------------------------------------------------------------------------------
    def test_a_still_comes_back_as_a_png_and_is_cached(self):
        calls = []

        def fake(cfg, out, kind, timeout):
            calls.append((cfg, kind))
            Path(out).write_bytes(PNG)
            return True, ""

        with mock.patch.object(preview, "_run_runner", side_effect=fake):
            first = self.still(t=1.5)
            second = self.still(t=1.5)
            other = self.still(t=2.5)
        self.assertEqual(200, first.status_code)
        self.assertEqual("image/png", first["Content-Type"])
        self.assertEqual(PNG, first.content)
        self.assertEqual(PNG, second.content)
        self.assertEqual(200, other.status_code)
        self.assertEqual(2, len(calls), calls)
        self.assertEqual("still", calls[0][1])

    def test_a_still_the_engine_cannot_make_is_a_502_with_the_reason(self):
        with mock.patch.object(preview, "_run_runner", return_value=(False, "no video stream")):
            r = self.still()
        self.assertEqual(502, r.status_code, r.data)
        self.assertIn("no video stream", r.data["reason"])

    def test_a_still_needs_a_cfg_object(self):
        r = self.client.post("/api/projects/%s/preview/still/" % self.project.pk,
                             {"cfg": [1, 2], "t": 0.5}, format="json")
        self.assertEqual(400, r.status_code, r.data)

    def test_another_users_project_is_404(self):
        self.client.force_authenticate(self.bob)
        r = self.still()
        self.assertEqual(404, r.status_code, r.data)

    # ---- proxy ------------------------------------------------------------------------------------------------------
    def test_the_proxy_is_made_once_and_served_with_range(self):
        def fake(cfg, out, kind, timeout):
            Path(out).write_bytes(b"0123456789")
            return True, ""

        with mock.patch.object(preview, "_run_runner", side_effect=fake) as runner:
            first = self.client.post("/api/projects/%s/preview/proxy/" % self.project.pk,
                                     {"asset": str(self.asset.pk)}, format="json")
            second = self.client.post("/api/projects/%s/preview/proxy/" % self.project.pk,
                                      {"asset": str(self.asset.pk)}, format="json")
        self.assertEqual(200, first.status_code, first.data)
        self.assertEqual(first.data["url"], second.data["url"])
        self.assertEqual(1, runner.call_count)
        self.assertEqual("proxy", runner.call_args[0][2])

        whole = self.client.get(first.data["url"])
        self.assertEqual(200, whole.status_code)
        self.assertEqual(b"0123456789", b"".join(whole.streaming_content))

        part = self.client.get(first.data["url"], headers={"Range": "bytes=2-5"})
        self.assertEqual(206, part.status_code)
        self.assertEqual(b"2345", b"".join(part.streaming_content))
        self.assertEqual("bytes 2-5/10", part["Content-Range"])

        tail = self.client.get(first.data["url"], headers={"Range": "bytes=-3"})
        self.assertEqual(206, tail.status_code)
        self.assertEqual(b"789", b"".join(tail.streaming_content))

        beyond = self.client.get(first.data["url"], headers={"Range": "bytes=99-"})
        self.assertEqual(416, beyond.status_code)

    def test_a_proxy_of_an_unfinished_asset_is_refused(self):
        uploading = Asset.objects.create(owner=self.alice, project=self.project, name="half.mp4", size=10,
                                         sha256="b" * 64, received=4, status=Asset.Status.UPLOADING)
        r = self.client.post("/api/projects/%s/preview/proxy/" % self.project.pk,
                             {"asset": str(uploading.pk)}, format="json")
        self.assertEqual(409, r.status_code, r.data)

    def test_someone_elses_asset_is_404(self):
        self.client.force_authenticate(self.bob)
        r = self.client.post("/api/projects/%s/preview/proxy/" % self.project.pk,
                             {"asset": str(self.asset.pk)}, format="json")
        self.assertEqual(404, r.status_code, r.data)

    # ---- captions ---------------------------------------------------------------------------------------------------
    def test_captions_start_empty_and_come_back_as_saved(self):
        r = self.client.get("/api/projects/%s/captions/" % self.project.pk)
        self.assertEqual(200, r.status_code, r.data)
        self.assertEqual([], r.data["cues"])
        self.assertIsNone(r.data["updated_at"])

        cues = [{"start": 0.0, "end": 1.25, "text": " first line "}, {"start": 1.25, "end": 2.0, "text": "second"}]
        saved = self.client.put("/api/projects/%s/captions/" % self.project.pk,
                                {"cues": cues, "language": "ar"}, format="json")
        self.assertEqual(200, saved.status_code, saved.data)
        self.assertEqual("first line", saved.data["cues"][0]["text"])
        self.assertEqual("ar", saved.data["language"])
        self.assertIsNotNone(saved.data["updated_at"])

        again = self.client.get("/api/projects/%s/captions/" % self.project.pk)
        self.assertEqual(2, len(again.data["cues"]))
        self.project.refresh_from_db()
        self.assertEqual("ar", self.project.captions["language"])

    def test_a_cue_that_ends_before_it_starts_is_refused(self):
        r = self.client.put("/api/projects/%s/captions/" % self.project.pk,
                            {"cues": [{"start": 3, "end": 1, "text": "backwards"}]}, format="json")
        self.assertEqual(400, r.status_code, r.data)

    def test_a_cue_without_numbers_is_refused(self):
        r = self.client.put("/api/projects/%s/captions/" % self.project.pk,
                            {"cues": [{"start": "soon", "end": 1, "text": "x"}]}, format="json")
        self.assertEqual(400, r.status_code, r.data)

    def test_transcribe_queues_a_captions_job(self):
        r = self.client.post("/api/projects/%s/captions/transcribe/" % self.project.pk,
                             {"asset": str(self.asset.pk), "language": "ar", "model": "small"}, format="json")
        self.assertEqual(202, r.status_code, r.data)
        job = Job.objects.get(pk=r.data["job"])
        self.assertEqual(Job.Kind.TRANSCRIBE, job.kind)
        self.assertEqual("ar", job.cfg["language"])
        self.assertEqual("small", job.cfg["model"])
        self.assertTrue(job.cfg["asset"].endswith(str(self.asset.pk)) or str(self.asset.pk) in job.cfg["asset"])

    def test_an_unknown_model_is_refused(self):
        r = self.client.post("/api/projects/%s/captions/transcribe/" % self.project.pk,
                             {"asset": str(self.asset.pk), "model": "large-v3"}, format="json")
        self.assertEqual(400, r.status_code, r.data)

    def test_the_preview_endpoints_need_a_signed_in_user(self):
        anonymous = APIClient()
        for url in ("/api/projects/%s/preview/still/" % self.project.pk,
                    "/api/projects/%s/captions/" % self.project.pk):
            r = anonymous.get(url) if url.endswith("captions/") else anonymous.post(url, {}, format="json")
            self.assertIn(r.status_code, (401, 403), url)
