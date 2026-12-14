"""mt.rpc.server - persistent NDJSON JSON-RPC sidecar (protocol_version 1, see docs/RPC.md).

stdin : one JSON object per line {id, method, params}
stdout: ONLY protocol lines: {id, result} | {id, error{code,message,details}} | {event, jobId, ...}
Everything else (prints, tracebacks, ffmpeg chatter) goes to stderr: at startup the real stdout fd is duplicated for the
protocol writer and fd 1 is pointed at stderr; fd 0 is pointed at the null device so child processes cannot eat requests.
This module imports only the standard library at import time; the engine is imported after the redirect."""
import itertools
import json
import os
import queue
import shutil
import sys
import tempfile
import threading
import time
import traceback

PROTOCOL_VERSION = 1
REGISTRY = {}                 # method name -> (fn(server, params) -> result, slow)
_SENT = object()              # returned by a method that already wrote its own response
_TERMINAL = ("done", "error", "cancelled")


def register(name, fn, slow=False):
    """Add a method to the registry. fn(server, params_dict) -> JSON-friendly result; raise EngineError for failures.
    slow=True runs the call on its own thread so the protocol loop is never blocked."""
    REGISTRY[str(name)] = (fn, bool(slow))
    return fn


def rpc_method(name, slow=False):
    def deco(fn):
        register(name, fn, slow)
        return fn
    return deco


def _eng():
    from mt.engine import api
    return api


def _err(code, message, details=None):
    return _eng().EngineError(code, message, details)


def _need(p, key, types):
    v = p.get(key)
    if isinstance(v, bool) or not isinstance(v, types):
        raise _err("INVALID_ARGUMENT", f"parameter '{key}' is missing or has the wrong type", {"param": key})
    return v


def _int(v, key):
    if isinstance(v, str) and v.strip().isdigit():
        v = int(v)
    if isinstance(v, bool) or not isinstance(v, int):
        raise _err("INVALID_ARGUMENT", f"parameter '{key}' must be an integer", {"param": key})
    return v


def _job(p):
    j = p.get("job")
    if not isinstance(j, (dict, str)):
        raise _err("INVALID_ARGUMENT", "'job' must be a job object or the path of a *_job.json", {"param": "job"})
    return _eng().load_job(j)


def _media_progress(srv, p, method):
    """on_event hook for the slow media services: forwards engine progress as
    {"event": "progress", "requestId": <request id>, "method": <name>, "pct": 0..100[, "progressId": <echo of params.progressId>]}.
    Slow methods run on their own thread, so srv.local.rid is the id of the request being served."""
    rid = getattr(srv.local, "rid", None)
    pid = p.get("progressId")
    pid = pid if isinstance(pid, str) and pid else None
    last = [None]

    def on_event(ev):
        if not isinstance(ev, dict) or ev.get("type") != "progress":
            return
        pct = ev.get("pct")
        if isinstance(pct, bool) or not isinstance(pct, (int, float)) or pct != pct:
            return
        pct = round(min(100.0, max(0.0, float(pct))), 1)
        if pct == last[0]:
            return
        last[0] = pct
        out = {"event": "progress", "requestId": rid, "method": method, "pct": pct}
        if pid is not None:
            out["progressId"] = pid
        srv.emit(out)
    return on_event


class _Job:
    def __init__(self, jid, cfg, token):
        self.id, self.cfg, self.token, self.state = jid, cfg, token, "queued"


