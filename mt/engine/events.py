"""mt.engine.events - structured engine events, progress tracking and cancellation (P03).

An event is a plain JSON-friendly dict: {"type": <one of EVENT_TYPES>, "ts": <unix seconds>, ...fields of EVENT_SCHEMA[type]}
    log      {message}
    progress {pct 0..100 (never decreases, 100 only as the very last progress), t_out s, fps, eta s}  (t_out/fps/eta may be None)
    warning  {message, source}   source: "t3" | "t4" | "engine" ("[!]" lines)
    error    {code, message[, details]}   code = EngineError.code ("CANCELLED" when the caller cancelled)
    done     {output}
Nothing here imports the rest of mt, so any module can import it lazily. The run context is process-global (like the
P02 input guard): never run two engine renders at the same time."""
import contextlib
import io
import re
import threading
import time

EVENT_TYPES = ("log", "progress", "warning", "error", "done")
_NUM = (int, float)
_NONE = type(None)
EVENT_SCHEMA = {
    "log": {"message": (str,)},
    "progress": {"pct": _NUM, "t_out": _NUM + (_NONE,), "fps": _NUM + (_NONE,), "eta": _NUM + (_NONE,)},
    "warning": {"message": (str,), "source": (str,)},
    "error": {"code": (str,), "message": (str,)},
    "done": {"output": (str, _NONE)},
}
EVENT_OPTIONAL = {"error": {"details": (dict,)}}


def validate_event(ev):
    """List of schema problems of an event dict (empty list = valid)."""
    if not isinstance(ev, dict):
        return ["event is not a dict"]
    t = ev.get("type")
    if t not in EVENT_SCHEMA:
        return [f"unknown event type {t!r}"]
    probs = []
    if isinstance(ev.get("ts"), bool) or not isinstance(ev.get("ts"), _NUM):
        probs.append(f"{t}: 'ts' must be a number")
    opt = EVENT_OPTIONAL.get(t, {})
    for k, types in list(EVENT_SCHEMA[t].items()) + [(k, v) for k, v in opt.items() if k in ev]:
        if k not in ev:
            probs.append(f"{t}: missing '{k}'")
        elif isinstance(ev[k], bool) or not isinstance(ev[k], types):
            probs.append(f"{t}: '{k}' has the wrong type ({type(ev[k]).__name__})")
    for k in ev:
        if k not in ("type", "ts") and k not in EVENT_SCHEMA[t] and k not in opt:
            probs.append(f"{t}: unexpected field '{k}'")
    return probs


def make_event(type_, **fields):
    """A validated event dict (ValueError when it does not follow the schema)."""
    ev = dict({"type": type_, "ts": round(time.time(), 3)}, **fields)
    probs = validate_event(ev)
    if probs:
        raise ValueError("; ".join(probs))
    return ev


def _f(v, nd=3):
    return None if v is None else round(float(v), nd)


def log_event(message):
    return make_event("log", message=str(message))


def progress_event(pct, t_out=None, fps=None, eta=None):
    return make_event("progress", pct=_f(pct, 1), t_out=_f(t_out), fps=_f(fps, 2), eta=_f(eta, 1))


def warning_event(message, source="engine"):
    return make_event("warning", message=str(message), source=str(source))


def error_event(code, message, details=None):
    f = {"code": str(code), "message": str(message)}
    if details:
        f["details"] = dict(details)
    return make_event("error", **f)


def done_event(output):
    return make_event("done", output=None if output is None else str(output))


class RenderCancelled(Exception):
    """Raised inside the render when its CancelToken was cancelled (mt.engine.api turns it into EngineError CANCELLED)."""


class CallbackError(BaseException):
    """An on_event callback raised. BaseException on purpose: no `except Exception` inside the engine can swallow it;
    mt.engine.api.render_job re-raises .original unchanged."""

    def __init__(self, original):
        super().__init__(original)
        self.original = original


