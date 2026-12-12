"""mt.edl - P27: Edit Decision List (EDL) model and timing remap. Pure stdlib: no rendering, no ffmpeg, no PIL.
mt.render applies it to the ffmpeg command (P28A: render_edl, edl_filter); with no cfg["edl"] (or edl.on false) every output
stays byte-identical.

MODEL. An EDL keeps the listed SOURCE ranges and plays them back to back. Segment = {src_in, src_out, speed=1.0}: the
half-open source range [src_in, src_out) played at `speed` (2.0 = twice as fast), lasting (src_out - src_in) / speed output
seconds. Output time is gapless: segment i starts where segment i-1 ended. Source time that is in no segment is REMOVED.

NORMALISATION (Edl(...), Edl.from_cfg, check_cfg), in this order:
  1. every segment is validated: src_in >= 0; src_out > src_in (reversed or zero-length = error); 0 < speed <= MAX_SPEED;
     numbers must be finite int/float (bool, str, nan, inf = error). Invalid input raises EdlError (never repaired).
  2. sorted by (src_in, src_out); any overlap (next.src_in < previous max src_out) is an error (ambiguous).
  3. segments that touch exactly (next.src_in == src_out) with EQUAL speed are merged (duration unchanged);
     touching segments with different speeds stay separate and the mapping is continuous across them.
  4. segments shorter than MIN_SEGMENT source seconds are dropped (documented policy, not an error).
  An empty EDL is valid: nothing is retained, out_duration == 0, every conversion returns None.

BOUNDARIES. `side="start"` (default) uses half-open ranges [in, out): a time on a cut boundary belongs to the segment that
STARTS there. `side="end"` uses (in, out]: use it for END times. Times in a removed range, negative times and times past the
end convert to None (never to a "nearest" time). Conversions use plain float arithmetic: out = out_start + (t - src_in) / speed
and src = src_in + (out - out_start) * speed; segment edges map to the stored edge values exactly.

SPANS (cues, items): map_span(start, end) keeps only the retained part of [start, end) and maps it to ONE output span from
the first retained moment to the last (a span never splits: output is gapless, so what a cut removes just collapses and the
text/item continues across the cut). A span with no retained part, or shorter than MIN_PIECE output seconds, is dropped.

TRIGGERS are resolved times (e.g. find_trigger results): retained -> mapped, in a removed range -> dropped. A trigger PHRASE
inside an item is not a time: it keeps resolving against the remapped cues.

TIMED KEYS: REGISTRY maps (template_id | "*", dotted cfg path of a list of dicts) -> TimedSpec(spans, holds, points).
"*" entries apply to every template; template_id entries add to them; an unknown template_id gets only the "*" entries.
Only paths verified in the repo are registered (texts, elements). Items with a non-numeric or missing time key keep that key
unchanged; an item whose span/hold/point has no retained time is dropped."""
import copy
import math
from bisect import bisect_left, bisect_right
from typing import NamedTuple

MIN_SEGMENT = 0.04       # source seconds: shorter segments are dropped by normalisation
MIN_PIECE = 0.05         # output seconds: shorter cues / item spans are dropped by map_span
MAX_SPEED = 100.0


class EdlError(ValueError):
    """Invalid EDL input. .issues = [(path, code, message)], code = MISSING_KEY | WRONG_TYPE | OUT_OF_RANGE | INVALID_VALUE."""

    def __init__(self, issues):
        self.issues = list(issues)
        super().__init__("; ".join("%s: %s" % (p or "edl", m) for p, _c, m in self.issues))


class Segment(NamedTuple):
    src_in: float
    src_out: float
    speed: float = 1.0


class TimedSpec(NamedTuple):
    spans: tuple = ()      # (start_key, end_key) pairs: a source window [start, end)
    holds: tuple = ()      # (start_key, hold_key) pairs: window [start, start + hold); used when start is not in a span pair
    points: tuple = ()     # keys holding one source time