class Server:
    def __init__(self, out):
        self.out = out
        self.wlock = threading.Lock()
        self.ilock = threading.Lock()
        self.jlock = threading.Lock()
        self.inflight = set()
        self.jobs = {}
        self.q = queue.Queue()
        self.worker = None
        self.threads = []
        self.ids = itertools.count(1)
        self.local = threading.local()
        self.engine_lock = threading.RLock()     # one render-like engine run at a time (render, still, preview)
        self._cache = None
        self.ai_tokens = {}                      # "req-<id>" -> CancelToken of a running transcribe / download_model call

    # ---- output -------------------------------------------------------------------------------------------------
    def emit(self, obj):
        s = json.dumps(obj, ensure_ascii=False, default=str)
        with self.wlock:
            try:
                self.out.write(s + "\n")
                self.out.flush()
            except (OSError, ValueError):
                pass

    def cache_dir(self, p=None):
        v = (p or {}).get("cache_dir")
        if isinstance(v, str) and v:
            return v
        if self._cache is None:
            self._cache = tempfile.mkdtemp(prefix="mt_rpc_")
        return self._cache

    def ai_call(self, fn):
        """Run fn(on_event, cancel) for a non-render method that streams events: they carry jobId 'req-<request id>' and the
        call can be cancelled with the `cancel` method using that id. Returns fn's result."""
        from mt.engine.events import CancelToken
        jid = f"req-{self.local.rid}"
        tok = CancelToken()
        self.ai_tokens[jid] = tok

        def on_event(ev):
            d = {"event": ev.get("type"), "jobId": jid}
            d.update({k: v for k, v in ev.items() if k != "type"})
            self.emit(d)
        try:
            return fn(on_event, tok)
        finally:
            self.ai_tokens.pop(jid, None)

    # ---- request handling ---------------------------------------------------------------------------------------
    def _error(self, e):
        if isinstance(e, _eng().EngineError):
            return {"code": e.code, "message": e.message, "details": e.details}
        return {"code": "INTERNAL", "message": str(e) or type(e).__name__,
                "details": {"type": type(e).__name__, "traceback": traceback.format_exc()}}

    def _fail(self, rid, code, message, details=None):
        self.emit({"id": rid, "error": {"code": code, "message": message, "details": details or {}}})

    def handle(self, line):
        try:
            req = json.loads(line)
        except ValueError as e:
            return self._fail(None, "PARSE_ERROR", "malformed JSON", {"reason": str(e)})
        if not isinstance(req, dict):
            return self._fail(None, "INVALID_REQUEST", "a request must be a JSON object")
        rid = req.get("id")
        if isinstance(rid, bool) or not isinstance(rid, (str, int)):
            return self._fail(None, "INVALID_REQUEST", "'id' is required and must be a string or an integer")
        m = req.get("method")
        if not isinstance(m, str) or not m:
            return self._fail(rid, "INVALID_REQUEST", "'method' is required and must be a string")
        params = req.get("params")
        params = {} if params is None else params
        if not isinstance(params, dict):
            return self._fail(rid, "INVALID_PARAMS", "'params' must be an object")
        if m not in REGISTRY:
            return self._fail(rid, "METHOD_NOT_FOUND", f"unknown method '{m}'", {"method": m})
        with self.ilock:
            if rid in self.inflight:
                dup = True
            else:
                dup = False
                self.inflight.add(rid)
        if dup:
            return self._fail(rid, "DUPLICATE_ID", "a request with this id is still in progress", {"id": rid})
        fn, slow = REGISTRY[m]
        if slow:
            t = threading.Thread(target=self._run, args=(rid, fn, params), daemon=True)
            self.threads = [x for x in self.threads if x.is_alive()] + [t]
            t.start()
        else:
            self._run(rid, fn, params)

    def _run(self, rid, fn, params):
        self.local.rid = rid
        try:
            res = fn(self, params)
            if res is not _SENT:
                self.emit({"id": rid, "result": res})
        except Exception as e:
            self.emit({"id": rid, "error": self._error(e)})
        finally:
            with self.ilock:
                self.inflight.discard(rid)

    # ---- render queue -------------------------------------------------------------------------------------------
    def submit(self, cfg):
        from mt.engine.events import CancelToken
        jid = f"j{next(self.ids)}"
        job = _Job(jid, cfg, CancelToken())
        with self.jlock:
            ahead = sum(1 for j in self.jobs.values() if j.state in ("queued", "running"))
            self.jobs[jid] = job
        self.emit({"id": self.local.rid, "result": {"jobId": jid, "state": "queued", "position": ahead}})
        if self.worker is None:
            self.worker = threading.Thread(target=self._work, daemon=True)
            self.worker.start()
        self.q.put(job)
        return _SENT

    def _state(self, job, state=None):
        self.emit({"event": "state", "jobId": job.id, "state": state or job.state})

    def _ev(self, job, ev):
        d = {"event": ev.get("type"), "jobId": job.id}
        d.update({k: v for k, v in ev.items() if k != "type"})
        self.emit(d)

    def _work(self):
        E = _eng().EngineError
        while True:
            job = self.q.get()
            if job is None:
                return
            with self.jlock:
                if job.state != "queued":          # cancelled while waiting
                    continue
                job.state = "running"
            self._state(job)
            final = "done"
            try:
                with self.engine_lock:
                    _eng().render_job(job.cfg, on_event=lambda ev, j=job: self._ev(j, ev), cancel=job.token)
            except E as e:
                final = "cancelled" if e.code == "CANCELLED" else "error"
            except Exception as e:
                final = "error"
                self.emit({"event": "error", "jobId": job.id, "ts": round(time.time(), 3), "code": "INTERNAL",
                           "message": str(e) or type(e).__name__,
                           "details": {"type": type(e).__name__, "traceback": traceback.format_exc()}})
            with self.jlock:
                job.state = final
            self._state(job)

    def cancel_job(self, jid):
        with self.jlock:
            job = self.jobs.get(jid)
            if job is None:
                raise _err("JOB_NOT_FOUND", f"unknown job '{jid}'", {"jobId": jid})
            st = job.state
            if st == "queued":
                job.state = "cancelled"
                job.token.cancel()
            elif st == "running":
                job.token.cancel()
        if st == "queued":
            self._queued_cancelled(job)
            return {"jobId": jid, "state": "cancelled", "cancelled": True}
        if st == "running":
            return {"jobId": jid, "state": "cancelling", "cancelled": True}
        return {"jobId": jid, "state": st, "cancelled": False}

    def _queued_cancelled(self, job):
        self.emit({"event": "error", "jobId": job.id, "ts": round(time.time(), 3), "code": "CANCELLED",
                   "message": "the render was cancelled while queued"})
        self._state(job, "cancelled")

    def shutdown(self):
        """EOF: queued jobs are cancelled, the active one is cancelled and awaited, then everything is joined."""
        for tok in list(self.ai_tokens.values()):
            tok.cancel()
        queued = []
        with self.jlock:
            for j in self.jobs.values():
                if j.state == "queued":
                    j.state = "cancelled"
                    j.token.cancel()
                    queued.append(j)
                elif j.state == "running":
                    j.token.cancel()
        for j in queued:
            self._queued_cancelled(j)
        if self.worker is not None:
            self.q.put(None)
            self.worker.join(60)
        for t in list(self.threads):
            t.join(60)
        if self._cache:
            shutil.rmtree(self._cache, ignore_errors=True)


