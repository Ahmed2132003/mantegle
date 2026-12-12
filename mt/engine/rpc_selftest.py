"""mt.engine.rpc_selftest - body of the P11 selftest (registered in mt/selftest.py): spawns `python montage.py --serve`
and talks NDJSON to it. `python -m mt.engine.rpc_selftest [--quick]` runs it alone (--quick = no render tests)."""
import json
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

MONTAGE = Path(__file__).resolve().parents[2] / "montage.py"
METHODS = ("hello", "list_templates", "get_manifest", "get_schema", "validate", "probe", "make_proxy", "thumbnails",
           "waveform", "export_timeline", "render_still", "render_preview", "render_timeline_proxy", "render", "cancel", "probe_stabilisation")
TERM = ("done", "error", "cancelled")


class _Cli:
    def __init__(self, root):
        self.errf = open(Path(root) / "stderr.txt", "wb")
        self.p = subprocess.Popen([sys.executable, str(MONTAGE), "--serve"], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=self.errf, cwd=str(MONTAGE.parent))
        self.q, self.msgs, self.bad, self.n = queue.Queue(), [], [], 0
        self.pump = threading.Thread(target=self._pump, daemon=True)
        self.pump.start()

    def _pump(self):
        for raw in self.p.stdout:
            self.q.put(raw)

    def _take(self, raw):
        try:
            m = json.loads(raw.decode("utf-8"))
        except ValueError:
            self.bad.append(raw)
            return
        if isinstance(m, dict):
            self.msgs.append(m)
        else:
            self.bad.append(raw)

    def raw(self, data):
        self.p.stdin.write(data)
        self.p.stdin.flush()

    def wait(self, pred, timeout=25.0):
        end, i = time.time() + timeout, 0
        while True:
            while i < len(self.msgs):
                m = self.msgs[i]
                i += 1
                if pred(m):
                    return m
            left = end - time.time()
            if left <= 0:
                return None
            try:
                self._take(self.q.get(timeout=left))
            except queue.Empty:
                return None

    def send(self, method, params=None):
        self.n += 1
        self.raw((json.dumps({"id": self.n, "method": method, "params": params or {}}) + "\n").encode("utf-8"))
        return self.n

    def call(self, method, params=None, timeout=25.0):
        rid = self.send(method, params)
        return self.wait(lambda m: m.get("id") == rid, timeout) or {"error": {"code": "TIMEOUT"}}

    def state(self, jid, states, timeout=25.0):
        return self.wait(lambda m: m.get("event") == "state" and m.get("jobId") == jid and m.get("state") in states,
                         timeout)

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(30)
        except Exception:
            self.p.kill()
        self.pump.join(5)
        while not self.q.empty():
            self._take(self.q.get())
        self.errf.close()
        return self.p.returncode


def _clip(path, secs):
    from mt import common
    subprocess.run([str(common.FFMPEG), "-y", "-v", "error", "-f", "lavfi", "-i",
                    f"testsrc=size=320x240:rate=25:duration={secs}", "-f", "lavfi", "-i",
                    f"sine=frequency=440:duration={secs}", "-shortest", "-pix_fmt", "yuv420p", str(path)],
                   check=True, timeout=90)


def _job_cfg(root, video, name):
    from mt.engine.timeline_selftest import _cfg
    cfg = _cfg(root, video, plain=True)
    cfg["output"] = str(Path(root) / name)
    return cfg


def run_p11(rec, quick=False):
    from mt import common
    root = Path(tempfile.mkdtemp(prefix="mt_p11_"))
    c = None
    try:
        c = _Cli(root)
        _body(rec, c, root, quick or not (common.FFMPEG and common.FFPROBE))
        if not quick and not (common.FFMPEG and common.FFPROBE):
            rec("P11-SKIP", True, "ffmpeg not found: render tests skipped")
    except Exception as e:
        rec("P11-CRASH", False, f"{type(e).__name__}: {e}")
    finally:
        if c is not None:
            rc = c.close()
            rec("P11-EOF", rc == 0, f"exit code {rc}")
            rec("P11-05 NDJSON", not c.bad and all(("id" in m) != ("event" in m) for m in c.msgs),
                f"{len(c.bad)} non-JSON stdout lines")
            rec("P11-12 STDERR", not c.bad, "stdout carried only protocol lines")
        shutil.rmtree(root, ignore_errors=True)