def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _t(v, name="t"):
    if not _isnum(v):
        raise EdlError([(name, "WRONG_TYPE", "%s must be a finite number, got %r" % (name, v))])
    return float(v)


def _side(side):
    if side not in ("start", "end"):
        raise ValueError("side must be 'start' or 'end'")
    return side


def _parse(raw):
    if isinstance(raw, (str, bytes, dict)) or not hasattr(raw, "__iter__"):
        return [], [("segments", "WRONG_TYPE", "segments must be a list")]
    ok, issues = [], []
    for i, r in enumerate(raw):
        p = "segments[%d]" % i
        if isinstance(r, dict):
            g = r
        elif isinstance(r, (list, tuple)) and 2 <= len(r) <= 3:
            g = dict(zip(("src_in", "src_out", "speed"), r))
        else:
            issues.append((p, "WRONG_TYPE", "a segment must be an object {src_in, src_out, speed}"))
            continue
        n0 = len(issues)
        for k in ("src_in", "src_out"):
            if k not in g:
                issues.append(("%s.%s" % (p, k), "MISSING_KEY", "'%s' is missing" % k))
            elif not _isnum(g[k]):
                issues.append(("%s.%s" % (p, k), "WRONG_TYPE", "'%s' must be a finite number" % k))
        sp = g.get("speed", 1.0)
        if not _isnum(sp):
            issues.append((p + ".speed", "WRONG_TYPE", "'speed' must be a finite number"))
        if len(issues) > n0:
            continue
        a, b, sp = float(g["src_in"]), float(g["src_out"]), float(sp)
        if a < 0:
            issues.append((p + ".src_in", "OUT_OF_RANGE", "src_in must be >= 0"))
        if b <= a:
            issues.append((p + ".src_out", "INVALID_VALUE", "src_out must be greater than src_in (reversed or zero-length range)"))
        if not 0 < sp <= MAX_SPEED:
            issues.append((p + ".speed", "OUT_OF_RANGE", "speed must be above 0 and at most %g" % MAX_SPEED))
        if len(issues) == n0:
            ok.append((a, b, sp, i))
    return ok, issues


def _normalise(raw):
    """-> ([Segment], issues): validate, sort, reject overlaps, merge equal-speed touching ranges, drop sub-minimum ones."""
    ok, issues = _parse(raw)
    if issues:
        return [], issues
    ok.sort()
    top = None
    for cur in ok:
        if top is not None and cur[0] < top[1]:
            issues.append(("segments[%d]" % cur[3], "INVALID_VALUE", "overlaps segments[%d]" % top[3]))
        if top is None or cur[1] > top[1]:
            top = cur
    if issues:
        return [], issues
    merged = []
    for a, b, sp, _i in ok:
        if merged and merged[-1][1] == a and merged[-1][2] == sp:
            merged[-1][1] = b
        else:
            merged.append([a, b, sp])
    return [Segment(a, b, sp) for a, b, sp in merged if b - a >= MIN_SEGMENT], []


def check_cfg(d):
    """Issues [(path, code, message)] of a cfg["edl"] dict, paths relative to it ('segments[0].src_in'). Non-dict -> []
    (the JSON schema reports that). Never raises."""
    if not isinstance(d, dict):
        return []
    if "segments" not in d:
        return [("segments", "MISSING_KEY", "required key 'segments' is missing")]
    return _normalise(d["segments"])[1]


