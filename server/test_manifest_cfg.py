"""The manifest's half of cfg validation (P48B): pure field checks, and the check endpoint the app calls before upload.

The manifests under test are the repo's own files, so a manifest change that the server would reject shows up here.
"""
import json
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

import catalog
import manifest_cfg

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"
MANIFEST_DIR = Path(__file__).resolve().parents[1] / "manifests"


def manifest(name):
    return json.loads((MANIFEST_DIR / name).read_text(encoding="utf-8"))


class ManifestFieldTests(TestCase):
    def test_a_path_with_a_list_visits_every_item(self):
        found, value = manifest_cfg.walk({"captions": [{"srt": "a.srt"}, {"srt": "b.srt"}]}, "captions[].srt")
        self.assertTrue(found)
        self.assertEqual(value, "a.srt")

    def test_a_missing_path_is_not_an_error(self):
        self.assertEqual((False, None), manifest_cfg.walk({"video": "v.mp4"}, "captions[].srt"))

    def test_a_wrong_enum_value_is_refused(self):
        issues = manifest_cfg.issues(manifest("t3.json"), {"template": 3, "t3": {"frame_style": "diagonal"}})
        self.assertEqual(["UNKNOWN_OPTION"], [i["code"] for i in issues])
        self.assertEqual("frame_style", issues[0]["path"])

    def test_a_bad_colour_is_refused(self):
        issues = manifest_cfg.issues(manifest("t3.json"), {"template": 3, "t3": {"accent": "orange"}})
        self.assertEqual(["WRONG_TYPE"], [i["code"] for i in issues])

    def test_a_number_outside_its_range_is_refused(self):
        issues = manifest_cfg.issues(manifest("t3.json"), {"template": 3, "t3": {"frame_skew": 9}})
        self.assertEqual(["OUT_OF_RANGE"], [i["code"] for i in issues])

    def test_a_time_may_be_seconds_or_a_clock(self):
        for value in (90, 90.0, "1:30"):
            self.assertEqual([], manifest_cfg.issues(manifest("t3.json"), {"t3": {"panel": {"start": value}}}), value)
        issues = manifest_cfg.issues(manifest("t3.json"), {"t3": {"panel": {"start": "later"}}})
        self.assertEqual(["WRONG_TYPE"], [i["code"] for i in issues])

    def test_a_list_longer_than_its_maximum_is_refused(self):
        issues = manifest_cfg.issues(manifest("t3.json"), {"t3": {"roles": ["a", "b", "c", "d"]}})
        self.assertEqual(["OUT_OF_RANGE"], [i["code"] for i in issues])
        self.assertIn("items", issues[0]["message"])

    def test_an_unknown_field_is_only_a_warning(self):
        issues = manifest_cfg.issues(manifest("t1.json"), {"t1": {"made_up": 1}})
        self.assertEqual(["UNKNOWN_FIELD"], [i["code"] for i in issues])
        self.assertEqual("warning", issues[0]["severity"])

    def test_a_clean_cfg_has_no_issues(self):
        cfg = {"template": 3, "video": "v.mp4", "t3": {"frame_style": "straight", "accent": "#F56D1F", "roles": ["a"]}}
        self.assertEqual([], manifest_cfg.issues(manifest("t3.json"), cfg))

    def test_junk_in_the_template_key_is_refused_not_raised(self):
        issues = manifest_cfg.issues(manifest("t3.json"), {"t3": "not an object"})
        self.assertEqual(["WRONG_TYPE"], [i["code"] for i in issues])


class CheckEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("alice", password=PASSWORD)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def check(self, template_id=3, cfg=None):
        return self.client.post("/api/templates/%s/check/" % template_id, {"cfg": cfg or {}}, format="json")

    def test_the_manifest_issues_come_back_with_the_engine_issues(self):
        engine_issue = {"path": "video", "code": "MISSING_KEY", "message": "video is required", "severity": "error"}
        with mock.patch.object(catalog, "manifest_for", return_value=manifest("t3.json")), \
                mock.patch.object(catalog.engine, "validate_cfg", return_value=[engine_issue]):
            r = self.check(cfg={"template": 3, "t3": {"frame_style": "diagonal"}})
        self.assertEqual(200, r.status_code, r.data)
        self.assertFalse(r.data["ok"])
        self.assertTrue(r.data["engine_checked"])
        self.assertEqual({"UNKNOWN_OPTION", "MISSING_KEY"}, {i["code"] for i in r.data["issues"]})

    def test_a_clean_cfg_is_ok(self):
        with mock.patch.object(catalog, "manifest_for", return_value=manifest("t3.json")), \
                mock.patch.object(catalog.engine, "validate_cfg", return_value=[]):
            r = self.check(cfg={"template": 3, "t3": {"frame_style": "straight"}})
        self.assertEqual(200, r.status_code, r.data)
        self.assertTrue(r.data["ok"])

    def test_an_engine_that_cannot_answer_still_returns_the_manifest_issues(self):
        with mock.patch.object(catalog, "manifest_for", return_value=manifest("t3.json")), \
                mock.patch.object(catalog.engine, "validate_cfg",
                                  side_effect=catalog.engine.EngineUnavailable("no python")):
            r = self.check(cfg={"template": 3, "t3": {"frame_style": "diagonal"}})
        self.assertEqual(200, r.status_code, r.data)
        self.assertFalse(r.data["engine_checked"])
        self.assertFalse(r.data["ok"])

    def test_a_template_without_a_manifest_is_404(self):
        with mock.patch.object(catalog, "manifest_for", side_effect=LookupError("none")):
            r = self.check(template_id=4)
        self.assertEqual(404, r.status_code, r.data)

    def test_a_non_object_cfg_is_400(self):
        with mock.patch.object(catalog, "manifest_for", return_value=manifest("t3.json")):
            r = self.check(cfg=[1, 2])
        self.assertEqual(400, r.status_code, r.data)

    def test_the_endpoint_needs_a_signed_in_user(self):
        r = APIClient().post("/api/templates/3/check/", {"cfg": {}}, format="json")
        self.assertIn(r.status_code, (401, 403))