# ---- methods ----------------------------------------------------------------------------------------------------
def _arabic_mode():
    """The Arabic shaping mode mt.fonts settled on at startup ("raqm" or "reshape"), read without importing Pillow again."""
    try:
        from mt import fonts
        return str(getattr(fonts, "ARABIC_MODE", "reshape"))
    except Exception:
        return "reshape"


@rpc_method("hello")
def _hello(srv, p):
    from mt import common
    try:
        from mt.engine.timeline import ENGINE_VERSION as ver
    except Exception:
        ver = "unknown"
    return {"name": "mantegle-rpc", "version": ver, "protocol_version": PROTOCOL_VERSION,
            "capabilities": ["events", "progress", "async_render", "queue", "cancel"],
            "methods": sorted(REGISTRY), "ffmpeg": bool(common.FFMPEG and common.FFPROBE),
            # P53: the paths actually in use, so the settings panel and the diagnostics bundle can show them.
            "ffmpeg_path": common.FFMPEG, "ffprobe_path": common.FFPROBE,
            # P53: what the first-run wizard reports about Arabic shaping (mt.fonts decides it at startup).
            "raqm": _arabic_mode() == "raqm", "arabic_mode": _arabic_mode()}


@rpc_method("probe_stabilisation", slow=True)
def _probe_stabilisation(srv, p):
    import subprocess
    from mt import common
    from mt.render import vidstab_available
    if not common.FFMPEG or not common.FFPROBE:
        return {"available": False, "reason": "ffmpeg_missing"}
    try:
        ok = vidstab_available()
    except (OSError, subprocess.SubprocessError) as e:
        raise _err("CAPABILITY_CHECK_FAILED", "could not check FFmpeg for vidstab") from e
    return {"available": ok, "reason": None if ok else "filters_missing"}


@rpc_method("list_templates")
def _list_templates(srv, p):
    return {"templates": _eng().list_templates(bool(p.get("include_saved")))}


@rpc_method("get_manifest")
def _get_manifest(srv, p):
    return _eng().get_manifest(_int(p.get("template_id"), "template_id"))


@rpc_method("get_schema")
def _get_schema(srv, p):
    from mt.engine import schema as sc
    tid = p.get("template_id")
    base = sc.SCHEMA_PATH.parent
    if tid in (None, "job"):
        fn = sc.SCHEMA_PATH
    elif tid == "saved_template":
        fn = base / sc.SAVED_TEMPLATE_SCHEMA
    else:
        ent = sc.TEMPLATE_SCHEMAS.get(_int(tid, "template_id"))
        if not ent:
            raise _err("SCHEMA_UNKNOWN_TEMPLATE", f"no schema for template {tid!r}", {"template_id": tid})
        fn = base / ent[1]
    try:
        return {"template_id": tid, "schema": json.loads(fn.read_text(encoding="utf-8"))}
    except OSError as e:
        raise _err("SCHEMA_MISSING", f"schema file not found: {fn.name}", {"file": fn.name}) from e
    except ValueError as e:
        raise _err("SCHEMA_UNREADABLE", str(e), {"file": fn.name}) from e


@rpc_method("validate")
def _validate(srv, p):
    from mt.engine import schema as sc
    cfg = _job(p)
    try:
        issues = sc.validate_job(cfg)
    except _eng().EngineError:
        raise
    except Exception as e:
        raise _err("VALIDATE_FAILED", str(e), {"type": type(e).__name__}) from e
    if issues is None:
        issues = []
    if not isinstance(issues, (list, tuple)):
        issues = [issues]
    out = [i._asdict() if hasattr(i, "_asdict") else i for i in issues]

    def level(i):
        d = i if isinstance(i, dict) else {}
        return str(d.get("severity", d.get("level", "error"))).lower()
    return {"valid": not [i for i in out if level(i) not in ("warning", "warn")], "issues": out}


@rpc_method("migrate_job")
def _migrate_job(srv, p):
    """P14: mt.engine.schema.migrate on a copy of a job object (never downgrades; a newer schema_version is unchanged)."""
    from mt.engine import schema as sc
    job = p.get("job")
    if not isinstance(job, dict):
        raise _err("INVALID_ARGUMENT", "'job' must be a job object", {"param": "job"})
    before = sc._version(job)
    out = sc.migrate(job)
    after = sc._version(out)
    return {"job": out, "from_version": before, "to_version": after, "migrated": after != before}


@rpc_method("probe", slow=True)
def _probe(srv, p):
    from mt.engine import media
    return media.probe_media(_need(p, "path", str), cache_dir=srv.cache_dir(p))


@rpc_method("make_proxy", slow=True)
def _make_proxy(srv, p):
    from mt.engine import media
    h = p.get("height", 540)
    return media.make_proxy(_need(p, "src", str), _int(h, "height"), cache_dir=srv.cache_dir(p),
                            on_event=_media_progress(srv, p, "make_proxy"))


@rpc_method("thumbnails", slow=True)
def _thumbnails(srv, p):
    from mt.engine import media
    h = p.get("height", 90)
    return media.thumbnails(_need(p, "src", str), _int(p.get("n"), "n"), cache_dir=srv.cache_dir(p),
                            height=_int(h, "height"), on_event=_media_progress(srv, p, "thumbnails"))


@rpc_method("waveform", slow=True)
def _waveform(srv, p):
    from mt.engine import media
    b = p.get("buckets", 800)
    return media.waveform_peaks(_need(p, "src", str), _int(b, "buckets"), cache_dir=srv.cache_dir(p),
                                on_event=_media_progress(srv, p, "waveform"))


