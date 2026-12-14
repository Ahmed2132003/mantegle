"""mt.engine.api - clean programmatic API around the existing engine (P02).

Thin wrappers only: every call delegates to the existing functions (mt.render._load_job / render / render_still,
mt.common.probe, mt.common.TEMPLATE_REGISTRY). While an engine call runs, builtins.input is replaced so that any
interactive prompt reached directly or indirectly (mt.common.ask / yn / ...) raises EngineError("PROMPT_IN_ENGINE").
render_job(on_event=, cancel=) emits structured events / honours a CancelToken (P03, see mt.engine.events)."""
import builtins
import contextlib
import copy
import os
import traceback
from pathlib import Path

from mt import common as _common
from mt import render as _r
from mt.engine import events as _ev
from mt import templates as _templates  # noqa: F401  (importing mt.templates fills TEMPLATE_REGISTRY)


class EngineError(Exception):
    """Engine failure with a stable machine code, a human message and a details dict (JSON-friendly values)."""

    def __init__(self, code, message=None, details=None):
        self.code = str(code)
        self.message = str(message) if message not in (None, "") else self.code
        self.details = dict(details) if details else {}
        super().__init__(self.code, self.message, self.details)

    def __str__(self):
        return f"{self.code}: {self.message}"


@contextlib.contextmanager
def _no_prompts():
    saved = builtins.input

    def _blocked(*args, **kwargs):
        raise EngineError("PROMPT_IN_ENGINE", "an interactive prompt was reached inside an engine call",
                          {"prompt": str(args[0]) if args else ""})
    builtins.input = _blocked
    try:
        yield
    finally:
        builtins.input = saved


def _guarded(code, fn, *args, **kwargs):
    """Run fn with prompts blocked; any failure other than EngineError becomes EngineError(code, ...)."""
    with _no_prompts():
        try:
            return fn(*args, **kwargs)
        except EngineError:
            raise
        except SystemExit as e:
            raise EngineError("ENGINE_EXIT", f"the engine tried to exit ({e.code})", {"exit": str(e.code)}) from e
        except Exception as e:
            raise EngineError(code, str(e), {"type": type(e).__name__, "traceback": traceback.format_exc()}) from e


def _require_media_tools():
    if not (_common.FFMPEG and _common.FFPROBE):
        raise EngineError("FFMPEG_MISSING", "FFmpeg / ffprobe were not found on this computer")


def load_job(path_or_dict):
    """A job dict from a *_job.json path (same normalisation as the CLI --job) or a copy of a dict. Raises EngineError."""
    if isinstance(path_or_dict, dict):
        return copy.deepcopy(path_or_dict)     # dicts are taken as already normalised (no legacy-file migration)
    if not isinstance(path_or_dict, (str, os.PathLike)):
        raise EngineError("JOB_INVALID", "load_job expects a file path or a job dict",
                          {"type": type(path_or_dict).__name__})
    p = Path(path_or_dict)
    if not p.is_file():
        raise EngineError("JOB_NOT_FOUND", f"job file not found: {p}", {"path": str(p)})
    with _no_prompts():
        try:
            return _r._load_job(str(p))
        except KeyError as e:
            raise EngineError("JOB_INVALID", f"job is missing the required field {e}", {"path": str(p)}) from e
        except (ValueError, TypeError) as e:
            raise EngineError("JOB_INVALID", str(e), {"path": str(p)}) from e


def _run_render(cfg):
    try:
        return _r.render(cfg)
    except _ev.RenderCancelled as e:           # a cancel is not a render failure: its own code, never RENDER_FAILED
        raise EngineError("CANCELLED", "the render was cancelled", {}) from e


def render_job(cfg, *, on_event=None, cancel=None, preset=None, encoder=None, best_quality=False):
    """Render the video of a job dict exactly like the CLI; returns cfg['output'].
    on_event(event_dict): structured events (mt.engine.events). With on_event=None and cancel=None nothing is captured
    or emitted: identical to the old behaviour.
    cancel: an mt.engine.CancelToken. Once cancelled, ffmpeg is terminated (killed after 2 s), the temp folders are
    removed and EngineError("CANCELLED") is raised. Every EngineError also reaches on_event as an error event {code, message}.
    An exception raised by on_event itself stops the render (ffmpeg stopped, temp folders removed) and is re-raised unchanged."""
    ctx = _ev.RunContext(on_event, cancel)
    try:
        if not isinstance(cfg, dict):
            raise EngineError("JOB_INVALID", "render_job expects a job dict", {"type": type(cfg).__name__})
        _require_media_tools()
        if preset is not None or encoder is not None or best_quality:      # P21: export preset / encoder preference
            from mt.engine import export as _xp
            cfg = _xp.apply_options(cfg, preset, encoder, best_quality)
        if on_event is None and cancel is None:
            _guarded("RENDER_FAILED", _run_render, cfg)
        else:
            with ctx.activate():
                _guarded("RENDER_FAILED", _run_render, cfg)
                ctx.finish_progress()
                ctx.done(cfg.get("output"))
    except _ev.CallbackError as e:
        raise e.original from None
    except EngineError as e:
        if on_event is not None and not ctx.callback_failed:
            on_event(_ev.error_event(e.code, e.message, e.details))
        raise
    return cfg.get("output")


