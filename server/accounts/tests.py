"""Accounts API tests (P45A): register, log in, me, and what a token is required for."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

User = get_user_model()
PASSWORD = "Mantegle-2026-pass"


class AccountsApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_register_creates_the_user_and_returns_a_token(self):
        r = self.client.post(
            "/api/auth/register/",
            {"username": "ahmed", "password": PASSWORD, "email": "ahmed@example.com"},
            format="json",
        )
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(r.data["username"], "ahmed")
        self.assertEqual(r.data["email"], "ahmed@example.com")
        self.assertEqual(len(r.data["token"]), 40)
        user = User.objects.get(username="ahmed")
        self.assertTrue(user.check_password(PASSWORD))
        self.assertEqual(Token.objects.get(user=user).key, r.data["token"])

    def test_register_refuses_a_taken_username(self):
        User.objects.create_user("ahmed", password=PASSWORD)
        r = self.client.post("/api/auth/register/", {"username": "ahmed", "password": PASSWORD}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("username", r.data)

    def test_register_refuses_a_weak_password(self):
        r = self.client.post("/api/auth/register/", {"username": "weak", "password": "123"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(User.objects.filter(username="weak").exists())

    def test_login_returns_the_same_token_every_time(self):
        User.objects.create_user("ahmed", password=PASSWORD)
        first = self.client.post("/api/auth/login/", {"username": "ahmed", "password": PASSWORD}, format="json")
        second = self.client.post("/api/auth/login/", {"username": "ahmed", "password": PASSWORD}, format="json")
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(first.data["token"], second.data["token"])

    def test_login_refuses_a_wrong_password(self):
        User.objects.create_user("ahmed", password=PASSWORD)
        r = self.client.post("/api/auth/login/", {"username": "ahmed", "password": "not-it"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertNotIn("token", r.data)

    def test_me_needs_a_token(self):
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)

    def test_me_returns_the_user_and_never_the_token(self):
        user = User.objects.create_user("ahmed", password=PASSWORD)
        token = Token.objects.create(user=user)
        self.client.credentials(HTTP_AUTHORIZATION="Token " + token.key)
        r = self.client.get("/api/auth/me/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["username"], "ahmed")
        self.assertEqual(r.data["projects"], 0)
        self.assertNotIn("token", r.data)