@rpc_method("export_timeline", slow=True)
def _export_timeline(srv, p):
    return _eng().export_timeline(_job(p), cache_dir=srv.cache_dir(p))


@rpc_method("render_still", slow=True)
def _render_still(srv, p):
    cfg = _job(p)
    out = _need(p, "out_path", str)
    cd = p.get("cache_dir") if isinstance(p.get("cache_dir"), str) else None     # None = the old uncached behaviour
    with srv.engine_lock:
        path = _eng().render_still(cfg, _need(p, "t", (int, float)), out, cache_dir=cd)
    return {"path": str(path)}


@rpc_method("render_preview", slow=True)
def _render_preview(srv, p):
    cfg = _job(p)
    args = (_need(p, "t0", (int, float)), _need(p, "t1", (int, float)), _need(p, "scale", (int, float)))
    with srv.engine_lock:
        return _eng().render_preview(cfg, *args, cache_dir=srv.cache_dir(p))


@rpc_method("render_timeline_proxy", slow=True)
def _render_timeline_proxy(srv, p):
    from mt.engine.events import CancelToken
    from mt.engine.timeline import render_timeline_proxy
    cfg = _job(p)
    job_id = "preview-" + _need(p, "previewId", str)
    tok = CancelToken()
    with srv.ilock:
        if job_id in srv.ai_tokens:
            raise _err("DUPLICATE_ID", "timeline playback is already being prepared")
        srv.ai_tokens[job_id] = tok
    try:
        notify = _media_progress(srv, p, "render_timeline_proxy")
        with srv.engine_lock:
            return render_timeline_proxy(cfg, srv.cache_dir(p), tok, notify)
    finally:
        with srv.ilock:
            srv.ai_tokens.pop(job_id, None)


@rpc_method("render")
def _render(srv, p):
    job = _job(p)
    if any(k in p for k in ("preset", "encoder", "best_quality", "export")):       # P21, all optional
        from mt.engine import export as ex
        job = ex.apply_options(job, p.get("preset"), p.get("encoder"), p.get("best_quality"), p.get("export"))
    return srv.submit(job)


@rpc_method("cancel")
def _cancel(srv, p):
    jid = _need(p, "jobId", str)
    tok = srv.ai_tokens.get(jid)
    if tok is not None:                          # a running transcribe / download_model call (jobId "req-<id>")
        tok.cancel()
        return {"jobId": jid, "state": "cancelling", "cancelled": True}
    return srv.cancel_job(jid)


@rpc_method("list_models")
def _list_models(srv, p):
    from mt.ai import transcribe as tr
    cd = srv.cache_dir(p)
    return {"models": tr.list_models(cache_dir=cd), "models_dir": str(tr.models_dir(cd)), "ai_installed": tr.ai_available()}


@rpc_method("download_model", slow=True)
def _download_model(srv, p):
    from mt.ai import transcribe as tr
    name = _need(p, "model", str)
    return srv.ai_call(lambda ev, tok: tr.download_model(name, cache_dir=srv.cache_dir(p), on_event=ev, cancel=tok))


@rpc_method("transcribe", slow=True)
def _transcribe(srv, p):
    from mt.ai import transcribe as tr
    media = _need(p, "media", str)
    keys = ("language", "model", "device", "word_timestamps", "initial_prompt", "out_dir")
    kw = {k: p[k] for k in keys if p.get(k) is not None}
    return srv.ai_call(lambda ev, tok: tr.transcribe(media, cache_dir=srv.cache_dir(p), on_event=ev, cancel=tok, **kw))


@rpc_method("list_presets")
def _list_presets(srv, p):
    from mt.engine import export as ex
    return ex.list_presets()


@rpc_method("probe_encoders", slow=True)
def _probe_encoders(srv, p):
    from mt.engine import export as ex
    refresh = p.get("refresh", False)
    if not isinstance(refresh, bool):
        raise _err("INVALID_ARGUMENT", "'refresh' must be true or false", {"param": "refresh"})
    return ex.probe_encoders(refresh=refresh)


# ---- cut suggestions (P29, additive; docs/RPC.md) ----------------------------------------------------------------
@rpc_method("suggest_cuts", slow=True)
def _suggest_cuts(srv, p):
    """Silence + filler cut suggestions for one media file (mt.ai.cuts.suggest_cuts). Slow: one ffmpeg silencedetect pass."""
    from mt.ai import cuts
    path = p.get("path")
    if not isinstance(path, str) or not path:
        raise _err("INVALID_ARGUMENT", "'path' must be the media file to analyse", {"param": "path"})
    words = p.get("words")
    if words is not None and not isinstance(words, (dict, str)):
        raise _err("INVALID_ARGUMENT", "'words' must be a words.json object or its path", {"param": "words"})
    fillers = p.get("fillers")
    if fillers is not None and not isinstance(fillers, (dict, str)):
        raise _err("INVALID_ARGUMENT", "'fillers' must be a filler-list object or its path", {"param": "fillers"})
    params = p.get("params")
    if params is not None and not isinstance(params, dict):
        raise _err("INVALID_ARGUMENT", "'params' must be an object", {"param": "params"})
    return cuts.suggest_cuts(path, words, params, fillers=fillers, cache_dir=srv.cache_dir(p))


