"""Projects API tests (P45A): CRUD, and owner scoping on every verb."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from .models import Project

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"


class ProjectApiTests(TestCase):
    def setUp(self):
        self.alice = User.objects.create_user("alice", password=PASSWORD)
        self.bob = User.objects.create_user("bob", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.alice)

    def test_create_read_update_delete(self):
        created = self.client.post("/api/projects/", {"name": "first"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        pid = created.data["id"]
        self.assertEqual(Project.objects.get(pk=pid).owner, self.alice)

        read = self.client.get("/api/projects/%s/" % pid)
        self.assertEqual(read.status_code, 200)
        self.assertEqual(read.data["name"], "first")

        patched = self.client.patch("/api/projects/%s/" % pid, {"name": "renamed"}, format="json")
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(patched.data["name"], "renamed")

        self.assertEqual(self.client.delete("/api/projects/%s/" % pid).status_code, 204)
        self.assertFalse(Project.objects.filter(pk=pid).exists())

    def test_the_list_only_shows_my_projects(self):
        Project.objects.create(owner=self.alice, name="mine")
        Project.objects.create(owner=self.bob, name="his")
        r = self.client.get("/api/projects/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual([p["name"] for p in r.data], ["mine"])

    def test_another_users_project_is_not_found_on_every_verb(self):
        theirs = Project.objects.create(owner=self.bob, name="his")
        url = "/api/projects/%s/" % theirs.pk
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.patch(url, {"name": "stolen"}, format="json").status_code, 404)
        self.assertEqual(self.client.put(url, {"name": "stolen"}, format="json").status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 404)
        theirs.refresh_from_db()
        self.assertEqual(theirs.name, "his")

    def test_a_job_must_be_an_object(self):
        r = self.client.post("/api/projects/", {"name": "bad", "job": "not-an-object"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("job", r.data)

    def test_a_job_round_trips_unchanged(self):
        job = {"schema_version": 1, "canvas": [1080, 1920], "texts": [{"text": "مرحبا"}]}
        created = self.client.post("/api/projects/", {"name": "with job", "job": job}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        read = self.client.get("/api/projects/%s/" % created.data["id"])
        self.assertEqual(read.data["job"], job)

    def test_no_token_means_no_access(self):
        anonymous = APIClient()
        self.assertEqual(anonymous.get("/api/projects/").status_code, 401)
        self.assertEqual(anonymous.post("/api/projects/", {"name": "x"}, format="json").status_code, 401)
