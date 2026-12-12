#!/usr/bin/env python3
"""Export reference vectors of mt.timeline (the timeline operations) as deterministic JSON, for the TypeScript parity test.

  python tools/mt_export_timeline_vectors.py              -> JSON on stdout
  python tools/mt_export_timeline_vectors.py --out FILE   -> JSON written to FILE

Every case is {name, timeline, ops: [{op, args}], expected} where `expected` is the timeline mt.timeline produces (or
{"error": CODE} when the operation must fail). The TypeScript engine (desktop/src/engine-ts/timeline.ts) applies the same ops
to the same input and must land on the same numbers.
"""
import argparse
import contextlib
import copy
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
with contextlib.redirect_stdout(sys.stderr):  # keep stdout pure JSON
    from mt import timeline as T


def clip(cid, src="a.mp4", a=0.0, b=2.0, start=0.0, **kw):
    c = {"id": cid, "src": src, "in": a, "out": b, "start": start, "speed": 1.0}
    c.update(kw)
    return c


def tl(*tracks):
    return {"version": 1, "tracks": list(tracks)}


def track(tid, kind, *clips):
    return {"id": tid, "kind": kind, "clips": list(clips)}


BASE = tl(track("v1", "video", clip("a", start=0.0), clip("b", start=3.0), clip("c", start=6.0)),
          track("v2", "video", clip("d", src="d.mp4", start=1.0)),
          track("a1", "audio", clip("m", src="m.wav", a=0.0, b=4.0, start=0.0)))

CASES = [
    # --- place
    {"name": "place_into_gap", "timeline": BASE,
     "ops": [{"op": "place", "args": {"trackId": "v1", "clip": clip("e", start=8.5)}}]},
    {"name": "place_overlap_is_an_error", "timeline": BASE,
     "ops": [{"op": "place", "args": {"trackId": "v1", "clip": clip("e", start=1.0)}}]},
    {"name": "place_into_new_track", "timeline": BASE,
     "ops": [{"op": "place", "args": {"trackId": "v2", "clip": clip("e", start=5.0)}}]},
    {"name": "muted_track_survives_edit", "timeline": tl(dict(track("v1", "video", clip("a")), muted=True)),
     "ops": [{"op": "move", "args": {"clipId": "a", "start": 1.0}}]},
    # --- trim
    {"name": "trim_in_moves_the_start", "timeline": BASE,
     "ops": [{"op": "trim", "args": {"clipId": "a", "side": "in", "delta": 0.5}}]},
    {"name": "trim_out_shortens", "timeline": BASE,
     "ops": [{"op": "trim", "args": {"clipId": "a", "side": "out", "delta": 0.5}}]},
    {"name": "trim_to_nothing_is_an_error", "timeline": BASE,
     "ops": [{"op": "trim", "args": {"clipId": "a", "side": "out", "delta": 9.0}}]},
    {"name": "trim_bad_side", "timeline": BASE,
     "ops": [{"op": "trim", "args": {"clipId": "a", "side": "middle", "delta": 0.1}}]},
    # --- split
    {"name": "split_in_the_middle", "timeline": BASE,
     "ops": [{"op": "split", "args": {"clipId": "a", "at": 1.0}}]},
    {"name": "split_at_speed", "timeline": tl(track("v1", "video", clip("a", a=0.0, b=8.0, start=0.0, speed=2.0))),
     "ops": [{"op": "split", "args": {"clipId": "a", "at": 1.5}}]},
    {"name": "split_outside_is_an_error", "timeline": BASE,
     "ops": [{"op": "split", "args": {"clipId": "a", "at": 50.0}}]},
    # --- move
    {"name": "move_within_track", "timeline": BASE,
     "ops": [{"op": "move", "args": {"clipId": "b", "start": 9.0}}]},
    {"name": "move_across_tracks", "timeline": BASE,
     "ops": [{"op": "move", "args": {"clipId": "a", "start": 4.0, "trackId": "v2"}}]},
    {"name": "move_wrong_kind", "timeline": BASE,
     "ops": [{"op": "move", "args": {"clipId": "a", "start": 1.0, "trackId": "a1"}}]},
    # --- ripple / ripple delete
    {"name": "ripple_close", "timeline": BASE,
     "ops": [{"op": "ripple", "args": {"clipId": "a", "delta": -1.0}}]},
    {"name": "ripple_delete_closes_the_gap", "timeline": BASE,
     "ops": [{"op": "ripple_delete", "args": {"clipId": "b"}}]},
    {"name": "ripple_delete_unknown", "timeline": BASE,
     "ops": [{"op": "ripple_delete", "args": {"clipId": "zz"}}]},
    # --- overlap resolve
    {"name": "resolve_push", "timeline": tl(track("v1", "video", clip("a", a=0.0, b=4.0, start=0.0),
                                                  clip("b", a=4.0, b=8.0, start=2.0))),
     "ops": [{"op": "resolve_overlaps", "args": {"strategy": "push"}}]},
    {"name": "resolve_trim", "timeline": tl(track("v1", "video", clip("a", a=0.0, b=4.0, start=0.0),
                                                  clip("b", a=4.0, b=8.0, start=2.0))),
     "ops": [{"op": "resolve_overlaps", "args": {"strategy": "trim"}}]},
    {"name": "resolve_drop", "timeline": tl(track("v1", "video", clip("a", a=0.0, b=4.0, start=0.0),
                                                  clip("b", a=4.0, b=8.0, start=2.0))),
     "ops": [{"op": "resolve_overlaps", "args": {"strategy": "drop"}}]},
    {"name": "resolve_bad_strategy", "timeline": BASE,
     "ops": [{"op": "resolve_overlaps", "args": {"strategy": "nope"}}]},
    # --- snap
    {"name": "snap_move_to_neighbour", "timeline": BASE,
     "ops": [{"op": "snap_move", "args": {"clipId": "c", "start": 4.95, "threshold": 0.15}}]},
    {"name": "snap_move_no_target_in_range", "timeline": BASE,
     "ops": [{"op": "snap_move", "args": {"clipId": "c", "start": 5.5, "threshold": 0.15}}]},
    # --- sequences: several ops in a row, the way an editor actually runs them
    {"name": "sequence_edit", "timeline": BASE,
     "ops": [{"op": "split", "args": {"clipId": "a", "at": 1.0}},
             {"op": "trim", "args": {"clipId": "a", "side": "out", "delta": 0.25}},
             {"op": "ripple_delete", "args": {"clipId": "b"}},
             {"op": "place", "args": {"trackId": "v1", "clip": clip("z", start=12.0)}}]},
    {"name": "sequence_with_a_failure_stops", "timeline": BASE,
     "ops": [{"op": "trim", "args": {"clipId": "a", "side": "in", "delta": 0.1}},
             {"op": "move", "args": {"clipId": "a", "start": 9.5}},
             {"op": "split", "args": {"clipId": "a", "at": 99.0}}]},
    # --- a timeline with transitions and speeds, so the numbers are not all integers
    {"name": "transition_and_speed", "timeline": tl(track("v1", "video",
                                                          clip("a", a=0.0, b=4.0, start=0.0,
                                                               transitions={"out": {"type": "fade", "duration": 0.5}}),
                                                          clip("b", a=0.0, b=4.0, start=4.0, speed=0.5))),
     "ops": [{"op": "trim", "args": {"clipId": "b", "side": "out", "delta": 0.5}}]},
]