def render_still(cfg, t, out_path, cache_dir=None):
    """ONE png of the composite at time t seconds (no video encoding); returns out_path."""
    if not isinstance(cfg, dict):
        raise EngineError("JOB_INVALID", "render_still expects a job dict", {"type": type(cfg).__name__})
    try:
        t = float(t)
    except (TypeError, ValueError):
        raise EngineError("INVALID_ARGUMENT", "t must be a number of seconds", {"t": repr(t)})
    if cache_dir is not None:                  # P10: sha256-cached still (cache_dir=None = exactly the old behaviour)
        from mt.engine import timeline as _tl
        return _tl.cached_still_to(cfg, t, out_path, cache_dir)
    _guarded("STILL_FAILED", _r.render_still, dict(cfg), str(out_path), t)
    return str(out_path)


def export_timeline(cfg, *, cache_dir=None):
    """P10: {'canvas','duration','background_png','foreground_png','items','caption_groups',...} for the GUI (see mt.engine.timeline)."""
    from mt.engine import timeline as _tl
    return _tl.export_timeline(cfg, cache_dir=cache_dir)


def render_preview(cfg, t0, t1, scale, *, cache_dir=None, cancel=None):
    """P10: short low-res mp4 of [t0, t1] -> {'path','duration','w','h','fps','frames','cached',...} (see mt.engine.timeline)."""
    from mt.engine import timeline as _tl
    return _tl.render_preview(cfg, t0, t1, scale, cache_dir=cache_dir, cancel=cancel)


def probe_media(path):
    """{'w','h','fps' (float),'fps_num','fps_den','duration','audio'} of a media file (wraps mt.common.probe)."""
    p = Path(str(path))
    if not p.is_file():
        raise EngineError("MEDIA_NOT_FOUND", f"media file not found: {p}", {"path": str(p)})
    _require_media_tools()
    info = _guarded("PROBE_FAILED", _common.probe, str(p))
    fps = info["fps"]
    return {"w": info["w"], "h": info["h"], "fps": float(fps), "fps_num": fps.numerator, "fps_den": fps.denominator,
            "duration": info["duration"], "audio": info["audio"]}


def list_templates(include_saved=False):
    """The built-in templates [{'id','name','desc','coming_soon'}] sorted by id (1-5).
    include_saved=True appends one entry per saved templates/*.json: the same keys ('id' = the template it opens with) plus
    'saved': True, 'path', 'status' ('ok' | 'warning' | 'invalid') and 'issues' (list of dicts)."""
    reg = _common.TEMPLATE_REGISTRY
    out = [{"id": i, "name": reg[i]["name"], "desc": reg[i]["desc"], "coming_soon": bool(reg[i].get("coming_soon"))}
           for i in sorted(reg)]
    return out + _saved_entries() if include_saved else out


def get_manifest(template_id):
    """The form manifest (dict, format: see mt.engine.manifest) of a template: get_manifest(5) = Template 4. A fresh dict on every call.
    Raises EngineError: MANIFEST_UNKNOWN_TEMPLATE (no manifest for that id; never another template's), MANIFEST_MISSING,
    MANIFEST_UNREADABLE or MANIFEST_INVALID (details['issues'] lists the problems)."""
    from mt.engine import manifest as _mf
    try:
        return _mf.load_manifest(template_id)
    except _mf.ManifestError as e:
        raise EngineError(e.code, e.message, e.details) from None


def _saved_entries():
    from mt import ask as _ask
    from mt.engine import schema as _schema
    try:
        saved = _ask._saved_templates()
    except OSError:
        return []
    out = []
    for path, tid in saved:
        issues = _schema.validate_template_file(path)
        out.append({"id": tid, "name": path.stem, "desc": "", "coming_soon": False, "saved": True, "path": str(path),
                    "status": _schema.template_status(issues), "issues": [i._asdict() for i in issues]})
    return out


def apply_brand(job, brand, template_id=None):
    """A brand kit applied to a job through its template's manifest (P52).

    -> {"job": <new job>, "applied": [...], "skipped": [...]}. Raises EngineError when the job's template has no manifest,
    so a caller knows the brand could not be placed rather than silently getting the job back unchanged."""
    from mt.engine import packs as _packs
    tid = template_id if template_id is not None else (job or {}).get("template", 1)
    try:
        manifest = get_manifest(int(tid))
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError("BRAND_NO_TEMPLATE", "the job has no template to apply a brand to", {"error": str(exc)}) from exc
    try:
        return _packs.apply_brand_kit(job, brand, manifest)
    except _packs.PackError as exc:
        raise EngineError(exc.code, exc.message) from None


def read_pack(path, into=None):
    """A pack validated (and optionally extracted): mt.engine.packs.read_pack, with its errors as EngineError."""
    from mt.engine import packs as _packs
    try:
        return _packs.read_pack(path, into=into)
    except _packs.PackError as exc:
        raise EngineError(exc.code, exc.message) from None