class Edl:
    __slots__ = ("segments", "_ins", "_os", "_oe")

    def __init__(self, segments=()):
        segs, issues = _normalise(segments)
        if issues:
            raise EdlError(issues)
        self.segments = tuple(segs)
        self._ins = [g.src_in for g in segs]
        o, starts, ends = 0.0, [], []
        for g in segs:
            starts.append(o)
            o += (g.src_out - g.src_in) / g.speed
            ends.append(o)
        self._os, self._oe = starts, ends

    @classmethod
    def from_cfg(cls, d):
        """Edl of a cfg["edl"] dict {"segments": [...]} (EdlError when invalid)."""
        if not isinstance(d, dict):
            raise EdlError([("", "WRONG_TYPE", "edl must be an object {segments: [...]}")])
        issues = check_cfg(d)
        if issues:
            raise EdlError(issues)
        return cls(d["segments"])

    def to_cfg(self):
        return {"segments": [{"src_in": g.src_in, "src_out": g.src_out, "speed": g.speed} for g in self.segments]}

    @property
    def out_duration(self):
        return self._oe[-1] if self._oe else 0.0

    @property
    def src_duration(self):
        """Total retained SOURCE seconds."""
        return math.fsum(g.src_out - g.src_in for g in self.segments)

    def __bool__(self):
        return bool(self.segments)

    def _find_src(self, t, side):
        if side == "start":
            i = bisect_right(self._ins, t) - 1
            return i if i >= 0 and t < self.segments[i].src_out else None
        i = bisect_left(self._ins, t) - 1
        return i if i >= 0 and t <= self.segments[i].src_out else None

    def _find_out(self, t, side):
        if side == "start":
            i = bisect_right(self._os, t) - 1
            return i if i >= 0 and t < self._oe[i] else None
        i = bisect_left(self._os, t) - 1
        return i if i >= 0 and t <= self._oe[i] else None

    def src_to_out(self, t, side="start"):
        """Output time of source time t, or None when t is removed / outside (see BOUNDARIES in the module doc)."""
        t = _t(t)
        i = self._find_src(t, _side(side))
        if i is None:
            return None
        g = self.segments[i]
        return self._oe[i] if t == g.src_out else self._os[i] + (t - g.src_in) / g.speed

    def out_to_src(self, t, side="start"):
        """Source time of output time t in [0, out_duration) (side='end': (0, out_duration]); None outside."""
        t = _t(t)
        i = self._find_out(t, _side(side))
        if i is None:
            return None
        g = self.segments[i]
        return g.src_out if t == self._oe[i] else g.src_in + (t - self._os[i]) * g.speed

    def map_span(self, start, end):
        """Source window [start, end) -> (out_start, out_end) of its retained part, or None (see SPANS in the module doc)."""
        s, e = _t(start, "start"), _t(end, "end")
        if e <= s:
            return None
        first = last = None
        for i, g in enumerate(self.segments):
            lo, hi = max(s, g.src_in), min(e, g.src_out)
            if hi <= lo:
                continue
            o_lo = self._os[i] if lo == g.src_in else self._os[i] + (lo - g.src_in) / g.speed
            o_hi = self._oe[i] if hi == g.src_out else self._os[i] + (hi - g.src_in) / g.speed
            if first is None:
                first = o_lo
            last = o_hi
        if first is None or last - first < MIN_PIECE:
            return None
        return (first, last)


def edl_from_cfg(cfg):
    """None when the job has no cfg["edl"] or cfg["edl"]["on"] is False (feature OFF: callers must then leave every time
    untouched), else Edl.from_cfg. A missing "on" key means on."""
    if not isinstance(cfg, dict) or cfg.get("edl") is None:
        return None
    d = cfg["edl"]
    if isinstance(d, dict) and d.get("on", True) is False:
        return None
    return Edl.from_cfg(d)


