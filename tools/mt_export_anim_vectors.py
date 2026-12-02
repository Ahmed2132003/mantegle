#!/usr/bin/env python3
"""Export reference vectors of mt.anim / mt.draw.Item.progress as deterministic JSON.

  python tools/mt_export_anim_vectors.py              -> JSON on stdout
  python tools/mt_export_anim_vectors.py --out FILE   -> JSON written to FILE
"""
import argparse
import ast
import contextlib
import inspect
import json
import sys
import textwrap
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
with contextlib.redirect_stdout(sys.stderr):  # keep stdout pure JSON
    from mt import anim
    from mt.draw import Item

CANVASES = [(1080, 1920), (1920, 1080)]
UNKNOWN = ["", "bogus", "FADE", "wipe"]
# every point where some preset changes branch or saturates
EDGES = [-1.0, 0.0, 0.2, 0.25, 1 / 3.5, 1 / 2.75, 0.4, 0.5, 2 / 2.75, 2.5 / 2.75, 1.0]
EPS = 1e-9


def samples():
    values = {i / 20 for i in range(-30, 31)}
    for edge in EDGES:
        values.update((edge - EPS, edge, edge + EPS))
    return sorted(values)


def presets():
    """Every preset name anim_state compares against (read from its source), plus ANIMS."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(anim.anim_state)))
    found = set(anim.ANIMS)
    for node in ast.walk(tree):
        if isinstance(node, ast.Compare) and isinstance(node.left, ast.Name) and node.left.id == "name":
            for comp in node.comparators:
                for sub in ast.walk(comp):
                    if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
                        found.add(sub.value)
    return sorted(found)


def easing_vectors():
    rows = []
    for p in samples():
        rows.append({"fn": "out_cubic", "p": p, "s": None, "expected": anim._out_cubic(p)})
        rows.append({"fn": "out_back", "p": p, "s": None, "expected": anim._out_back(p)})
        rows.append({"fn": "out_back", "p": p, "s": 1.1, "expected": anim._out_back(p, 1.1)})
        rows.append({"fn": "out_bounce", "p": p, "s": None, "expected": anim._out_bounce(p)})
    return rows


def state_vectors(names):
    return [{"name": n, "p": p, "w": w, "h": h, "expected": list(anim.anim_state(n, p, w, h))}
            for n in names for w, h in CANVASES for p in samples()]


def progress_vectors():
    # (start, end, anim_dur)
    timings = [(1.0, 4.0, 0.5), (0.0, 1.0, 5.0), (1.0, 4.0, 0.0), (1.0, 4.0, -0.5),
               (1.0, 4.0, 1e-6), (1.0, 4.0, 2e-6), (2.0, 2.0, 0.5), (3.0, 2.0, 0.5)]
    rows = []
    for start, end, dur in timings:
        for out in (True, False):
            length = end - start
            d = min(dur, length / 2 if out else length)
            times = {-1.0, 0.0, (start + end) / 2}
            for base in (start, start + d / 2, start + d, end - d, end - d / 2, end):
                times.update((base - EPS, base, base + EPS))
            times.update((start - 1.0, end + 1.0))
            for name in ("fade", "t4_pop", "bogus", "none", None):
                item = Item(None, start, end, 0, 0, name, dur, out)
                rows.extend({"start": start, "end": end, "anim": name, "anim_dur": dur, "out": out,
                             "t": t, "expected": item.progress(t)} for t in sorted(times))
    return rows


def build():
    names = presets()
    return {"anims": list(anim.ANIMS), "presets": names, "unknown": UNKNOWN,
            "easing": easing_vectors(), "states": state_vectors(names + UNKNOWN + [None]),
            "progress": progress_vectors()}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Export animation reference vectors")
    ap.add_argument("--out", help="output file (default: stdout)")
    ns = ap.parse_args(argv)
    text = json.dumps(build(), sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n"
    if ns.out:
        path = Path(ns.out)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        print("mt_export_anim_vectors: wrote %s (%d chars)" % (path, len(text)))
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
