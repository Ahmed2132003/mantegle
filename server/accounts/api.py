"""Accounts API (P45A): register, log in, and who am I. Token auth, no sessions.

A client registers once, keeps the token, and sends `Authorization: Token <key>` on every other call. Everything outside
register and login requires it (see REST_FRAMEWORK in config/settings.py).
"""
from django.contrib.auth import authenticate, get_user_model
from django.contrib.auth.password_validation import validate_password
from django.urls import path
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.authtoken.models import Token
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

User = get_user_model()


class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    email = serializers.EmailField(required=False, allow_blank=True, default="")

    def validate_username(self, value):
        if User.objects.filter(username=value).exists():
            raise serializers.ValidationError("this username is taken")
        return value

    def validate(self, attrs):
        # Django's configured password validators: a weak password is refused here, not at login.
        validate_password(attrs["password"])
        return attrs

    def create(self, validated):
        return User.objects.create_user(
            username=validated["username"],
            email=validated.get("email", ""),
            password=validated["password"],
        )


class LoginSerializer(serializers.Serializer):
    username = serializers.CharField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)


class UserTokenSerializer(serializers.Serializer):
    """What register and login answer: the account and its token."""

    id = serializers.IntegerField(read_only=True)
    username = serializers.CharField(read_only=True)
    email = serializers.EmailField(read_only=True)
    token = serializers.CharField(read_only=True)


class MeSerializer(serializers.Serializer):
    id = serializers.IntegerField(read_only=True)
    username = serializers.CharField(read_only=True)
    email = serializers.EmailField(read_only=True)
    projects = serializers.IntegerField(read_only=True)


def _token_for(user):
    """The user's token, created on first use. One token per account, the same one on every login."""
    token, _created = Token.objects.get_or_create(user=user)
    return token.key


def _user_payload(user):
    return {"id": user.pk, "username": user.username, "email": user.email, "token": _token_for(user)}


class RegisterView(APIView):
    permission_classes = [AllowAny]
    # P46: register and login are the only open doors, so they are the ones that need a rate limit (by address, since the
    # caller has no token yet). A scoped throttle applies here; the default user throttle has no key for an anonymous call.
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "auth"

    @extend_schema(request=RegisterSerializer, responses={201: UserTokenSerializer}, tags=["accounts"])
    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        return Response(_user_payload(user), status=status.HTTP_201_CREATED)


class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "auth"

    @extend_schema(request=LoginSerializer, responses={200: UserTokenSerializer}, tags=["accounts"])
    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = authenticate(
            request,
            username=serializer.validated_data["username"],
            password=serializer.validated_data["password"],
        )
        if user is None:
            return Response({"detail": "wrong username or password"}, status=status.HTTP_400_BAD_REQUEST)
        return Response(_user_payload(user))


class MeView(APIView):
    @extend_schema(responses=MeSerializer, tags=["accounts"])
    def get(self, request):
        payload = _user_payload(request.user)
        payload.pop("token")  # the caller already has it; never echo a credential back
        payload["projects"] = request.user.projects.count()
        return Response(payload)


urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path("login/", LoginView.as_view(), name="login"),
    path("me/", MeView.as_view(), name="me"),
]
