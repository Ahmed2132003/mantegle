"""P48A: the template catalogue, the project's asset list, and what the app needs to resume an upload."""
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

import catalog
from assets.models import Asset
from jobs import engine
from projects.models import Project

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"


class TemplateCatalogTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_the_catalogue_comes_from_the_engine(self):
        templates = [{"id": 4, "name": "Template 3", "desc": "9:16", "coming_soon": False}]
        with mock.patch.object(catalog, "_engine_json", return_value=templates):
            r = self.client.get("/api/templates/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data, templates)

    def test_a_manifest_is_served_as_the_engine_returned_it(self):
        manifest = {"version": 1, "fields": [{"key": "headline", "type": "text", "label": "Headline"}]}
        with mock.patch.object(catalog, "_engine_json", return_value=manifest):
            r = self.client.get("/api/templates/5/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), manifest)

    def test_an_unknown_template_is_a_404(self):
        with mock.patch.object(
            catalog, "_engine_json", side_effect=engine.EngineUnavailable("MANIFEST_UNKNOWN_TEMPLATE: no manifest")
        ):
            r = self.client.get("/api/templates/99/")
        self.assertEqual(r.status_code, 404)
        self.assertIn("no manifest", r.data["detail"])

    def test_no_engine_is_a_503_not_an_empty_catalogue(self):
        with mock.patch.object(catalog, "_engine_json", side_effect=engine.EngineUnavailable("no mt here")):
            r = self.client.get("/api/templates/")
        self.assertEqual(r.status_code, 503)
        self.assertIn("no mt here", r.data["reason"])

    def test_the_catalogue_needs_a_token(self):
        self.assertEqual(APIClient().get("/api/templates/").status_code, 401)


class AssetRegistryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.other = User.objects.create_user("bob", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.project = Project.objects.create(owner=self.user, name="p")
        self.theirs = Project.objects.create(owner=self.other, name="theirs")

    def test_the_list_shows_the_projects_assets_with_their_upload_state(self):
        done = Asset.objects.create(
            owner=self.user, project=self.project, name="a.mp4", size=100, sha256="a" * 64,
            status=Asset.Status.READY, received=100,
        )
        partial = Asset.objects.create(owner=self.user, project=self.project, name="b.mp4", size=200, sha256="b" * 64,
                                       received=64)
        r = self.client.get("/api/projects/%s/assets/" % self.project.pk)
        self.assertEqual(r.status_code, 200)
        by_id = {item["id"]: item for item in r.data}
        self.assertEqual(by_id[str(done.id)]["status"], "ready")
        self.assertEqual(by_id[str(partial.id)]["received"], 64)  # the resume point the app needs
        self.assertIn("/chunks/", by_id[str(partial.id)]["upload_url"])

    def test_another_users_project_lists_nothing(self):
        self.assertEqual(self.client.get("/api/projects/%s/assets/" % self.theirs.pk).status_code, 404)

    def test_the_list_needs_a_token(self):
        self.assertEqual(APIClient().get("/api/projects/%s/assets/" % self.project.pk).status_code, 401)
