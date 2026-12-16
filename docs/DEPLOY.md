# Deploying the render server (P46)

The server is `server/` in this repository. It needs the engine (`mt/`), ffmpeg and a Python that can import both. Two
processes must run: the web process and the worker. Nothing renders without the worker.

## Environment variables

A missing variable is the failure mode that bites at night, so this is the whole list and what breaks without it.

| variable | required | default | what happens without it |
|---|---|---|---|
| `DJANGO_SECRET_KEY` | **yes** when `DJANGO_DEBUG=0` | a development key when `DJANGO_DEBUG=1` | the server refuses to start (on purpose) |
| `DJANGO_DEBUG` | no | `1` | running with `1` in production leaks tracebacks; set `0` |
| `DJANGO_ALLOWED_HOSTS` | **yes** in production | `127.0.0.1,localhost` | every request with another `Host` is a 400 |
| `DJANGO_DB_PATH` | no | `server/db.sqlite3` | the database lands inside the code folder |
| `DJANGO_MEDIA_ROOT` | **yes** on a container or a host with a separate volume | `server/media` | uploads vanish when the container is replaced |
| `DJANGO_ENGINE_PYTHON` | no | the interpreter running the server | jobs fail with "the engine could not be imported" when that interpreter has no engine packages |
| `DJANGO_CORS_ORIGINS` | no | empty (same origin only) | a browser app on another origin is blocked by CORS |
| `DJANGO_SECURE_COOKIES` | yes behind https | `0` | cookies are not marked secure; set `1` when the site is https |
| `QUOTA_ASSET_BYTES`, `QUOTA_USER_BYTES`, `QUOTA_JOBS_PER_DAY`, `QUOTA_JOBS_RUNNING` | no | 2 GiB, 20 GiB, 100, 2 | defaults are permissive; too small shows up as a 413/429 with the limit in the message |
| `JOB_TIMEOUT_SECONDS`, `JOB_MAX_TIMEOUT_SECONDS` | no | 1800, 7200 | a long render is killed at 30 minutes |
| `RETENTION_DAYS` | no | 7 | nothing is deleted by `cleanup` unless it runs with `--days` |
| `THROTTLE_USER_RATE`, `THROTTLE_ANON_RATE`, `THROTTLE_AUTH_RATE` | no | 600/min, 60/min, 20/min | limits are per process, see the caveat below |

## Docker (web + worker)

```bash
cp .env.example .env        # put a real DJANGO_SECRET_KEY in it
docker compose up --build
```

- `web` runs migrations, then gunicorn on `0.0.0.0:8000`. `worker` runs `manage.py run_worker`.
- Both share the `data` volume (`/data`): the database and the media. Without the shared volume the worker cannot see the
  files the web process accepted, and every job fails with "no such file".
- The web service has a healthcheck against `/api/ready/`, which answers 200 only when the database answers and the engine
  can be imported and run. `worker` waits for that, so it never starts against a broken engine.
- The image installs ffmpeg and `fonts-dejavu-core` (the engine needs a font for Arabic text) and runs as uid 10001.

## Without Docker, on a small VPS

```bash
sudo apt install -y python3 python3-venv ffmpeg fonts-dejavu-core
git clone <repo> && cd <repo>
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r server/requirements.txt
cd server && python manage.py migrate --noinput
DJANGO_SECRET_KEY=... DJANGO_DEBUG=0 DJANGO_ALLOWED_HOSTS=example.com \
  gunicorn config.wsgi:application --bind 127.0.0.1:8000 --workers 2 --timeout 120
# in a second unit / screen:
DJANGO_SECRET_KEY=... DJANGO_DEBUG=0 DJANGO_ENGINE_PYTHON=$PWD/../.venv/bin/python \
  python manage.py run_worker
```

Put nginx (or Caddy) in front for TLS and set `DJANGO_SECURE_COOKIES=1`. Serve `/api/health/` and `/api/ready/` to the
load balancer or uptime monitor, not `/`.

## Scheduled cleanup

Retention is a command, not a background thread: run it from cron or a systemd timer once a day.

```bash
cd server && python manage.py cleanup --days 7
python manage.py cleanup --dry-run        # what would go, deletes nothing
```

It deletes finished jobs (row, result file, folder) and uploads that never completed, both older than the window, plus
folders under `MEDIA_ROOT/jobs` that no row points at.

## Caveats, honestly

- **sqlite.** One writer at a time. That is fine for a single web process plus one worker on a small host, and it is what
  this ships with. Several web workers, or more than one worker process, want Postgres: change `DATABASES` to
  `django.db.backends.postgresql` and set the connection in `server/config/settings.py` or its environment. The queue claim
  is a conditional `UPDATE`, so it stays correct on Postgres; sqlite is simply slow under contention.
- **Rate limits are per process.** They use Django's default locmem cache, so two web workers allow twice the rate. A shared
  cache (`CACHES` pointing at Redis) is the fix; that is deliberately not added here because it would be a new service to
  run for a limit that is a courtesy, not a security boundary. The real cost control is the per-account quota, which is
  database-backed and exact.
- **Uploads are not virus-scanned or format-checked.** The server stores bytes and checks a sha256. Anyone with a token can
  store any bytes up to the quota.
- **The worker is single-threaded by design.** One job at a time per worker process; run more workers to render in parallel
  (Postgres recommended at that point).
- **Long renders and proxies.** gunicorn's `--timeout 120` applies to the web request, not to the job: a render runs in the
  worker's child process, and the client polls `/api/jobs/<id>/`. Do not raise the web timeout for renders; poll instead.
- **The engine is not sandboxed beyond process separation.** The child runs with a trimmed environment (no
  `DJANGO_SECRET_KEY`, no database path), its own process group, and a hard timeout, but it is not a container or a seccomp
  jail. Job dicts are validated by the engine before they are queued, which stops malformed jobs, not a determined attacker
  with engine-level access. Run the server for people you would give a shell on a shared machine to, or put the worker in
  its own container with a read-only root and a size-limited `/data`.
- **Cost.** A 2 vCPU / 2 GB box with a 40 GB volume renders one small job at a time; ffmpeg is the whole cost. Media storage
  grows with uploads and job results until `cleanup` runs, so schedule it.
