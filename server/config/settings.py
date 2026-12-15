"""Settings for the Mantegle render server (P45A).

Everything that differs between machines comes from the environment, so no secret and no local path is committed:

    DJANGO_SECRET_KEY     required when DJANGO_DEBUG=0; a fixed development key is used otherwise
    DJANGO_DEBUG          1 (default) or 0
    DJANGO_ALLOWED_HOSTS  comma separated, default "127.0.0.1,localhost"
    DJANGO_DB_PATH        sqlite file, default server/db.sqlite3
    DJANGO_MEDIA_ROOT     where uploaded assets and job results are stored, default server/media
    DJANGO_CORS_ORIGINS   comma separated origins allowed to call the API from a browser, default none
    DJANGO_SECURE_COOKIES 1 to mark cookies secure and trust the proxy's https header (set it in production)
    DJANGO_ENGINE_PYTHON  interpreter that can import the engine, default the one running the server
    JOB_TIMEOUT_SECONDS   default per-job timeout, default 1800
    QUOTA_ASSET_BYTES     largest single asset, default 2 GiB
    QUOTA_USER_BYTES      total asset bytes per account, default 20 GiB
    QUOTA_JOBS_PER_DAY    jobs per account per 24 hours, default 100
    QUOTA_JOBS_RUNNING    queued or running jobs per account, default 2
    JOB_MAX_TIMEOUT_SECONDS  the largest timeout a submitted job may ask for, default 7200
    RETENTION_DAYS        how long finished jobs and dead uploads are kept, default 7
    MAX_CHUNK_BYTES       largest body of one chunk PUT, default 8 MiB

The engine package (`mt/`) is imported from the repository root. That is the whole P11 dependency: a project's job is
validated with `mt.engine.schema.validate_job` before it is stored.
"""
import os
import sys
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent          # server/
REPO_ROOT = BASE_DIR.parent                                # the repository root, which holds mt/
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def _env(name, default=None):
    value = os.environ.get(name)
    return default if value is None or value == "" else value


def _positive_int(name, default):
    raw = _env(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ImproperlyConfigured("%s must be an integer, got %r" % (name, raw)) from exc
    if value <= 0:
        raise ImproperlyConfigured("%s must be positive, got %d" % (name, value))
    return value


DEBUG = _env("DJANGO_DEBUG", "1") == "1"

SECRET_KEY = _env("DJANGO_SECRET_KEY")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY must be set when DJANGO_DEBUG=0")
    SECRET_KEY = "dev-insecure-key-only-for-local-development"

ALLOWED_HOSTS = [h.strip() for h in _env("DJANGO_ALLOWED_HOSTS", "127.0.0.1,localhost").split(",") if h.strip()]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "rest_framework.authtoken",
    "drf_spectacular",
    "corsheaders",
    "accounts",
    "projects",
    "assets",
    "jobs",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "config.logs.RequestIdMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(Path(_env("DJANGO_DB_PATH", str(BASE_DIR / "db.sqlite3")))),
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True
STATIC_URL = "static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

MEDIA_ROOT = Path(_env("DJANGO_MEDIA_ROOT", str(BASE_DIR / "media")))
MAX_CHUNK_BYTES = _positive_int("MAX_CHUNK_BYTES", 8 * 1024 ** 2)

# P45B: how the worker runs the engine. ENGINE_PYTHON is the interpreter that has the engine's packages (his Windows venv);
# JOB_RUNNER is the argv prefix, kept configurable so the tests can point it at their own script instead of a real render.
ENGINE_PYTHON = _env("DJANGO_ENGINE_PYTHON", sys.executable)
JOB_TIMEOUT_SECONDS = _positive_int("JOB_TIMEOUT_SECONDS", 1800)
JOB_RUNNER = [ENGINE_PYTHON, str(BASE_DIR / "jobs" / "engine_runner.py")]
# A submitted job may ask for less than this, never more, and its cfg may not exceed this many bytes of JSON.
JOB_MAX_TIMEOUT_SECONDS = _positive_int("JOB_MAX_TIMEOUT_SECONDS", 7200)
JOB_MAX_CFG_BYTES = _positive_int("JOB_MAX_CFG_BYTES", 2 * 1024 * 1024)
# P49A: how long one preview still or proxy may take, and how long a caption job may run (Whisper is slow on CPU).
PREVIEW_TIMEOUT_SECONDS = _positive_int("PREVIEW_TIMEOUT_SECONDS", 120)
CAPTIONS_TIMEOUT_SECONDS = _positive_int("CAPTIONS_TIMEOUT_SECONDS", 3600)

# ---- P46: quotas, limits, retention ---------------------------------------------------------------------------------
# Per account. 0 means "no limit" for the two counters that a small deployment may not want.
QUOTA_ASSET_BYTES = _positive_int("QUOTA_ASSET_BYTES", 2 * 1024 ** 3)          # one file
QUOTA_USER_BYTES = _positive_int("QUOTA_USER_BYTES", 20 * 1024 ** 3)           # all of a user's assets
QUOTA_JOBS_PER_DAY = _positive_int("QUOTA_JOBS_PER_DAY", 100)
QUOTA_JOBS_RUNNING = _positive_int("QUOTA_JOBS_RUNNING", 2)                    # at the same time
RETENTION_DAYS = _positive_int("RETENTION_DAYS", 7)                            # finished jobs and dead uploads

# ---- P46: rate limits ----------------------------------------------------------------------------------------------
# Per process with the default locmem cache; a deployment with several web processes needs a shared cache to mean this.
THROTTLE_USER_RATE = _env("THROTTLE_USER_RATE", "600/min")
THROTTLE_ANON_RATE = _env("THROTTLE_ANON_RATE", "60/min")
THROTTLE_AUTH_RATE = _env("THROTTLE_AUTH_RATE", "20/min")

# ---- P46: CORS and transport security ------------------------------------------------------------------------------
CORS_ALLOWED_ORIGINS = [o.strip() for o in _env("DJANGO_CORS_ORIGINS", "").split(",") if o.strip()]
CORS_ALLOW_CREDENTIALS = False
SECURE_COOKIES = _env("DJANGO_SECURE_COOKIES", "0") == "1"
SESSION_COOKIE_SECURE = SECURE_COOKIES
CSRF_COOKIE_SECURE = SECURE_COOKIES
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https") if SECURE_COOKIES else None
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework.authentication.TokenAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_THROTTLE_CLASSES": ["rest_framework.throttling.UserRateThrottle"],
    "DEFAULT_THROTTLE_RATES": {
        "user": THROTTLE_USER_RATE,
        "anon": THROTTLE_ANON_RATE,
        "auth": THROTTLE_AUTH_RATE,
    },
}

# One JSON object per line, so a host's log viewer can parse it. Request logs come from config.logs.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"json": {"()": "config.logs.JsonFormatter"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "json"}},
    "loggers": {
        "mantegle": {"handlers": ["console"], "level": _env("DJANGO_LOG_LEVEL", "INFO")},
        "django.request": {"handlers": ["console"], "level": "ERROR"},
    },
}

SPECTACULAR_SETTINGS = {
    # Pinned so operationIds do not depend on drf-spectacular guessing the prefix from the route list.
    "SCHEMA_PATH_PREFIX": "/api/",
    "TITLE": "Mantegle render server",
    "DESCRIPTION": "Accounts, projects and assets (P45A). Jobs and the render worker arrive in P45B.",
    "VERSION": "0.1.0",
    "SERVE_INCLUDE_SCHEMA": False,
}