def snap_to_frames(edl, fps, src_duration=None):
    """P28A: the Edl the render cuts with. Every segment edge moves to the nearest frame of the grid k / fps, segments are clipped
    to src_duration (source seconds; None / <= 0 / junk = unknown, no clipping), segments left with fewer than 2 frames are dropped
    (the video concat measures a segment by its frames), then the usual normalisation runs (merge / MIN_SEGMENT). Edges are exact
    k / fps fractions stored as float, so round(edge * fps) gives k back. Speeds are kept. fps <= 0 -> ValueError."""
    from fractions import Fraction
    f = fps if isinstance(fps, Fraction) else Fraction(fps).limit_denominator(1001)
    if f <= 0:
        raise ValueError("fps must be above 0")
    ff = float(f)
    kmax = int(math.floor(src_duration * ff + 1e-6)) if _isnum(src_duration) and src_duration > 0 else None
    segs = []
    for g in edl.segments:
        k0, k1 = int(round(g.src_in * ff)), int(round(g.src_out * ff))
        if kmax is not None:
            k1 = min(k1, kmax)
        if k1 - k0 >= 2:
            segs.append(Segment(float(Fraction(k0) / f), float(Fraction(k1) / f), g.speed))
    return Edl(segs)


# ---------------------------------------------------------------------------------------------------------- remap helpers
def edl_from_timeline(timeline, track_id=None):
    """P40: the Edl of one timeline track (the first video track by default), so the P27 timing remap (remap_cues,
    remap_triggers, remap_items) works on a timeline as it does on cfg["edl"]. Every clip contributes one segment per piece -
    a ramp's keyframe spans each at their own speed - so edl.out_duration is the track's composed length.
    An Edl is a view of ONE source, so a track whose clips come from more than one file raises MULTI_SOURCE: use the composed
    layout (mt.timeline.composed_layout) for those. A freeze holds one frame and a reversed clip plays its range backwards;
    neither has an EDL equivalent, so both contribute nothing here."""
    from mt.timeline import clip_pieces, composed_layout
    tracks = timeline.get("tracks", [])
    if track_id is None:
        track_id = next((t["id"] for t in tracks if t["kind"] == "video"), tracks[0]["id"] if tracks else None)
    if track_id is None:
        return Edl([])
    track = next((t for t in tracks if t["id"] == track_id), None)
    if track is None:
        raise EdlError([("", "NOT_FOUND", "no track with id %r" % track_id)])
    srcs = {c["src"] for c in track["clips"]}
    if len(srcs) > 1:
        raise EdlError([("", "MULTI_SOURCE", "the track uses %d sources; an EDL is a view of one" % len(srcs))])
    segs = []
    for item in composed_layout(track)["clips"]:
        for p in clip_pieces(item["clip"]):
            if p.get("freeze"):
                continue
            if p.get("reverse"):
                continue                      # an Edl plays forward; a reversed range cannot be expressed
            segs.append({"src_in": p["in"], "src_out": p["out"], "speed": p["speed"]})
    return Edl(segs)


def remap_cues(edl, cues):
    """Cues [(start, end, text, ...)] (tuples / lists; dicts with 'start' / 'end' also work) -> remapped list in the same order.
    Each cue goes through map_span (trim-and-join, never split); cues with no retained part disappear; everything after the
    end time (text, word tokens, metadata) is kept as it is."""
    out = []
    for c in cues:
        if isinstance(c, dict):
            m = edl.map_span(c["start"], c["end"])
            if m is not None:
                n = dict(c)
                n["start"], n["end"] = m
                out.append(n)
            continue
        m = edl.map_span(c[0], c[1])
        if m is not None:
            n = (m[0], m[1]) + tuple(c[2:])
            out.append(list(n) if isinstance(c, list) else n)
    return out


def remap_triggers(edl, triggers):
    """Resolved trigger times: a dict {name: t} -> {name: out_t} or a list [t] -> [out_t]; removed (and None) ones are dropped."""
    if isinstance(triggers, dict):
        res = ((k, None if v is None else edl.src_to_out(v)) for k, v in triggers.items())
        return {k: o for k, o in res if o is not None}
    return [o for o in (None if v is None else edl.src_to_out(v) for v in triggers) if o is not None]