# ---- auto-reframe track (P31, additive; docs/RPC.md) ------------------------------------------------------------
@rpc_method("track_reframe", slow=True)
def _track_reframe(srv, p):
    """Follow a face through one clip and return the smoothed path (mt.ai.reframe_track.track_reframe).
    Slow: one ffmpeg decode pass. OpenCV is optional: without it every sample is a miss and the path stays centred."""
    from mt.ai import reframe_track
    path = p.get("path")
    if not isinstance(path, str) or not path:
        raise _err("INVALID_ARGUMENT", "'path' must be the media file to analyse", {"param": "path"})
    sample_fps = p.get("sample_fps", reframe_track.DEFAULT_SAMPLE_FPS)
    if isinstance(sample_fps, bool) or not isinstance(sample_fps, (int, float)) \
            or not (0.1 <= float(sample_fps) <= 30.0):
        raise _err("INVALID_ARGUMENT", "'sample_fps' must be a number between 0.1 and 30", {"param": "sample_fps"})
    smooth = p.get("smooth")
    if smooth is not None and not isinstance(smooth, dict):
        raise _err("INVALID_ARGUMENT", "'smooth' must be an object", {"param": "smooth"})
    return srv.ai_call(lambda ev, tok: reframe_track.track_reframe(
        path, sample_fps=float(sample_fps), smooth=smooth, on_event=ev))


# ---- b-roll suggestions (P35, additive; docs/RPC.md) --------------------------------------------------------------
def _broll_provider(srv, spec):
    """{kind: 'local', root, tags?} | {kind: 'pexels', key_file?, cache_dir?, min_interval?} -> provider object."""
    from mt.ai import broll as B
    if not isinstance(spec, dict):
        raise _err("INVALID_ARGUMENT", "'provider' must be an object", {"param": "provider"})
    kind = str(spec.get("kind", "")).strip().lower()
    if kind == "local":
        root = spec.get("root")
        if not isinstance(root, str) or not root:
            raise _err("INVALID_ARGUMENT", "'provider.root' must be a folder", {"param": "provider"})
        tags = spec.get("tags")
        if tags is not None and not isinstance(tags, dict):
            raise _err("INVALID_ARGUMENT", "'provider.tags' must be an object", {"param": "provider"})
        return B.LocalFolderProvider(root, tags=tags)
    if kind == "pexels":
        key_file = spec.get("key_file")
        if key_file is not None and not isinstance(key_file, str):
            raise _err("INVALID_ARGUMENT", "'provider.key_file' must be a path", {"param": "provider"})
        api_key = spec.get("api_key")
        if api_key is not None and not isinstance(api_key, str):
            raise _err("INVALID_ARGUMENT", "'provider.api_key' must be a string", {"param": "provider"})
        return B.PexelsProvider(api_key=api_key, key_file=key_file, cache_dir=srv.cache_dir({}),
                                min_interval=float(spec.get("min_interval", 1.0) or 1.0))
    raise _err("INVALID_ARGUMENT", "'provider.kind' must be 'local' or 'pexels'", {"param": "provider"})


@rpc_method("suggest_broll")
def _suggest_broll(srv, p):
    """Keyword-driven b-roll suggestions per cue (mt.ai.broll.suggest_broll). Never touches the network unless the caller
    picks the pexels provider; the key is read from a file outside the repo or PEXELS_API_KEY."""
    from mt.ai import broll as B
    words = p.get("words")
    srt = p.get("srt")
    if words is not None and not isinstance(words, (dict, str)):
        raise _err("INVALID_ARGUMENT", "'words' must be a words.json object or its path", {"param": "words"})
    if srt is not None and not isinstance(srt, str):
        raise _err("INVALID_ARGUMENT", "'srt' must be an SRT path or its text", {"param": "srt"})
    if words is None and srt is None:
        raise _err("INVALID_ARGUMENT", "pass 'words' or 'srt'", {"param": "words"})
    if isinstance(words, str) or isinstance(srt, str):
        import os
        for v in (words, srt):
            if isinstance(v, str) and os.path.isfile(v):
                with open(v, encoding="utf-8") as f:
                    if v is words:
                        words = json.load(f)
                    else:
                        srt = f.read()
    cues = B.cues_from_words((words or {}).get("words") or []) if isinstance(words, dict) else B.cues_from_srt(srt)
    provider = _broll_provider(srv, p.get("provider") or {"kind": "local", "root": "."})
    per_cue = p.get("per_cue", 3)
    if isinstance(per_cue, bool) or not isinstance(per_cue, int) or not (1 <= per_cue <= 20):
        raise _err("INVALID_ARGUMENT", "'per_cue' must be 1..20", {"param": "per_cue"})
    return {"version": B.BROLL_VERSION, "cues": len(cues),
            "suggestions": B.suggest_broll(cues, provider, per_cue=per_cue)}


@rpc_method("download_broll")
def _download_broll(srv, p):
    """Downloads one candidate into the project cache and records its attribution (mt.ai.broll.download_broll)."""
    from mt.ai import broll as B
    cand = p.get("candidate")
    if not isinstance(cand, dict):
        raise _err("INVALID_ARGUMENT", "'candidate' must be a candidate object", {"param": "candidate"})
    try:
        out = B.download_broll(cand, srv.cache_dir(p))
    except B.BrollError as e:
        raise _err(e.code, str(e)) from e
    except (OSError, ValueError) as e:
        raise _err("DOWNLOAD_FAILED", "b-roll could not be downloaded or copied") from e
    return {"file": out["file"], "record": out["record"]}