def apply_ops(timeline, ops):
    """Applies the ops in order; the first failure becomes {"error": CODE} and stops the sequence."""
    try:
        cur = T.normalise(timeline)
    except T.TimelineError:
        cur = copy.deepcopy(timeline)          # the case starts from an overlapping timeline on purpose (resolve_* cases)
    for spec in ops:
        op, a = spec["op"], dict(spec.get("args") or {})
        try:
            if op == "place":
                cur = T.place(cur, a["trackId"], a["clip"])
            elif op == "trim":
                cur = T.trim(cur, a["clipId"], a["side"], a["delta"])
            elif op == "split":
                cur = T.split(cur, a["clipId"], a["at"])
            elif op == "move":
                cur = T.move(cur, a["clipId"], a["start"], a.get("trackId"))
            elif op == "ripple":
                cur = T.ripple(cur, a["clipId"], a["delta"])
            elif op == "ripple_delete":
                cur = T.ripple_delete(cur, a["clipId"])
            elif op == "resolve_overlaps":
                cur = T.resolve_overlaps(cur, a.get("strategy", "push"))
            elif op == "snap_move":
                cur = T.snap_move(cur, a["clipId"], a["start"], a.get("threshold", 0.15), a.get("trackId"))
            else:
                raise T.TimelineError("BAD_OP", "unknown op %r" % op)
        except T.TimelineError as e:
            return {"error": e.code}
    return cur


def build():
    out = []
    for case in CASES:
        expected = apply_ops(case["timeline"], case["ops"])
        try:
            start = T.normalise(case["timeline"])
        except T.TimelineError:
            start = copy.deepcopy(case["timeline"])
        out.append({"name": case["name"], "timeline": start,
                    "ops": case["ops"], "expected": expected})
    return {
        "version": 1,
        "constants": {"MODEL_VERSION": T.MODEL_VERSION, "MAX_TRACKS": T.MAX_TRACKS, "MIN_CLIP": T.MIN_CLIP,
                      "SPEED_MIN": T.SPEED_MIN, "MAX_SPEED": T.MAX_SPEED, "EPS": T.EPS,
                      "TRACK_KINDS": list(T.TRACK_KINDS), "TRANSITIONS": list(T.TRANSITIONS)},
        "snap": {
            "targets": T.snap_targets(BASE, "v1"),
            "thresholds": [0.0, 0.05, 0.15, 1.0],
            "probes": [round(-0.5 + i * 0.25, 4) for i in range(0, 41)],
            "expected": [[T.snap(round(-0.5 + i * 0.25, 4), T.snap_targets(BASE, "v1"), th) for i in range(0, 41)]
                         for th in (0.0, 0.05, 0.15, 1.0)],
        },
        "cases": out,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", help="write the JSON here instead of stdout")
    args = ap.parse_args()
    data = json.dumps(build(), ensure_ascii=False, indent=1, sort_keys=True)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(data + "\n", encoding="utf-8")
        print("wrote %s" % args.out, file=sys.stderr)
    else:
        sys.stdout.write(data + "\n")


if __name__ == "__main__":
    main()