class CancelToken:
    """Thread-safe cancel flag handed to render_job(cancel=...). The render polls it (every frame / every 0.1 s)."""

    def __init__(self):
        self._ev = threading.Event()

    def cancel(self):
        self._ev.set()

    @property
    def cancelled(self):
        return self._ev.is_set()

    def is_set(self):
        return self._ev.is_set()

    def wait(self, timeout=None):
        return self._ev.wait(timeout)

    def raise_if_cancelled(self):
        if self._ev.is_set():
            raise RenderCancelled("the render was cancelled")


_CTX = None


def current():
    """The active RunContext (an engine render with on_event/cancel is running) or None."""
    return _CTX


def emit_warning(message, source="engine"):
    """Route a warning to the active run. True = routed as an event (caller must not print it), False = no event sink."""
    ctx = _CTX
    if ctx is None or ctx.on_event is None:
        return False
    ctx.warning(message, source)
    return True


class _LineTap(io.TextIOBase):
    """stdout replacement while an event sink is active: '[!]' lines -> warning events, other lines -> log events."""

    def __init__(self, ctx):
        super().__init__()
        self._ctx = ctx
        self._buf = ""

    def writable(self):
        return True

    def write(self, s):
        s = str(s)
        parts = re.split(r"[\r\n]", self._buf + s)
        self._buf = parts.pop()
        for p in parts:
            self._line(p)
        return len(s)

    def flush(self):
        pass

    def finish(self):
        rest, self._buf = self._buf, ""
        self._line(rest)

    def _line(self, text):
        text = text.strip()
        if not text:
            return
        if "[!]" in text:
            self._ctx.warning(text.split("[!]", 1)[1].strip() or text, "engine")
        else:
            self._ctx.log(text)


class RunContext:
    """State of one render_job call: the callback, the CancelToken, the monotonic progress and the warning de-duplication."""

    def __init__(self, on_event=None, cancel=None):
        self.on_event, self.cancel = on_event, cancel
        self.callback_failed = False
        self.out_duration = None
        self._seen = set()
        self._last_pct, self._last_t, self._last_fps = -1.0, 0.0, None
        self._t0 = time.monotonic()

    def emit(self, ev):
        if self.on_event is None:
            return
        try:
            self.on_event(ev)
        except Exception as e:
            self.callback_failed = True
            raise CallbackError(e) from e

    def log(self, message):
        if self.on_event is not None:
            self.emit(log_event(message))

    def warning(self, message, source="engine"):
        msg = re.sub(r"^\s*\[!\]\s*", "", str(message)).strip()
        if msg and msg not in self._seen:          # the same text arriving through two routes is one warning
            self._seen.add(msg)
            self.emit(warning_event(msg, source))

    def done(self, output):
        self.emit(done_event(output))

    def check_cancel(self):
        if self.cancel is not None and self.cancel.cancelled:
            raise RenderCancelled("the render was cancelled")

    def progress(self, pct, t_out=None, fps=None, final=False):
        """pct never decreases; values from ffmpeg are capped at 99.9 - only finish_progress() reaches 100."""
        try:
            pct = float(pct)
        except (TypeError, ValueError):
            return
        if pct != pct:
            return
        if final:
            if self._last_pct >= 100.0:
                return
            pct = 100.0
        else:
            pct = round(max(0.0, min(99.9, pct)), 1)
            if pct <= self._last_pct:
                return
        self._last_pct = pct
        if t_out is not None:
            self._last_t = float(t_out)
        if fps is not None:
            self._last_fps = fps
        eta = round((time.monotonic() - self._t0) * (100.0 - pct) / pct, 1) if pct > 0 else None
        self.emit(progress_event(pct, t_out, fps, eta))

    def finish_progress(self):
        self.progress(100.0, self.out_duration if self.out_duration is not None else self._last_t, self._last_fps, final=True)

    @contextlib.contextmanager
    def activate(self):
        global _CTX
        prev, _CTX = _CTX, self
        tap = _LineTap(self) if self.on_event is not None else None
        try:
            if tap is None:
                yield self
            else:
                with contextlib.redirect_stdout(tap):
                    yield self
        finally:
            _CTX = prev
            if tap is not None and not self.callback_failed:
                tap.finish()
