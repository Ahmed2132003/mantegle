"""Assets API tests (P45A): chunked upload, resume, checksum, limits and owner scoping.

The bytes live under MEDIA_ROOT, which each test points at a temporary directory.
"""
import hashlib
import shutil
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from projects.models import Project

from . import storage
from .models import Asset

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"
PAYLOAD = bytes(range(256)) * 40  # 10 240 bytes, deliberately not a round chunk size
SHA = hashlib.sha256(PAYLOAD).hexdigest()


class AssetApiTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp(prefix="p45a-media-")
        self.override = override_settings(MEDIA_ROOT=self.media)
        self.override.enable()
        self.alice = User.objects.create_user("alice", password=PASSWORD)
        self.bob = User.objects.create_user("bob", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.alice)
        self.project = Project.objects.create(owner=self.alice, name="p")

    def tearDown(self):
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def initiate(self, payload=PAYLOAD, name="clip.mp4"):
        return self.client.post(
            "/api/projects/%s/assets/" % self.project.pk,
            {"name": name, "size": len(payload), "sha256": hashlib.sha256(payload).hexdigest()},
            format="json",
        )

    def put_chunk(self, asset_id, offset, data, client=None):
        return (client or self.client).put(
            "/api/assets/%s/chunks/?offset=%d" % (asset_id, offset),
            data=data,
            content_type="application/octet-stream",
        )

    def upload(self, payload=PAYLOAD):
        started = self.initiate(payload)
        self.assertEqual(started.status_code, 201, started.data)
        asset_id = started.data["id"]
        half = len(payload) // 2
        self.assertEqual(self.put_chunk(asset_id, 0, payload[:half]).status_code, 200)
        self.assertEqual(self.put_chunk(asset_id, half, payload[half:]).status_code, 200)
        return asset_id

    def test_chunked_upload_then_complete_then_download(self):
        asset_id = self.upload()
        done = self.client.post("/api/assets/%s/complete/" % asset_id)
        self.assertEqual(done.status_code, 200, done.data)
        self.assertEqual(done.data["status"], "ready")
        self.assertEqual(done.data["received"], len(PAYLOAD))

        response = self.client.get("/api/assets/%s/download/" % asset_id)
        self.assertEqual(response.status_code, 200)
        body = b"".join(response.streaming_content)
        self.assertEqual(body, PAYLOAD)
        self.assertEqual(hashlib.sha256(body).hexdigest(), SHA)
        self.assertIn("attachment", response["Content-Disposition"])

    def test_an_interrupted_upload_resumes_at_the_received_offset(self):
        asset_id = self.initiate().data["id"]
        first = len(PAYLOAD) // 3
        self.assertEqual(self.put_chunk(asset_id, 0, PAYLOAD[:first]).status_code, 200)

        # the client comes back later and asks where it got to
        state = self.client.get("/api/assets/%s/" % asset_id)
        self.assertEqual(state.status_code, 200)
        self.assertEqual(state.data["received"], first)
        self.assertEqual(state.data["status"], "uploading")

        self.assertEqual(self.put_chunk(asset_id, first, PAYLOAD[first:]).status_code, 200)
        self.assertEqual(self.client.post("/api/assets/%s/complete/" % asset_id).status_code, 200)

    def test_a_wrong_offset_is_a_conflict_that_reports_where_to_resume(self):
        asset_id = self.initiate().data["id"]
        self.assertEqual(self.put_chunk(asset_id, 0, PAYLOAD[:100]).status_code, 200)
        wrong = self.put_chunk(asset_id, 0, PAYLOAD[100:200])
        self.assertEqual(wrong.status_code, 409)
        self.assertEqual(wrong.data["received"], 100)

    def test_a_checksum_mismatch_never_becomes_ready(self):
        other = b"x" * 32
        started = self.client.post(
            "/api/projects/%s/assets/" % self.project.pk,
            {"name": "clip.mp4", "size": len(other), "sha256": hashlib.sha256(b"something else").hexdigest()},
            format="json",
        )
        asset_id = started.data["id"]
        self.assertEqual(self.put_chunk(asset_id, 0, other).status_code, 200)
        failed = self.client.post("/api/assets/%s/complete/" % asset_id)
        self.assertEqual(failed.status_code, 400)
        self.assertEqual(failed.data["detail"], "checksum mismatch")
        self.assertIn("expected", failed.data)
        self.assertIn("actual", failed.data)
        self.assertEqual(Asset.objects.get(pk=asset_id).status, Asset.Status.UPLOADING)
        self.assertEqual(self.client.get("/api/assets/%s/download/" % asset_id).status_code, 409)

    def test_complete_before_the_last_byte_is_a_bad_request(self):
        asset_id = self.initiate().data["id"]
        self.put_chunk(asset_id, 0, PAYLOAD[:10])
        early = self.client.post("/api/assets/%s/complete/" % asset_id)
        self.assertEqual(early.status_code, 400)
        self.assertEqual(early.data["expected"], len(PAYLOAD))
        self.assertEqual(early.data["actual"], 10)

    @override_settings(QUOTA_ASSET_BYTES=1024)
    def test_a_declared_size_over_the_limit_is_refused_before_any_byte(self):
        r = self.initiate(PAYLOAD)
        self.assertEqual(r.status_code, 413)
        self.assertEqual(r.data["limit_bytes"], 1024)
        self.assertEqual(Asset.objects.count(), 0)

    @override_settings(MAX_CHUNK_BYTES=512)
    def test_a_chunk_over_the_limit_is_refused(self):
        asset_id = self.initiate().data["id"]
        big = self.put_chunk(asset_id, 0, PAYLOAD[:600])
        self.assertEqual(big.status_code, 413)
        self.assertEqual(Asset.objects.get(pk=asset_id).received, 0)

    def test_a_chunk_cannot_pass_the_declared_size(self):
        asset_id = self.initiate().data["id"]
        self.assertEqual(self.put_chunk(asset_id, 0, PAYLOAD + b"extra").status_code, 400)

    def test_an_empty_chunk_is_refused(self):
        asset_id = self.initiate().data["id"]
        self.assertEqual(self.put_chunk(asset_id, 0, b"").status_code, 400)

    def test_another_users_asset_is_invisible(self):
        asset_id = self.upload()
        stranger = APIClient()
        stranger.force_authenticate(self.bob)
        self.assertEqual(stranger.get("/api/assets/%s/" % asset_id).status_code, 404)
        self.assertEqual(self.put_chunk(asset_id, 0, b"x", client=stranger).status_code, 404)
        self.assertEqual(stranger.post("/api/assets/%s/complete/" % asset_id).status_code, 404)
        self.assertEqual(stranger.get("/api/assets/%s/download/" % asset_id).status_code, 404)
        self.assertEqual(stranger.delete("/api/assets/%s/" % asset_id).status_code, 404)

    def test_another_users_project_cannot_receive_an_upload(self):
        stranger = APIClient()
        stranger.force_authenticate(self.bob)
        body = {"name": "clip.mp4", "size": 10, "sha256": SHA}
        self.assertEqual(self.client.post("/api/projects/%s/assets/" % self.project.pk, body, format="json").status_code, 201)
        self.assertEqual(
            stranger.post("/api/projects/%s/assets/" % self.project.pk, body, format="json").status_code, 404
        )

    def test_delete_removes_the_record_and_the_bytes(self):
        asset_id = self.upload()
        self.client.post("/api/assets/%s/complete/" % asset_id)
        stored = list(Path(self.media).rglob("source*"))
        self.assertEqual(len(stored), 1)
        self.assertEqual(self.client.delete("/api/assets/%s/" % asset_id).status_code, 204)
        self.assertFalse(Asset.objects.filter(pk=asset_id).exists())
        self.assertFalse(stored[0].exists())

    def test_a_file_name_cannot_escape_the_asset_directory(self):
        asset_id = self.initiate(name="../../evil.mp4").data["id"]
        self.put_chunk(asset_id, 0, PAYLOAD)
        self.client.post("/api/assets/%s/complete/" % asset_id)
        stored = storage.asset_path(Asset.objects.get(pk=asset_id)).resolve()
        self.assertTrue(str(stored).startswith(str(Path(self.media).resolve())))
        self.assertTrue(stored.exists())
