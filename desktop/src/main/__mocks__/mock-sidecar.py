#!/usr/bin/env python3
"""Deterministic mock of `python montage.py --serve` (docs/RPC.md, protocol_version 1). Test-only.

MOCK_MODE: "" (normal) | "badversion" | "exit_early" | "die_after_hello"
"""
import json
import os
import sys
import threading
import time

MODE = os.environ.get("MOCK_MODE", "")
LOCK = threading.Lock()


def send_raw(data):
    with LOCK:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def enc(obj):
    return json.dumps(obj, ensure_ascii=False).encode("utf-8")


def send(obj):
    send_raw(enc(obj) + b"\n")


def ok(rid, result):
    send({"id": rid, "result": result})


def handle(req):
    rid, method, params = req.get("id"), req.get("method"), req.get("params") or {}
    if method == "hello":
        ok(rid, {"name": "mock", "version": "0", "protocol_version": 99 if MODE == "badversion" else 1,
                 "capabilities": [], "methods": [], "ffmpeg": None})
        if MODE == "die_after_hello":
            os._exit(0)
    elif method == "echo":
        ok(rid, params)
    elif method == "pid":
        ok(rid, {"pid": os.getpid()})
    elif method == "sleep":
        time.sleep(params.get("ms", 0) / 1000)
        ok(rid, {"slept": params.get("ms", 0)})
    elif method == "never":
        pass
    elif method == "crash":
        os._exit(3)
    elif method == "fail":
        send({"id": rid, "error": {"code": "INVALID_ARGUMENT", "message": "bad argument", "details": None}})
    elif method == "garbage":
        send_raw(b"not json{\n")
        ok(rid, {"after": "garbage"})
    elif method == "dup":
        ok(rid, {"n": 1})
        ok(rid, {"n": 2})
        ok(99999, {"n": 3})
    elif method == "multi":
        send_raw(enc({"event": "log", "jobId": "j9", "message": "hi"}) + b"\n"
                 + enc({"id": rid, "result": {"multi": True}}) + b"\n")
    elif method == "split":
        line = enc({"id": rid, "result": {"text": "مرحبا"}})
        cut = line.index("م".encode("utf-8")) + 1  # inside a 2-byte character
        send_raw(line[:cut])
        time.sleep(0.08)
        send_raw(line[cut:] + b"\n")
    elif method == "emit_event":
        jid = params.get("jobId", "j1")
        ok(rid, {"jobId": jid, "state": "queued", "position": 0})
        send({"event": "progress", "jobId": jid, "pct": 50.0})
        send({"event": "state", "jobId": jid, "state": "done"})
    else:
        send({"id": rid, "error": {"code": "METHOD_NOT_FOUND", "message": "unknown method " + str(method),
                                   "details": None}})


def main():
    sys.stderr.write("mock stderr ready\n")
    sys.stderr.flush()
    if MODE == "exit_early":
        sys.exit(2)
    for raw in sys.stdin.buffer:
        raw = raw.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw.decode("utf-8"))
        except ValueError:
            continue
        threading.Thread(target=handle, args=(req,), daemon=True).start()


if __name__ == "__main__":
    main()
