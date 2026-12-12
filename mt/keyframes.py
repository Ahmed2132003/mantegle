"""mt.keyframes - P42: property tracks (keyframes) for overlays and clips. Pure: no ffmpeg call, no file, no drawing.

TRACK FORMAT (one track per property):
    {"prop": "x" | "y" | "scale" | "rotation" | "opacity",
     "points": [{"t": 0.0, "v": 100.0, "ease": "linear"}, {"t": 2.0, "v": 400.0, "ease": "ease-in"}, ...]}
`t` is ITEM-LOCAL seconds (0 = the item's own start, so moving the item moves its keyframes with it), the points are sorted by
t and the FIRST point's value is held before it, the LAST point's value after it. `ease` belongs to the SEGMENT that starts at
that point (so the ease of the last point is unused). An item carries `keyframes`: {"x": track, "y": track, ...} or a list of
tracks (a list is what the job JSON holds, because it survives a JSON round-trip in order).

EASING (all map u in [0,1] to [0,1] except back, which overshoots on purpose):
    linear      u
    ease-in     u*u
    ease-out    1-(1-u)^2
    cubic       u<0.5 ? 4u^3 : 1-4(1-u)^3          (smooth in and out)
    back        1 + 2.70158*(u-1)^3 + 1.70158*(u-1)^2   (a small overshoot at the end)

EVALUATION AND EXPRESSIONS AGREE BY CONSTRUCTION: eval_track is the reference, expression() emits the same piecewise maths as an
ffmpeg expression, and parity_vectors() is the table both sides are checked against (the TS evaluator in the desktop consumes
the same file, so the two can never drift apart silently).

EXPRESSION LENGTH: a long track makes a deeply nested expression, which ffmpeg parses slowly. expression() therefore builds
GATED TERMS - one term per segment, multiplied by between(t, a, b) - and chunk_terms() splits the terms into groups whose joined
length stays under max_len. Each group is a valid expression on its own (0 outside its window), so the render can add them.

Public: PROPS, EASES, MAX_EXPR, KeyframeError, clean_tracks, track_points, eval_track, eval_tracks, expression, chunk_terms,
parity_vectors, state_with_tracks, DEFAULT_STATE.
"""
import json
import math

PROPS = ("x", "y", "scale", "rotation", "opacity")
EASES = ("linear", "ease-in", "ease-out", "cubic", "back")
MAX_EXPR = 1500          # characters; beyond this the terms are chunked (ffmpeg parses a huge nested if() very slowly)
BACK_C1 = 1.70158
BACK_C3 = BACK_C1 + 1.0
DEFAULT_STATE = {"x": 0.0, "y": 0.0, "scale": 1.0, "rotation": 0.0, "opacity": 1.0}


