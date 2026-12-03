"""P14 check: spawn the mt.rpc.server sidecar over stdio and exercise the migrate_job method.

Usage (from anywhere): python tools/mt_p14_migrate_check.py   -> prints OK and exits 0; any failure exits 1."""
import json
import subprocess
import sys
import threading
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
BOOT = "import sys; from mt.rpc.server import serve_main; sys.exit(serve_main())"


def main():
    proc = subprocess.Popen([sys.executable, "-c", BOOT], cwd=str(BASE), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            text=True, encoding="utf-8", bufsize=1)
    watchdog = threading.Timer(60, proc.kill)
    watchdog.daemon = True
    watchdog.start()
    ids = iter(range(1, 1000))

    def call(method, params=None):
        rid = next(ids)
        proc.stdin.write(json.dumps({"id": rid, "method": method, "params": params or {}}) + "\n")
        proc.stdin.flush()
        while True:
            line = proc.stdout.readline()
            if not line:
                raise AssertionError("the sidecar closed stdout before answering " + method)
            msg = json.loads(line)
            if msg.get("id") == rid:
                return msg

    try:
        hello = call("hello")["result"]
        assert hello["protocol_version"] == 1, hello
        assert "migrate_job" in hello["methods"], hello["methods"]

        old = {"canvas": [1080, 1920], "output": "o.mp4", "template_id": 3}          # v0: pre-S4 Custom job
        r = call("migrate_job", {"job": old})["result"]
        assert (r["from_version"], r["to_version"], r["migrated"]) == (0, 1, True), r
        assert r["job"]["schema_version"] == 1 and r["job"]["template_id"] == 4, r

        real_t3 = {"canvas": [1080, 1920], "output": "o.mp4", "template_id": 3, "t3": {}}
        r = call("migrate_job", {"job": real_t3})["result"]
        assert r["migrated"] is True and r["job"]["template_id"] == 3, r             # a real Template 3 job is kept

        current = {"schema_version": 1, "canvas": [1, 1], "output": "o.mp4"}
        r = call("migrate_job", {"job": current})["result"]
        assert (r["from_version"], r["to_version"], r["migrated"]) == (1, 1, False) and r["job"] == current, r

        newer = {"schema_version": 99, "canvas": [1, 1], "output": "o.mp4", "template_id": 3}
        r = call("migrate_job", {"job": newer})["result"]
        assert (r["from_version"], r["to_version"], r["migrated"]) == (99, 99, False), r
        assert r["job"] == newer, "a newer schema_version must come back unchanged"

        for bad in ({}, {"job": "x_job.json"}, {"job": [1]}):
            err = call("migrate_job", bad).get("error")
            assert err and err["code"] == "INVALID_ARGUMENT", (bad, err)
        print("OK")
        return 0
    except AssertionError as e:
        print("FAIL:", e)
        return 1
    finally:
        try:
            proc.stdin.close()
            proc.wait(timeout=30)
        except Exception:
            proc.kill()
        watchdog.cancel()


if __name__ == "__main__":
    sys.exit(main())