# ---- punch-in zoom suggestions (P32, additive; docs/RPC.md) -------------------------------------------------------
@rpc_method("suggest_zoom", slow=False)
def _suggest_zoom(srv, p):
    """Emphasis moments and punch-in zoom keyframes for one clip (mt.ai.zoom). Cheap: it reads words.json and, when
    `audio` is true, runs one ffmpeg astats pass. No media is decoded to pictures."""
    from mt.ai import zoom as Z
    words = p.get("words")
    if words is not None and not isinstance(words, (dict, str)):
        raise _err("INVALID_ARGUMENT", "'words' must be a words.json object or its path", {"param": "words"})
    strength = p.get("strength", "normal")
    if not isinstance(strength, str):
        raise _err("INVALID_ARGUMENT", "'strength' must be subtle, normal or punchy", {"param": "strength"})
    media = p.get("media")
    if media is not None and (not isinstance(media, str) or not media):
        raise _err("INVALID_ARGUMENT", "'media' must be a media path", {"param": "media"})
    audio = p.get("audio", True)
    if not isinstance(audio, bool):
        raise _err("INVALID_ARGUMENT", "'audio' must be true or false", {"param": "audio"})
    duration = p.get("duration")
    if duration is not None and (isinstance(duration, bool) or not isinstance(duration, (int, float))):
        raise _err("INVALID_ARGUMENT", "'duration' must be a number", {"param": "duration"})
    word_list = Z.load_words(words)
    peaks = Z.rms_peaks(media) if (audio and isinstance(media, str)) else []
    pre = Z.preset(strength)
    moments = Z.emphasis_moments(word_list, peaks, min_gap=pre["min_gap"])
    keys = Z.zoom_keyframes(moments, strength, duration=duration)
    return {"version": 1, "strength": str(strength).strip().lower() if str(strength).strip().lower() in Z.PRESETS else "normal",
            "preset": pre, "moments": moments, "keyframes": keys}


# ---- saved styles and fonts (P16, additive; docs/RPC.md) ---------------------------------------------------------
def _templates_dir():
    from pathlib import Path
    from mt import ask
    return Path(ask.TEMPLATES_DIR)


def _issue(i):
    return i._asdict() if hasattr(i, "_asdict") else i


def _saved_path(raw):
    """A *.json file that lives directly inside the templates folder ('..' and symlinks are resolved before the check)."""
    from pathlib import Path
    base = _templates_dir().resolve()
    try:
        p = Path(raw).resolve()
        absolute = Path(raw).is_absolute()
    except (OSError, ValueError, RuntimeError) as e:
        raise _err("INVALID_ARGUMENT", "'path' is not a valid path", {"param": "path"}) from e
    if not absolute or p.parent != base or p.suffix.lower() != ".json":
        raise _err("INVALID_ARGUMENT", "'path' must be a *.json file inside the templates folder", {"param": "path"})
    return p


@rpc_method("get_saved_template")
def _get_saved_template(srv, p):
    from mt.engine import manifest as mf
    from mt.engine import schema as sc
    path = _saved_path(_need(p, "path", str))
    if not path.is_file():
        raise _err("TEMPLATE_NOT_FOUND", f"no saved template '{path.name}'", {"path": str(path)})
    try:
        tpl = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise _err("TEMPLATE_UNREADABLE", f"cannot read '{path.name}': {e}", {"path": str(path)}) from e
    if not isinstance(tpl, dict):
        raise _err("TEMPLATE_UNREADABLE", f"'{path.name}' is not a JSON object", {"path": str(path)})
    return {"template": tpl, "manifest": mf.derive_saved_manifest(tpl),
            "issues": [_issue(i) for i in sc.validate_saved_template(tpl)]}


@rpc_method("save_template")
def _save_template(srv, p):
    name = _need(p, "name", str)
    tpl = p.get("template")
    if not isinstance(tpl, dict):
        raise _err("INVALID_ARGUMENT", "'template' must be a JSON object", {"param": "template"})
    overwrite = p.get("overwrite", False)
    if not isinstance(overwrite, bool):
        raise _err("INVALID_ARGUMENT", "'overwrite' must be true or false", {"param": "overwrite"})
    return _write_saved_template(name, tpl, overwrite)


def _write_saved_template(name, tpl, overwrite):
    """Write templates/<safe name>.json (the rule of mt.ask.maybe_save_template). Shared by save_template and a pack style."""
    import re
    from mt.engine import schema as sc
    if not name:
        raise _err("INVALID_ARGUMENT", "'name' must not be empty", {"param": "name"})
    safe = re.sub(r"[^\w\- ]+", "", name, flags=re.UNICODE).strip() or "template"      # the rule of mt.ask.maybe_save_template
    try:
        data = json.dumps(tpl, ensure_ascii=False, indent=1)
    except (TypeError, ValueError) as e:
        raise _err("INVALID_ARGUMENT", f"'template' is not JSON-serialisable: {e}", {"param": "template"}) from e
    issues = sc.validate_saved_template(tpl)            # findings are warnings: they never block a save
    tdir = _templates_dir()
    dest = tdir / f"{safe}.json"
    try:
        tdir.mkdir(exist_ok=True)
        if overwrite:
            tmp = tdir / f"{safe}.json.tmp"
            tmp.write_text(data, encoding="utf-8")
            os.replace(tmp, dest)
        else:
            with open(dest, "x", encoding="utf-8") as fh:
                fh.write(data)
    except FileExistsError as e:
        raise _err("TEMPLATE_EXISTS", f"a saved template named '{safe}' already exists", {"path": str(dest), "name": safe}) from e
    except OSError as e:
        raise _err("TEMPLATE_WRITE_FAILED", str(e), {"path": str(dest)}) from e
    return {"path": str(dest), "status": sc.template_status(issues), "issues": [_issue(i) for i in issues]}