def _body(rec, c, root, quick):
    r = c.call("hello")
    h = r.get("result") or {}
    rec("P11-01 HELLO", h.get("protocol_version") == 1 and bool(h.get("version"))
        and "async_render" in h.get("capabilities", []), str(r)[:200])
    r = c.call("validate", {"job": {"junk": 1}})
    res = r.get("result") or {}
    rec("P11-02 VALIDATE", ("error" in r and r["error"].get("code") != "TIMEOUT")
        or (res.get("valid") is False and bool(res.get("issues"))), str(r)[:200])
    c.raw(b"{not json\n")
    m = c.wait(lambda m: m.get("id") is None and (m.get("error") or {}).get("code") == "PARSE_ERROR")
    rec("P11-03 MALFORMED", m is not None and "result" in c.call("hello"), "server survived bad JSON")
    r = c.call("no_such_method")
    rec("P11-04 UNKNOWN", (r.get("error") or {}).get("code") == "METHOD_NOT_FOUND", str(r)[:200])
    lt = c.call("list_templates")
    gm = c.call("get_manifest", {"template_id": 1})
    cu = c.call("cancel", {"jobId": "nope"})
    rec("P11-11 DISPATCH", set(METHODS) <= set(h.get("methods", [])) and bool((lt.get("result") or {}).get("templates"))
        and ("result" in gm or str((gm.get("error") or {}).get("code", "")).startswith("MANIFEST"))
        and (cu.get("error") or {}).get("code") == "JOB_NOT_FOUND", str((lt, gm, cu))[:300])
    from mt import common
    from mt.render import vidstab_available
    cap = c.call("probe_stabilisation")
    expected = bool(common.FFMPEG and common.FFPROBE and vidstab_available())
    rec("P44Q-VIDSTAB-RPC", (cap.get("result") or {}).get("available") is expected, str(cap))
    if quick:
        return
    big, small = root / "big.mp4", root / "small.mp4"
    _clip(big, 120)
    _clip(small, 1.5)
    # cancel: an active render and a queued one
    jl = c.call("render", {"job": _job_cfg(root, big, "L.mp4")})["result"]["jobId"]
    jx = c.call("render", {"job": _job_cfg(root, big, "X.mp4")})["result"]["jobId"]
    rx = c.call("cancel", {"jobId": jx})
    c.state(jl, ("running",), 30)
    rl = c.call("cancel", {"jobId": jl})
    tl = c.state(jl, TERM, 30)
    rec("P11-08 CANCEL", (rx.get("result") or {}).get("state") == "cancelled" and (rl.get("result") or {}).get("cancelled")
        and tl is not None and tl["state"] == "cancelled"
        and not any(m.get("event") == "state" and m.get("jobId") == jx and m.get("state") == "running" for m in c.msgs),
        str((rx, rl, tl))[:300])
    # render + progress
    out1 = root / "o1.mp4"
    j1 = c.call("render", {"job": _job_cfg(root, small, "o1.mp4")})["result"]["jobId"]
    d1 = c.wait(lambda m: m.get("event") == "done" and m.get("jobId") == j1, 90)
    c.state(j1, TERM, 30)
    rec("P11-06 RENDER", d1 is not None and out1.is_file() and out1.stat().st_size > 0, str(d1))
    rec("P11-07 PROGRESS", any(m.get("event") == "progress" and m.get("jobId") == j1 for m in c.msgs), "no progress events")
    # recovery: a failing job first, then a good one
    jb = c.call("render", {"job": {"junk": 1}})["result"]["jobId"]
    jg = c.call("render", {"job": _job_cfg(root, small, "o2.mp4")})["result"]["jobId"]
    tb, tg = c.state(jb, TERM, 60), c.state(jg, TERM, 90)
    rec("P11-10 RECOVERY", tb is not None and tb["state"] == "error" and tg is not None and tg["state"] == "done",
        str((tb, tg)))
    # queue: never two running at once (all state events of the session)
    running, mx = set(), 0
    for m in c.msgs:
        if m.get("event") == "state":
            if m["state"] == "running":
                running.add(m["jobId"])
                mx = max(mx, len(running))
            else:
                running.discard(m["jobId"])
    rec("P11-09 QUEUE", mx == 1, f"max concurrent running = {mx}")


if __name__ == "__main__":
    bad = []

    def _rec(name, ok, detail=""):
        print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))
        if not ok:
            bad.append(name)
    run_p11(_rec, quick="--quick" in sys.argv)
    sys.exit(1 if bad else 0)
