"""mt.engine.settings_selftest - body of the P53 selftest (registered in mt/selftest.py).

The settings panel promises that an ffmpeg path chosen in the app is the one the engine runs. That promise lives in
`mt.common._find_tool`, so this checks it directly: the override wins when it points at a real file, a folder is accepted
with the platform's executable name added, and a path that is not there is ignored rather than breaking every render.
"""
import os
import shutil
import tempfile
from pathlib import Path

from mt import common


def _with_env(name, value, fn):
    keep = os.environ.get(name)
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value
    try:
        return fn()
    finally:
        if keep is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = keep


def run_p53(rec):
    work = Path(tempfile.mkdtemp(prefix="p53_"))
    try:
        exe = "ffmpeg" + (".exe" if os.name == "nt" else "")
        chosen = work / exe
        chosen.write_bytes(b"#!/bin/sh\nexit 0\n")
        got = _with_env("MANTEGLE_FFMPEG", str(chosen), lambda: common._find_tool("ffmpeg"))
        rec("P53 settings: the chosen ffmpeg path is the one the engine uses",
            "PASS" if got == str(chosen) else "FAIL", "chosen=%s got=%s" % (chosen, got))

        got = _with_env("MANTEGLE_FFMPEG", str(work), lambda: common._find_tool("ffmpeg"))
        rec("P53 settings: a folder is accepted and the executable name added",
            "PASS" if got == str(chosen) else "FAIL", "got=%s" % got)

        missing = work / "nope" / exe
        got = _with_env("MANTEGLE_FFMPEG", str(missing), lambda: common._find_tool("ffmpeg"))
        rec("P53 settings: a path that is not there falls back to the normal search",
            "PASS" if got != str(missing) else "FAIL", "got=%s" % got)

        got = _with_env("MANTEGLE_FFPROBE", str(chosen), lambda: common._find_tool("ffprobe"))
        rec("P53 settings: ffprobe has its own override",
            "PASS" if got == str(chosen) else "FAIL", "got=%s" % got)

        got = _with_env("MANTEGLE_FFMPEG", None, lambda: common._find_tool("ffmpeg"))
        rec("P53 settings: with no override the search is unchanged",
            "PASS" if got == common.FFMPEG else "FAIL", "got=%s default=%s" % (got, common.FFMPEG))

        # hello reports the paths in use, which is what the panel and the diagnostics bundle read
        from mt.rpc import server

        class FakeServer:
            """The handler never uses the server object."""

        hello = server.REGISTRY["hello"][0](FakeServer(), {})
        ok = "ffmpeg_path" in hello and "ffprobe_path" in hello and hello["ffmpeg"] == bool(hello["ffmpeg_path"] and hello["ffprobe_path"])
        rec("P53 settings: hello reports the ffmpeg paths in use", "PASS" if ok else "FAIL",
            "ffmpeg_path=%s ffprobe_path=%s" % (hello.get("ffmpeg_path"), hello.get("ffprobe_path")))

        ok = hello.get("arabic_mode") in ("raqm", "reshape") and hello.get("raqm") == (hello.get("arabic_mode") == "raqm")
        rec("P53 settings: hello reports the Arabic shaping mode the wizard shows", "PASS" if ok else "FAIL",
            "arabic_mode=%s raqm=%s" % (hello.get("arabic_mode"), hello.get("raqm")))
    finally:
        shutil.rmtree(work, ignore_errors=True)