@rpc_method("list_fonts")
def _list_fonts(srv, p):
    from pathlib import Path
    from mt import fonts
    try:
        paths = fonts.list_local_fonts()
    except OSError:
        paths = []
    return {"fonts": [{"name": Path(f).stem, "file": Path(f).name, "path": str(f)} for f in paths]}


# ---- brand kits and template packs (P52, additive; docs/RPC.md) ---------------------------------------------------
def _packs():
    from mt.engine import packs
    return packs


def _brand_doc(p, key="brand"):
    """A brand kit as an object or as a path to a *.mtbrand/*.json file -> (document, path or None)."""
    value = p.get(key)
    try:
        if isinstance(value, str):
            if not value.strip():
                raise _err("INVALID_ARGUMENT", "'%s' must be a brand kit object or a file path" % key, {"param": key})
            return _packs().load_brand_kit(value), value
        if isinstance(value, dict):
            return _packs().validate_brand_kit(value), None
    except _packs().PackError as e:
        raise _err(e.code, e.message, {"param": key}) from None
    raise _err("INVALID_ARGUMENT", "'%s' must be a brand kit object or a file path" % key, {"param": key})


@rpc_method("brand_read")
def _brand_read(srv, p):
    """A brand kit file, validated -> {brand, path}. The desktop panel fills its form from this instead of parsing JSON."""
    path = _need(p, "path", str)
    try:
        return {"brand": _packs().load_brand_kit(path), "path": path}
    except _packs().PackError as e:
        raise _err(e.code, e.message, {"path": path}) from None


@rpc_method("apply_brand")
def _apply_brand(srv, p):
    """Put a brand kit into the job through the job's template manifest -> {job, applied, skipped, brand_path}."""
    job = _job(p)
    brand, path = _brand_doc(p)
    template_id = p.get("template_id")
    if template_id is not None and isinstance(template_id, bool):
        raise _err("INVALID_ARGUMENT", "'template_id' must be a number or a template name", {"param": "template_id"})
    out = _eng().apply_brand(job, brand, template_id)
    out["brand_path"] = path
    return out


@rpc_method("packs_list")
def _packs_list(srv, p):
    """Installed packs under `dir` (<dir>/<pack>/pack.json), read without extracting anything -> {dir, packs}."""
    from pathlib import Path
    base = Path(_need(p, "dir", str))
    packs = []
    if base.is_dir():
        for entry in sorted(base.iterdir()):
            document_path = entry / "pack.json"
            if not entry.is_dir() or not document_path.is_file():
                continue
            item = {"folder": str(entry), "name": entry.name, "version": None, "license": "", "notes": "",
                    "styles": [], "fonts": [], "images": [], "error": None}
            try:
                document = json.loads(document_path.read_text(encoding="utf-8-sig"))
            except (OSError, ValueError) as e:
                item["error"] = "pack.json is not readable: %s" % e
                packs.append(item)
                continue
            if not isinstance(document, dict):
                item["error"] = "pack.json is not a JSON object"
                packs.append(item)
                continue

            def names(key):
                return [str(x.get("name") or "") for x in document.get(key) or [] if isinstance(x, dict)]

            item.update(name=str(document.get("name") or entry.name), version=document.get("version"),
                        license=str(document.get("license") or ""), notes=str(document.get("notes") or ""),
                        styles=[{"name": str(x.get("name") or Path(str(x.get("path") or "")).stem),
                                 "path": str(x.get("path") or "")}
                                for x in document.get("styles") or [] if isinstance(x, dict)],
                        fonts=names("fonts"), images=names("images"))
            packs.append(item)
    return {"dir": str(base), "packs": packs}


@rpc_method("packs_install")
def _packs_install(srv, p):
    """Validate a pack and extract it into `into`; nothing is written before every check passes."""
    path = _need(p, "path", str)
    into = _need(p, "into", str)
    try:
        result = _packs().read_pack(path, into=into)
    except _packs().PackError as e:
        raise _err(e.code, e.message, {"path": path}) from None
    document = result["document"]
    return {"path": path, "into": into, "name": str(document.get("name") or ""), "version": document.get("version"),
            "license": str(document.get("license") or ""), "notes": str(document.get("notes") or ""),
            "styles": [{"name": name, "template": style.get("template")} for name, style in result["styles"].items()],
            "files": sorted(result["files"])}


