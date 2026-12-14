"""The .mtproj package and the sync endpoints (P51A).

The package is exercised on real files in a temporary directory: a round trip has to give back the same bytes, and a
package that lies about its checksum or tries to escape media/ has to be refused rather than half-imported.
"""
import io
import json
import tempfile
import zipfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

import package as mtpackage
from assets.models import Asset
from assets.storage import asset_path
from projects.models import Project

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"


class PackageTests(TestCase):
    def setUp(self):
        self.work = Path(tempfile.mkdtemp(prefix="p51a-"))
        self.media = self.work / "clip.mp4"
        self.media.write_bytes(b"video-bytes" * 100)

    def test_a_package_round_trips_with_its_media(self):
        target = self.work / "p.mtproj"
        mtpackage.build(target, "My project", 3, 3, {"template": 3, "canvas": [1080, 1920]}, [self.media])
        document, extracted = mtpackage.read(target, into=self.work / "out")
        self.assertEqual("My project", document["name"])
        self.assertEqual(3, document["version"])
        self.assertEqual({"template": 3, "canvas": [1080, 1920]}, document["cfg"])
        self.assertEqual(1, len(document["assets"]))
        self.assertEqual(self.media.read_bytes(), Path(extracted["clip.mp4"]).read_bytes())

    def test_a_package_from_a_newer_format_is_refused_with_a_readable_reason(self):
        target = self.work / "newer.mtproj"
        with zipfile.ZipFile(target, "w") as archive:
            archive.writestr("project.json", json.dumps({"format": "mtproj", "format_version": 99, "name": "x",
                                                         "assets": []}))
        with self.assertRaises(mtpackage.PackageError) as caught:
            mtpackage.read(target)
        self.assertEqual("PACKAGE_VERSION", caught.exception.code)
        self.assertIn("99", caught.exception.message)

    def test_a_package_whose_media_does_not_match_its_checksum_is_refused(self):
        target = self.work / "bad.mtproj"
        with zipfile.ZipFile(target, "w") as archive:
            archive.writestr("project.json", json.dumps({
                "format": "mtproj", "format_version": 1, "name": "x",
                "assets": [{"name": "a.mp4", "size": 3, "sha256": "0" * 64, "path": "media/a.mp4"}],
            }))
            archive.writestr("media/a.mp4", b"abc")
        with self.assertRaises(mtpackage.PackageError) as caught:
            mtpackage.read(target)
        self.assertEqual("PACKAGE_BAD_MEDIA", caught.exception.code)

    def test_a_media_path_outside_media_is_refused(self):
        target = self.work / "escape.mtproj"
        with zipfile.ZipFile(target, "w") as archive:
            archive.writestr("project.json", json.dumps({
                "format": "mtproj", "format_version": 1, "name": "x",
                "assets": [{"name": "a.mp4", "size": 3, "path": "../escape.mp4"}],
            }))
            archive.writestr("../escape.mp4", b"abc")
        with self.assertRaises(mtpackage.PackageError) as caught:
            mtpackage.read(target, into=self.work / "out")
        self.assertEqual("PACKAGE_BAD_PATH", caught.exception.code)

    def test_something_that_is_not_a_zip_is_refused(self):
        target = self.work / "nope.mtproj"
        target.write_bytes(b"not a zip at all")
        with self.assertRaises(mtpackage.PackageError) as caught:
            mtpackage.read(target)
        self.assertEqual("PACKAGE_UNREADABLE", caught.exception.code)


