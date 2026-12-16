# Mantegle render server (P45A-P46).
#
# Built from the repository root on purpose: the server imports the engine (`mt/`) from here, so the image carries both.
# ffmpeg is a system tool, not a pip package, and the engine needs it plus a font for Arabic text.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first, so a code change does not rebuild the layer.
COPY server/requirements.txt server/requirements.txt
RUN pip install -r server/requirements.txt

COPY . /app

# A non-root user owns the code and the data volume. /data is where the database and the media live in every deployment.
RUN useradd --create-home --uid 10001 app \
    && mkdir -p /data/media \
    && chown -R app:app /data /app

USER app

# DJANGO_SECRET_KEY is deliberately NOT set here: with DJANGO_DEBUG=0 the server refuses to start without it, which is the
# failure we want (at boot, loudly) instead of a silent default that leaks sessions.
ENV DJANGO_DEBUG=0 \
    DJANGO_DB_PATH=/data/db.sqlite3 \
    DJANGO_MEDIA_ROOT=/data/media \
    DJANGO_ALLOWED_HOSTS=localhost,127.0.0.1 \
    DJANGO_ENGINE_PYTHON=/usr/local/bin/python

EXPOSE 8000

CMD ["sh", "-c", "cd server && python manage.py migrate --noinput && exec gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 2 --timeout 120"]