@rpc_method("packs_export")
def _packs_export(srv, p):
    """Write a pack from saved styles (`styles` = paths of saved-style files) plus a licence -> {path, document}."""
    path = _need(p, "path", str)
    name = _need(p, "name", str)
    listed = p.get("styles")
    if not isinstance(listed, list) or not listed:
        raise _err("INVALID_ARGUMENT", "'styles' must be a non-empty list of saved-style paths", {"param": "styles"})
    styles = []
    for item in listed:
        if not isinstance(item, str):
            raise _err("INVALID_ARGUMENT", "'styles' must be a list of saved-style paths", {"param": "styles"})
        source = _saved_path(item)
        try:
            template = json.loads(source.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as e:
            raise _err("TEMPLATE_UNREADABLE", "cannot read '%s': %s" % (source.name, e), {"path": str(source)}) from e
        if not isinstance(template, dict):
            raise _err("TEMPLATE_UNREADABLE", "'%s' is not a JSON object" % source.name, {"path": str(source)})
        styles.append({"name": str(template.get("name") or source.stem), "template": template.get("template"),
                       "cfg": template.get("cfg") or {}})
    license = p.get("license", "")
    if not isinstance(license, str):
        raise _err("INVALID_ARGUMENT", "'license' must be a string", {"param": "license"})
    notes = p.get("notes", "")
    if not isinstance(notes, str):
        raise _err("INVALID_ARGUMENT", "'notes' must be a string", {"param": "notes"})
    version = p.get("version", 1)
    if isinstance(version, str) and version.strip().isdigit():
        version = int(version.strip())
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise _err("INVALID_ARGUMENT", "'version' must be a positive integer", {"param": "version"})
    for key in ("fonts", "images"):
        if not isinstance(p.get(key) or [], list):
            raise _err("INVALID_ARGUMENT", "'%s' must be a list of file paths" % key, {"param": key})
    try:
        document = _packs().export_pack(path, name, styles, fonts=p.get("fonts") or [], images=p.get("images") or [],
                                       license=license, version=version, notes=notes)
    except _packs().PackError as e:
        raise _err(e.code, e.message, {"path": path}) from None
    return {"path": path, "document": document}


@rpc_method("packs_save_style")
def _packs_save_style(srv, p):
    """An installed pack's style -> a saved style in the gallery (templates/<name>.json). The pack folder is the only place
    a style is read from: `style` is the member path packs_list returned."""
    from pathlib import Path
    base = Path(_need(p, "pack_dir", str)).resolve()
    member = _need(p, "style", str)
    candidate = (base / member).resolve()
    if candidate.parent != (base / "styles") or candidate.suffix.lower() != ".json":
        raise _err("INVALID_ARGUMENT", "'style' must be a *.json file in the pack's styles folder", {"param": "style"})
    if not candidate.is_file():
        raise _err("PACK_MISSING_FILE", "the pack has no style at %s" % member, {"path": str(candidate)})
    try:
        template = json.loads(candidate.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise _err("TEMPLATE_UNREADABLE", "cannot read '%s': %s" % (candidate.name, e), {"path": str(candidate)}) from e
    if not isinstance(template, dict):
        raise _err("TEMPLATE_UNREADABLE", "'%s' is not a JSON object" % candidate.name, {"path": str(candidate)})
    name = p.get("name") or template.get("name") or candidate.stem
    if not isinstance(name, str):
        raise _err("INVALID_ARGUMENT", "'name' must be a string", {"param": "name"})
    overwrite = p.get("overwrite", False)
    if not isinstance(overwrite, bool):
        raise _err("INVALID_ARGUMENT", "'overwrite' must be true or false", {"param": "overwrite"})
    return _write_saved_template(name, template, overwrite)


# ---- entry point ------------------------------------------------------------------------------------------------
def _set_std_handles():
    """P23A, Windows only: point the OS standard handles (GetStdHandle) at the CRT fds 0 / 1 / 2. os.dup2 closes the old
    handles but does not update the OS std handles in a GUI-subsystem / frozen process, so children would inherit dead ones."""
    import msvcrt
    handles = [msvcrt.get_osfhandle(fd) for fd in (0, 1, 2)]
    try:
        from _winapi import SetStdHandle
    except ImportError:                            # CPython's _winapi has no SetStdHandle: same kernel32 call via ctypes
        import ctypes
        from ctypes import wintypes
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.SetStdHandle.argtypes = (wintypes.DWORD, wintypes.HANDLE)
        k32.SetStdHandle.restype = wintypes.BOOL

        def SetStdHandle(which, handle):
            if not k32.SetStdHandle(which & 0xFFFFFFFF, handle):
                raise ctypes.WinError(ctypes.get_last_error())
    SetStdHandle(-10, handles[0])                  # STD_INPUT_HANDLE  -> devnull
    SetStdHandle(-11, handles[1])                  # STD_OUTPUT_HANDLE -> stderr
    SetStdHandle(-12, handles[2])                  # STD_ERROR_HANDLE  -> stderr


def _redirect_std():
    """Duplicate the real stdout fd for the protocol writer, point fd 1 at stderr and fd 0 at the null device.
    Returns (out_fd, in_fd). On Windows the OS standard handles are re-pointed too (a failure there is printed, not fatal)."""
    try:
        sys.stdout.flush()
    except Exception:
        pass
    out_fd = os.dup(1)
    os.dup2(2, 1)                                  # anything that writes to fd 1 now lands on stderr
    in_fd = os.dup(0)
    dn = os.open(os.devnull, os.O_RDONLY)
    os.dup2(dn, 0)                                 # child processes (ffmpeg) can not read our requests
    os.close(dn)
    sys.stdout = sys.stderr
    if os.name == "nt":
        try:
            _set_std_handles()
        except Exception:
            traceback.print_exc()
    return out_fd, in_fd


def serve_main():
    """Run the sidecar until stdin reaches EOF; returns the process exit code (0)."""
    out_fd, in_fd = _redirect_std()
    out = os.fdopen(out_fd, "w", encoding="utf-8", errors="replace", newline="\n")
    inp = os.fdopen(in_fd, "rb")
    try:
        _eng()
    except Exception:
        traceback.print_exc()
    try:
        from mt.fonts import setup_arabic_mode
        setup_arabic_mode("auto")
    except Exception:
        traceback.print_exc()
    srv = Server(out)
    try:
        for raw in inp:
            line = raw.decode("utf-8", "replace").strip().lstrip("\ufeff")
            if line:
                srv.handle(line)
    except KeyboardInterrupt:
        pass
    finally:
        srv.shutdown()
    return 0