def _num(v):
    if isinstance(v, str):
        try:
            from mt.common import c_time      # lazy: keeps this module stdlib-only at import time
            v = c_time(v)
        except (ValueError, TypeError, OverflowError, ImportError):
            return None                       # c_time rejects it -> the key stays untouched
    return float(v) if _isnum(v) else None


def remap_item(edl, item, spec):
    """One item dict -> a remapped deep copy, or None when a timed window / point of it has no retained time. Non-dict items
    are returned unchanged. Keys that are missing / non-numeric (or a span with end <= start) are left as they are."""
    if not isinstance(item, dict):
        return item
    out, used = copy.deepcopy(item), set()
    for ks, ke in spec.spans:
        s, e = _num(item.get(ks)), _num(item.get(ke))
        if s is None or e is None or e <= s:
            continue
        m = edl.map_span(s, e)
        if m is None:
            return None
        out[ks], out[ke] = m
        used.add(ks)
    for ks, kh in spec.holds:
        s, h = _num(item.get(ks)), _num(item.get(kh))
        if ks in used or s is None or h is None or h <= 0:
            continue
        m = edl.map_span(s, s + h)
        if m is None:
            return None
        out[ks], out[kh] = m[0], m[1] - m[0]
        used.add(ks)
    for k in spec.points:
        if k in used:                         # already mapped as part of a span / hold: never map twice
            continue
        v = _num(item.get(k))
        if v is None:
            continue
        o = edl.src_to_out(v)
        if o is None:
            return None
        out[k] = o
    return out


def remap_items(edl, items, spec):
    """remap_item over a list; dropped items are left out, order is kept."""
    return [r for r in (remap_item(edl, it, spec) for it in items) if r is not None]


REGISTRY = {}            # (template_id | "*", dotted cfg path of a list of dicts) -> TimedSpec


def register_timed_keys(path, spans=(), holds=(), points=(), template_id="*"):
    """Declare the timed keys of the entries in cfg[path] (dotted, e.g. 't2.cards') for one template id, or for all ("*").
    The path may point at a LIST of dicts (each entry is remapped, entries without retained time are dropped) or at ONE dict
    (remapped in place; when it has no retained time the key is removed from its parent, i.e. the module is off)."""
    REGISTRY[(template_id, path)] = TimedSpec(tuple(spans), tuple(holds), tuple(points))


def timed_specs(template_id=None):
    """[(path, TimedSpec)] that apply to a template id, sorted by path: the "*" entries, overridden / extended by the entries
    of that id. A missing or unknown id (None, 99, junk) gets the "*" entries only."""
    out = {p: s for (tid, p), s in REGISTRY.items() if tid == "*"}
    if isinstance(template_id, int) and not isinstance(template_id, bool):
        out.update({p: s for (tid, p), s in REGISTRY.items() if tid == template_id})
    return sorted(out.items())


def remap_cfg_timing(edl, cfg):
    """Deep copy of cfg whose registered timed lists are remapped (cfg itself is never touched). Caption SRT files are not
    in cfg as cues: remap those with remap_cues (mt.captions.remap_srt_cues)."""
    out = copy.deepcopy(cfg)
    if not isinstance(out, dict):
        return out
    for path, spec in timed_specs(out.get("template_id")):
        *parents, last = path.split(".")
        cur = out
        for p in parents:
            cur = cur.get(p) if isinstance(cur, dict) else None
        if isinstance(cur, dict) and isinstance(cur.get(last), list):
            cur[last] = remap_items(edl, cur[last], spec)
        elif isinstance(cur, dict) and isinstance(cur.get(last), dict):      # additive: a path may also point at ONE dict
            r = remap_item(edl, cur[last], spec)
            if r is None:
                del cur[last]                  # no retained time: the module disappears (a missing key = module off)
            else:
                cur[last] = r
    return out


