"""mt.templates.t4.warn - Template 4: one-line [!] messages, printed once per render (items are rebuilt per frame / segment)."""
_MSGS = set()


def t4_warn_reset():
    _MSGS.clear()


def t4_warn(msg):
    """Print '   [!] msg' once per render (a warning event while an engine run has an on_event sink)."""
    raw = str(msg).strip()
    msg = "   [!] " + raw
    if msg not in _MSGS:
        _MSGS.add(msg)
        import sys
        _ev = sys.modules.get("mt.engine.events")          # only present when the engine API is in use (never in the CLI)
        if not (_ev and _ev.emit_warning(raw, "t4")):
            print(msg)