class SyncEndpointTests(TestCase):
    def setUp(self):
        self.media_root = tempfile.mkdtemp(prefix="p51a-media-")
        self.override = override_settings(MEDIA_ROOT=self.media_root)
        self.override.enable()
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.project = Project.objects.create(owner=self.user, name="From desktop", job={"template": 3})
        self.work = Path(tempfile.mkdtemp(prefix="p51a-files-"))
        self.clip = self.work / "clip.mp4"
        self.clip.write_bytes(b"media-bytes" * 50)
        self.asset = Asset.objects.create(owner=self.user, project=self.project, name="clip.mp4",
                                          size=self.clip.stat().st_size, sha256="a" * 64,
                                          received=self.clip.stat().st_size, status=Asset.Status.READY)
        target = asset_path(self.asset)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(self.clip.read_bytes())

    def tearDown(self):
        self.override.disable()

    def package_bytes(self, version=1, name="From desktop", cfg=None):
        target = self.work / ("p%s.mtproj" % version)
        mtpackage.build(target, name, version, 3, cfg or {"template": 3, "canvas": [1080, 1920]}, [self.clip])
        return target.read_bytes()

    def upload(self, url, version=1, **extra):
        return self.client.post(url, {
            "base_version": version,
            "package": SimpleUploadedFile("p.mtproj", self.package_bytes(version), content_type="application/zip"),
            **extra,
        }, format="multipart")

    def test_exporting_a_project_gives_a_package_with_its_media(self):
        r = self.client.get("/api/projects/%s/package/" % self.project.pk)
        self.assertEqual(200, r.status_code, r.content[:200])
        self.assertEqual("application/zip", r["Content-Type"])
        target = self.work / "exported.mtproj"
        target.write_bytes(r.content)
        document, extracted = mtpackage.read(target, into=self.work / "out")
        self.assertEqual("From desktop", document["name"])
        self.assertEqual(1, document["version"])
        self.assertEqual(self.clip.read_bytes(), Path(extracted["clip.mp4"]).read_bytes())

    def test_importing_a_package_creates_a_project_with_its_media(self):
        r = self.upload("/api/projects/import/")
        self.assertEqual(201, r.status_code, r.data)
        created = Project.objects.get(pk=r.data["id"])
        self.assertEqual("From desktop", created.name)
        self.assertEqual({"template": 3, "canvas": [1080, 1920]}, created.job)
        self.assertEqual(1, created.assets.count())
        self.assertEqual(self.clip.read_bytes(), Path(asset_path(created.assets.first())).read_bytes())

    def test_a_sync_from_the_current_version_bumps_it(self):
        r = self.upload("/api/projects/%s/sync/" % self.project.pk, version=1)
        self.assertEqual(200, r.status_code, r.data)
        self.assertFalse(r.data["conflict"])
        self.assertEqual(2, r.data["project"]["version"])
        self.project.refresh_from_db()
        self.assertEqual(2, self.project.version)
        self.assertEqual({"template": 3, "canvas": [1080, 1920]}, self.project.job)

    def test_a_sync_from_an_old_version_keeps_both_copies(self):
        self.project.version = 4
        self.project.job = {"template": 3, "canvas": [720, 1280]}
        self.project.save(update_fields=["version", "job"])
        before = Project.objects.count()
        r = self.upload("/api/projects/%s/sync/" % self.project.pk, version=2, name="From phone")
        self.assertEqual(409, r.status_code, r.data)
        self.assertTrue(r.data["conflict"])
        self.assertEqual(4, r.data["server_version"])
        self.assertEqual(before + 1, Project.objects.count(), "the incoming work is kept as its own project")
        self.project.refresh_from_db()
        self.assertEqual(4, self.project.version, "the server copy is untouched")
        self.assertEqual({"template": 3, "canvas": [720, 1280]}, self.project.job)
        copy = Project.objects.get(pk=r.data["copy"]["id"])
        self.assertIn("from version 2", copy.name)
        self.assertEqual({"template": 3, "canvas": [1080, 1920]}, copy.job)

    def test_a_sync_without_a_package_is_refused(self):
        r = self.client.post("/api/projects/%s/sync/" % self.project.pk, {"base_version": 1}, format="multipart")
        self.assertEqual(400, r.status_code, r.data)

    def test_another_users_project_cannot_be_exported_or_synced(self):
        other = User.objects.create_user("bob", password=PASSWORD)
        self.client.force_authenticate(other)
        self.assertEqual(404, self.client.get("/api/projects/%s/package/" % self.project.pk).status_code)
        self.assertEqual(404, self.upload("/api/projects/%s/sync/" % self.project.pk).status_code)