register_timed_keys("texts", spans=(("start", "end"),))        # verified: mt.render.build_items reads t["start"], t["end"]
register_timed_keys("elements", spans=(("start", "end"),))     # verified: mt.render.build_items reads e["start"], e["end"]
# P28B: video layers are TIMELINE windows [start, end) - read by mt.split.compute_splits, by the proxy length in
# mt.render.prepare_video_layers and by the enable window in build_ffmpeg_cmd. The clip's own content is not cut here
# (seg_start / seg_end style source positions do not exist on a video layer).
register_timed_keys("video_layers", spans=(("start", "end"),))
# T4 timed keys (template 4). All entries reach t4_time via start | trigger, end | hold. Verified: nameplate / corner_list are single
# dicts (t4_nameplate_items -> nameplate._window); scenes is a list of scenes (t4_scenes_cfg also accepts ONE scene dict or {on, scenes: [...]}).
# P28B: the T4 template's REGISTRY id is 5 (mt/templates/__init__.py: 5 = "Template 4", mt.engine.api.get_manifest(5)), not 4.
# Registered under 4 the whole t4.* block was dead: timed_specs(5) returned only the "*" entries and no T4 module was remapped.
_T4 = dict(spans=(("start", "end"),), holds=(("start", "hold"),), points=("start",), template_id=5)
register_timed_keys("t4.nameplate", **_T4)         # dict path
register_timed_keys("t4.corner_list", **_T4)       # dict path
register_timed_keys("t4.scenes", **_T4)            # list of scenes, or ONE scene dict
register_timed_keys("t4.scenes.scenes", **_T4)     # the {on, scenes: [...]} form
# P28A: T4 overlay modules with the same window keys (start | trigger, end | hold; read by each module's _window -> t4_time).
# tiles / cards: a LIST, ONE entry dict, or {on, groups | cards: [...]} (t4_tiles_cfg / t4_cards_cfg); split / broll: ONE dict
# (t4_split_cfg / t4_broll_cfg). seg_start / seg_end are SOURCE-clip positions of the media: never mapped (not registered).
register_timed_keys("t4.tiles", **_T4)             # list of groups, or ONE group dict
register_timed_keys("t4.tiles.groups", **_T4)      # the {on, groups: [...]} form
register_timed_keys("t4.cards", **_T4)             # list of cards, or ONE card dict
register_timed_keys("t4.cards.cards", **_T4)       # the {on, cards: [...]} form
register_timed_keys("t4.split", **_T4)             # dict path
register_timed_keys("t4.broll", **_T4)             # dict path
# Template timed keys. Pattern: a span / hold maps the whole window; "start" is also a point so an item with no end / hold
# (default hold, chapter that ends when the next one starts) still gets its start mapped (points skip keys a span / hold used).
register_timed_keys("cards", holds=(("start", "hold"),), points=("start",), template_id=1)                # t1_tech.t1_build_items: cfg["cards"]
register_timed_keys("cards", holds=(("start", "hold"),), points=("start",), template_id=4)  # Custom shares the HUD card renderer
register_timed_keys("t2.chapters", spans=(("start", "end"),), points=("start",), template_id=2)           # t2_resolve_chapters: t2["chapters"]
register_timed_keys("t2.cards", holds=(("start", "hold"),), points=("start",), template_id=2)             # t2_resolve_cards: t2["cards"]
register_timed_keys("t2.about", spans=(("start", "end"),), points=("start",), template_id=2)               # verified: t2_cfg sets d["about"] = t2_norm_about(...) = the list of states itself (no "states" key)
register_timed_keys("t3.chapters", spans=(("start", "end"),), points=("start",), template_id=3)           # t3_resolve_chapters: t3["chapters"]
register_timed_keys("t3.cards", holds=(("start", "hold"),), points=("start",), template_id=3)             # t3_resolve_cards: t3["cards"]
register_timed_keys("t3.split.segments", spans=(("start", "end"),), holds=(("start", "hold"),),
                    points=("start",), template_id=3)                                                    # t3_split_cfg: cfg["t3"]["split"]["segments"]
