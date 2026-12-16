"""The committed OpenAPI schema must match what the code generates (P45A).

`python manage.py spectacular --file openapi.yaml` writes it; this test fails when a route changes and the file is not
regenerated, so the schema in the repo is never a stale promise.
"""
from pathlib import Path

import yaml
from django.test import TestCase
from drf_spectacular.generators import SchemaGenerator

SCHEMA_FILE = Path(__file__).resolve().parent / "openapi.yaml"


class OpenApiSchemaTests(TestCase):
    def test_the_committed_schema_matches_the_code(self):
        self.assertTrue(SCHEMA_FILE.exists(), "run: python manage.py spectacular --file openapi.yaml")
        committed = yaml.safe_load(SCHEMA_FILE.read_text(encoding="utf-8"))
        generated = SchemaGenerator().get_schema(request=None, public=True)
        self.assertEqual(committed, generated)

    def test_the_schema_lists_every_endpoint_of_this_part(self):
        committed = yaml.safe_load(SCHEMA_FILE.read_text(encoding="utf-8"))
        paths = committed["paths"]
        for route in [
            "/api/auth/register/",
            "/api/auth/login/",
            "/api/auth/me/",
            "/api/projects/",
            "/api/projects/{id}/",
            "/api/projects/{project_id}/assets/",
            "/api/assets/{id}/",
            "/api/assets/{id}/chunks/",
            "/api/assets/{id}/complete/",
            "/api/assets/{id}/download/",
        ]:
            self.assertIn(route, paths)
