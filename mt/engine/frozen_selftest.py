"""mt.engine.frozen_selftest - P23A: frozen-mode path resolution (simulated; runs on any OS)."""
import os
import shutil
import sys
import tempfile
from pathlib import Path


def run_p23a(rec):
    from mt import common
    from mt.engine.schema import SCHEMA_PATH
    saved = {k: getattr(sys, k) for k in ("frozen", "_MEIPASS") if hasattr(sys, k)}
    tmp = Path(tempfile.mkdtemp(prefix="mt_p23a_")).resolve()

    def check(name, ok, detail=""):
        rec("P23A " + name, "PASS" if ok else "FAIL", "" if ok else str(detail))

    try:
        repo = Path(common.__file__).resolve().parent.parent
        check("source-run root unchanged", common.resource_root() == repo and common.BASE == repo,
              common.resource_root())
        check("source-run schema path", SCHEMA_PATH == repo / "schema" / "job.schema.json", SCHEMA_PATH)
        tool = tmp / "bin" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        tool.parent.mkdir()
        tool.write_bytes(b"")
        sys.frozen = True
        sys._MEIPASS = str(tmp)
        check("frozen root = _MEIPASS", common.resource_root() == tmp, common.resource_root())
        found = common._find_tool("ffmpeg")
        check("frozen bundled ffmpeg wins over PATH", found == str(tool), found)
    finally:
        for key in ("frozen", "_MEIPASS"):
            if key in saved:
                setattr(sys, key, saved[key])
            elif hasattr(sys, key):
                delattr(sys, key)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    rows = []
    run_p23a(lambda name, status, detail="": rows.append((name, status, detail)))
    for row in rows:
        print(" | ".join(row))
    sys.exit(1 if any(r[1] == "FAIL" for r in rows) else 0)