class KeyframeError(ValueError):
    """Invalid keyframes. `code`: BAD_TRACK | BAD_PROP | BAD_EASE | BAD_POINT | EMPTY_TRACK | BAD_VALUE."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def ease(u, name="linear"):
    """The easing curve. u is clamped to [0,1] first (a track never extrapolates)."""
    u = max(0.0, min(1.0, float(u)))
    if name in (None, "", "linear"):
        return u
    if name == "ease-in":
        return u * u
    if name == "ease-out":
        return 1.0 - (1.0 - u) * (1.0 - u)
    if name == "cubic":
        return 4.0 * u * u * u if u < 0.5 else 1.0 - 4.0 * (1.0 - u) ** 3
    if name == "back":
        return 1.0 + BACK_C3 * (u - 1.0) ** 3 + BACK_C1 * (u - 1.0) ** 2
    raise KeyframeError("BAD_EASE", "unknown easing %r (known: %s)" % (name, ", ".join(EASES)))


def _clean_track(raw):
    if not isinstance(raw, dict):
        raise KeyframeError("BAD_TRACK", "a track must be an object {prop, points}")
    prop = raw.get("prop")
    if prop not in PROPS:
        raise KeyframeError("BAD_PROP", "unknown keyframe property %r (known: %s)" % (prop, ", ".join(PROPS)))
    pts = raw.get("points")
    if not isinstance(pts, (list, tuple)) or not pts:
        raise KeyframeError("EMPTY_TRACK", "track %r needs at least one point" % prop)
    out = []
    for p in pts:
        if not isinstance(p, dict):
            raise KeyframeError("BAD_POINT", "a point must be an object {t, v, ease}")
        t = p.get("t")
        v = p.get("v")
        for name, val in (("t", t), ("v", v)):
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
                raise KeyframeError("BAD_VALUE", "point %s of %r must be a finite number" % (name, prop))
        e = p.get("ease", "linear")
        if e not in EASES:
            raise KeyframeError("BAD_EASE", "unknown easing %r (known: %s)" % (e, ", ".join(EASES)))
        out.append({"t": float(t), "v": float(v), "ease": e})
    out.sort(key=lambda p: p["t"])
    if len(out) > 1 and out[0]["t"] < -1e-9:
        raise KeyframeError("BAD_VALUE", "track %r starts before 0" % prop)
    return {"prop": prop, "points": out}


def clean_tracks(raw):
    """Validated tracks as an ordered dict {prop: track}. Accepts a list of tracks or a {prop: track} mapping (a mapping may
    omit "prop"). None -> {}. Duplicate props keep the LAST one (the same rule as a JSON object)."""
    if raw is None:
        return {}
    items = []
    if isinstance(raw, dict):
        for prop, tr in raw.items():
            if isinstance(tr, dict):
                items.append(dict(tr, prop=tr.get("prop", prop)))
            else:
                items.append({"prop": prop, "points": tr})
    elif isinstance(raw, (list, tuple)):
        items = list(raw)
    else:
        raise KeyframeError("BAD_TRACK", "keyframes must be a list of tracks or an object of tracks")
    out = {}
    for it in items:
        tr = _clean_track(it)
        out[tr["prop"]] = tr
    return out


def track_points(tracks, prop):
    tr = tracks.get(prop) if isinstance(tracks, dict) else None
    return tr["points"] if tr else None


def eval_track(track, t):
    """The track's value at local second t: the first value before the first point, the last after the last, and an eased
    interpolation in between. This is the reference the ffmpeg expression is checked against."""
    pts = track["points"] if isinstance(track, dict) else track
    if not pts:
        raise KeyframeError("EMPTY_TRACK", "cannot evaluate an empty track")
    if t <= pts[0]["t"]:
        return float(pts[0]["v"])
    if t >= pts[-1]["t"]:
        return float(pts[-1]["v"])
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        if a["t"] <= t <= b["t"]:
            span = b["t"] - a["t"]
            if span <= 1e-12:
                return float(b["v"])
            u = ease((t - a["t"]) / span, a.get("ease", "linear"))
            return float(a["v"]) + (float(b["v"]) - float(a["v"])) * u
    return float(pts[-1]["v"])


def eval_tracks(tracks, t):
    """{prop: value} for every track at local second t."""
    return {p: eval_track(tr, t) for p, tr in (tracks or {}).items()}


def item_tracks(raw, warn=None):
    """Read and validate optional item keyframes. Invalid tracks are ignored like invalid text tracks."""
    value = (raw or {}).get("keyframes")
    if not value:
        return None
    try:
        return clean_tracks(value) or None
    except KeyframeError as e:
        if warn:
            warn("keyframes ignored on one item: %s" % e)
        return None


def state_with_tracks(item, t, st, tracks=None):
    """P42: an item's draw state with its tracks applied. `st` is mt.draw's (alpha, dx, dy, scale, rot, reveal) tuple; the
    tracks are in ITEM-LOCAL seconds (t is the absolute timeline second and item.start is subtracted). A property without a
    track keeps the value the animation gave it."""
    tr = tracks if tracks is not None else getattr(item, "tracks", None)
    if not tr:
        return st
    alpha, dx, dy, scale, rot, reveal = st
    local = float(t) - float(getattr(item, "track_start", item.start))
    vals = eval_tracks(tr, local)
    if "x" in vals:
        dx = float(vals["x"])
    if "y" in vals:
        dy = float(vals["y"])
    if "scale" in vals:
        scale = max(0.01, float(vals["scale"]))
    if "rotation" in vals:
        rot = float(vals["rotation"])
    if "opacity" in vals:
        alpha = alpha * max(0.0, min(1.0, float(vals["opacity"])))
    return (alpha, dx, dy, scale, rot, reveal)


# ---- ffmpeg expressions -----------------------------------------------------------------------------------------------------
def _num(x):
    s = ("%.6f" % float(x)).rstrip("0").rstrip(".")
    return s if s not in ("-0", "") else "0"


def _ease_expr(u, name):
    """The easing curve as an ffmpeg expression in u (an expression string)."""
    if name in (None, "", "linear"):
        return "(%s)" % u
    if name == "ease-in":
        return "((%s)*(%s))" % (u, u)
    if name == "ease-out":
        return "(1-(1-(%s))*(1-(%s)))" % (u, u)
    if name == "cubic":
        return ("if(lt((%s),0.5),4*(%s)*(%s)*(%s),1-4*(1-(%s))*(1-(%s))*(1-(%s)))"
                % (u, u, u, u, u, u, u))
    if name == "back":
        return ("(1+%s*pow((%s)-1,3)+%s*pow((%s)-1,2))" % (_num(BACK_C3), u, _num(BACK_C1), u))
    raise KeyframeError("BAD_EASE", "unknown easing %r" % (name,))


def _segment_term(track, i, var):
    """The gated term for the segment that starts at point i: gte(t, a) * lt(t, b) * (value with easing). The upper bound is
    EXCLUSIVE except on the very last segment, so the point where two segments meet is counted exactly once."""
    pts = track["points"]
    a, b = pts[i], pts[i + 1]
    span = b["t"] - a["t"]
    if span <= 1e-12:
        return None
    u = "((%s-%s)/%s)" % (var, _num(a["t"]), _num(span))
    val = "(%s+(%s-%s)*%s)" % (_num(a["v"]), _num(b["v"]), _num(a["v"]), _ease_expr(u, a.get("ease", "linear")))
    upper = "lte" if i == len(pts) - 2 else "lt"
    return "gte(%s,%s)*%s(%s,%s)*(%s)" % (var, _num(a["t"]), upper, var, _num(b["t"]), val)


def chunk_terms(track, var="t", max_len=MAX_EXPR):
    """The track's segments as a list of expression terms (gated by between), grouped so each returned expression stays under
    max_len characters. Each expression is valid alone and is 0 outside its own window, so a caller can add them."""
    terms = []
    pts = track["points"]
    if len(pts) == 1:
        terms.append(_num(pts[0]["v"]))          # a single point is a constant
    else:
        for i in range(len(pts) - 1):
            term = _segment_term(track, i, var)
            if term:
                terms.append(term)
        # before the first point and after the last: the held values, also gated so they never fight a segment
        terms.insert(0, "lt(%s,%s)*(%s)" % (var, _num(pts[0]["t"]), _num(pts[0]["v"])))
        terms.append("gt(%s,%s)*(%s)" % (var, _num(pts[-1]["t"]), _num(pts[-1]["v"])))
    out, cur = [], ""
    for term in terms:
        cand = (cur + "+" + term) if cur else term
        if len(cand) > max_len and cur:
            out.append(cur)
            cur = term
        else:
            cur = cand
    if cur:
        out.append(cur)
    return out


def expression(track, var="t", max_len=MAX_EXPR):
    """The ffmpeg expression for one track: the gated terms joined with '+'. If it would exceed max_len it is still returned
    whole (the caller that cares uses chunk_terms); expression() is the readable single-string form."""
    return "+".join(chunk_terms(track, var, max_len=10 ** 9))


def expressions(tracks, var="t", max_len=MAX_EXPR):
    """{prop: [chunked expressions]} for every track - what a filter builder needs."""
    return {p: chunk_terms(tr, var, max_len) for p, tr in (tracks or {}).items()}


# ---- parity vectors for the TS evaluator -------------------------------------------------------------------------------------
def parity_vectors(samples=None, tracks=None):
    """A JSON-able table the desktop's TS evaluator is checked against: for each track a list of {t, v}. The default samples
    are the points themselves plus a spread of in-between times, so a curve difference shows up."""
    tracks = tracks if tracks is not None else _DEFAULT_TRACKS
    out = []
    for prop, tr in tracks.items():
        pts = tr["points"]
        ts = set()
        for p in pts:
            ts.add(round(float(p["t"]), 6))
        if len(pts) > 1:
            lo, hi = pts[0]["t"], pts[-1]["t"]
            for k in range(1, 8):
                ts.add(round(lo + (hi - lo) * k / 8.0, 6))
        if samples:
            ts.update(round(float(s), 6) for s in samples)
        out.append({"prop": prop, "points": pts,
                    "samples": [{"t": t, "v": round(eval_track(tr, t), 6)} for t in sorted(ts)]})
    return {"version": 1, "eases": list(EASES), "props": list(PROPS), "tracks": out}


_DEFAULT_TRACKS = {
    "x": {"prop": "x", "points": [{"t": 0.0, "v": 0.0, "ease": "linear"},
                                  {"t": 2.0, "v": 200.0, "ease": "ease-in"},
                                  {"t": 4.0, "v": 100.0, "ease": "linear"}]},
    "opacity": {"prop": "opacity", "points": [{"t": 0.0, "v": 0.0, "ease": "cubic"},
                                              {"t": 1.5, "v": 1.0, "ease": "linear"}]},
    "scale": {"prop": "scale", "points": [{"t": 0.0, "v": 1.0, "ease": "back"},
                                          {"t": 1.0, "v": 1.4, "ease": "linear"}]},
}


def parity_json():
    return json.dumps(parity_vectors(), ensure_ascii=False, indent=1, sort_keys=True)
