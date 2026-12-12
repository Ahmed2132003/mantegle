"""mt.timeline - P37: the multi-track timeline model. Pure data: no rendering, no ffmpeg, no files.

SHAPE.
    cfg["timeline"] = {"version": 1,
                       "tracks": [{"id": "v1", "kind": "video" | "audio" | "image",
                                   "clips": [{"id": "c1", "src": "a.mp4",
                                              "in": 0.0, "out": 4.0,        # SOURCE seconds
                                              "start": 0.0,                 # TIMELINE seconds
                                              "speed": 1.0,
                                              "transitions": {"in": {...}, "out": {...}}?}]}]}
A clip plays (out - in) / speed timeline seconds starting at `start`, and a ramp or a freeze changes that length (see
clip_pieces). P40 adds: speed 0.25..4, pitch "preserve"|"shift", reverse (source range played backwards, at most
REVERSE_MAX seconds), freeze {at, duration} (one held frame) and ramp [{at, speed}] (piecewise speed, continuous by
construction). Times are half-open [start, start + length).

INVARIANTS (normalise() enforces all of them and never repairs silently):
  1. version 1, tracks a list, each track {id, kind, clips}; ids unique across the whole timeline.
  2. kind in TRACK_KINDS.
  3. every clip: src non-empty, in >= 0, out > in, out - in >= MIN_CLIP, start >= 0, speed in SPEED_MIN..MAX_SPEED,
     pitch in PITCH_MODES, reverse a bool (and at most REVERSE_MAX seconds of source), freeze {at, duration} with
     at inside [in, out] and duration > 0, ramp a list of {at, speed} keyframes inside the clip, colour a validated grade
     (rules: mt.colour), stabilise a bool (P41).
  4. clips of one track may not overlap; they are returned sorted by start.
  5. transitions are validated (P39 owns their meaning: they only join touching clips, clamped to both).

LEGACY. `from_cfg(cfg, duration)` wraps a job that has no cfg["timeline"] into one video track with one clip, so every
operation works on old projects too. `to_cfg(timeline)` gives the value to store. With cfg["timeline"] absent the renderer
never sees this module, so every existing job renders the same bytes.

EDL RELATION. The EDL (P27) is a single-track, gapless, source-time view: the kept ranges played back to back. A timeline
track is a placed, possibly gapped view. `edl_from_timeline(timeline, track_id)` derives the EDL of one track - the clips in
start order, each contributing [in, out) at its own speed - which is what a renderer that only speaks EDL can consume. The
converse is not unique (an EDL has no gaps), which is why the timeline is the model and the EDL is the derived view.

OPERATIONS are pure: each returns a NEW timeline and raises TimelineError(code, message) instead of repairing input.
  place(timeline, track_id, clip)              add a clip (no overlap)
  trim(timeline, clip_id, side, delta)         'in' or 'out', source seconds; 'in' also moves the clip's start
  split(timeline, clip_id, at)                 split at a TIMELINE second
  move(timeline, clip_id, start, track_id=None) move within or across tracks
  ripple(timeline, clip_id, delta)             shift everything after this clip on its track (closing/opening a gap)
  resolve_overlaps(timeline, strategy)         'push' (default) | 'trim' | 'drop', deterministic
  snap_targets(timeline, track_id)             the times a drag snaps to; snap(t, targets, threshold) picks one
  snap_move(timeline, clip_id, start, threshold)  move with snapping
  ripple_delete(timeline, clip_id)             delete a clip and close the gap on its track (P43A)
  duration(timeline)                           the longest track, in timeline seconds
  clip_at(timeline, track_id, t)               the clip playing at timeline time t, or None
  edl_from_timeline(timeline, track_id)        {"segments": [{src_in, src_out, speed}]} for that track
  transition_before(track, i)                  the transition joining clips i-1 and i, or None (they must touch)
  clip_pieces(clip)                            the sub-clips a clip plays as (ramp keyframes / freeze / plain), with lengths
  composed_layout(track) / composed_duration(timeline)   where clips land once transitions overlap them
  upgrade_cfg(cfg, duration)                   the migration: cfg with cfg["timeline"] filled from the legacy video

Public: MODEL_VERSION, MAX_TRACKS, TRANSITIONS, MIN_CLIP, SPEED_MIN, MAX_SPEED, REVERSE_MAX, PITCH_MODES, TRACK_KINDS,
TimelineError, normalise, is_legacy, from_cfg, to_cfg, clip_pieces,
upgrade_cfg,
empty_timeline, duration, clip_at, edl_from_timeline, place, trim, split, move, ripple, resolve_overlaps, find_clip,
snap_targets, snap, snap_move, ripple_delete.
"""
import copy
import math

MODEL_VERSION = 1
MAX_TRACKS = 8           # P38: the render refuses more tracks than this (ffmpeg graph cost, not a model limit)
MIN_CLIP = 0.04          # source seconds; a shorter clip is an error, not something to repair
SPEED_MIN = 0.25         # P40: clip speed range the render supports (atempo chains cover it exactly)
MAX_SPEED = 4.0
REVERSE_MAX = 60.0       # P40: a reversed clip is held in memory whole, so a longer one is refused rather than swapped
TRACK_KINDS = ("video", "audio", "image")
PITCH_MODES = ("preserve", "shift")     # P40: "preserve" = atempo (pitch kept), "shift" = asetrate (pitch follows the speed)
TRANSITIONS = ("none", "fade", "fadeblack", "dissolve", "wipeleft", "wiperight", "wipeup", "wipedown",
               "slideleft", "slideright", "circleopen", "zoomin")      # P39: the ffmpeg xfade names, "none" = a hard cut
EPS = 1e-6


class TimelineError(ValueError):
    """Invalid input or an operation that would break an invariant. `code` is stable and machine-readable."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _num(v, name, lo=None, hi=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
        raise TimelineError("BAD_NUMBER", "%s must be a finite number" % name)
    x = float(v)
    if lo is not None and x < lo:
        raise TimelineError("OUT_OF_RANGE", "%s must be >= %s" % (name, lo))
    if hi is not None and x > hi:
        raise TimelineError("OUT_OF_RANGE", "%s must be <= %s" % (name, hi))
    return x


def clip_length(clip):
    """Timeline seconds a clip covers: its pieces (ramp keyframes, a freeze) summed, each at its own speed."""
    return math.fsum(p["length"] for p in clip_pieces(clip))


def clip_pieces(clip):
    """P40: the sub-clips a clip plays as, in order, with SOURCE ranges, speed and TIMELINE length:
      plain  -> one piece [in, out) at speed
      ramp   -> one piece per keyframe span, each at that keyframe's speed, so the ramp is continuous by construction
      freeze -> one piece holding the frame at freeze.at for freeze.duration (its source range is not played)
    A piece carries "reverse" when the clip is reversed. This is the one place that decides what a clip's length means."""
    a, b = float(clip["in"]), float(clip["out"])
    fz = clip.get("freeze")
    if fz:
        return [{"in": float(fz["at"]), "out": float(fz["at"]) + MIN_CLIP, "speed": 1.0,
                 "length": float(fz["duration"]), "freeze": True, "reverse": False}]
    keys = clip.get("ramp")
    if keys:
        out, cur = [], a
        for i, k in enumerate(keys):
            nxt = float(keys[i + 1]["at"]) if i + 1 < len(keys) else b
            if nxt - cur <= EPS:
                continue
            sp = float(k["speed"])
            out.append({"in": cur, "out": nxt, "speed": sp, "length": (nxt - cur) / sp,
                        "freeze": False, "reverse": bool(clip.get("reverse"))})
            cur = nxt
        if cur < b - EPS:                       # a ramp that stops before out: the last speed carries the tail
            sp = float(keys[-1]["speed"])
            out.append({"in": cur, "out": b, "speed": sp, "length": (b - cur) / sp,
                        "freeze": False, "reverse": bool(clip.get("reverse"))})
        return out
    sp = float(clip.get("speed", 1.0) or 1.0)
    return [{"in": a, "out": b, "speed": sp, "length": (b - a) / sp,
             "freeze": False, "reverse": bool(clip.get("reverse"))}]


def clip_end(clip):
    return float(clip["start"]) + clip_length(clip)


def transition_before(track, index):
    """P39: the transition joining clip `index-1` and clip `index` of a track, or None. It comes from the earlier clip's
    transitions.out, else the later clip's transitions.in, and only applies when the two clips TOUCH (a gap is a gap). The
    duration is clamped to both clips, so a short clip cannot ask for a transition longer than itself."""
    clips = track.get("clips", [])
    if index <= 0 or index >= len(clips):
        return None
    a, b = clips[index - 1], clips[index]
    if abs(float(b["start"]) - clip_end(a)) > 1e-6:
        return None
    spec = (a.get("transitions") or {}).get("out") or (b.get("transitions") or {}).get("in")
    if not spec or spec.get("type", "none") == "none":
        return None
    d = min(float(spec.get("duration", 0.0)), clip_length(a), clip_length(b))
    if d <= EPS:
        return None
    return {"type": spec["type"], "duration": d}


def composed_layout(track):
    """P39: where a track's clips actually land once its transitions overlap them. A transition of d seconds shortens the
    track by d at that junction and moves everything after it earlier by d, so the composed times differ from the placed ones.
    -> {"clips": [{clip, start, length, transition}], "duration": float}"""
    clips = track.get("clips", [])
    out, pos, shift = [], 0.0, 0.0
    for i, clip in enumerate(clips):
        tr = transition_before(track, i)
        start = float(clip["start"]) - shift
        length = clip_length(clip)
        if tr is not None:
            start -= tr["duration"]                 # the transition starts on the tail of the previous clip
            shift += tr["duration"]
        out.append({"clip": clip, "start": max(0.0, start), "length": length, "transition": tr})
        pos = start + length
    return {"clips": out, "duration": max(0.0, pos)}


def composed_duration(timeline):
    """P39: the length the render produces for a timeline (transitions overlap clips, so it is shorter than the placed end)."""
    return max([composed_layout(t)["duration"] for t in timeline.get("tracks", [])] or [0.0])


def empty_timeline():
    return {"version": MODEL_VERSION, "tracks": []}


def _clean_clip(raw, track_id, seen_ids):
    if not isinstance(raw, dict):
        raise TimelineError("BAD_CLIP", "a clip must be an object")
    cid = raw.get("id")
    if not isinstance(cid, str) or cid == "":
        raise TimelineError("BAD_ID", "a clip needs a non-empty string id")
    if cid in seen_ids:
        raise TimelineError("DUPLICATE_ID", "clip id %r is used twice" % cid)
    seen_ids.add(cid)
    src = raw.get("src")
    if not isinstance(src, str) or src == "":
        raise TimelineError("BAD_SRC", "clip %r needs a src" % cid)
    a = _num(raw.get("in"), "clip %r in" % cid, 0.0)
    b = _num(raw.get("out"), "clip %r out" % cid)
    if b <= a:
        raise TimelineError("REVERSED", "clip %r has out <= in" % cid)
    if b - a < MIN_CLIP - EPS:
        raise TimelineError("TOO_SHORT", "clip %r is shorter than %.3fs of source" % (cid, MIN_CLIP))
    speed = _num(raw.get("speed", 1.0), "clip %r speed" % cid, SPEED_MIN, MAX_SPEED)
    start = _num(raw.get("start", 0.0), "clip %r start" % cid, 0.0)
    out = {"id": cid, "src": src, "in": a, "out": b, "start": start, "speed": speed}
    if raw.get("pitch") is not None:
        if raw["pitch"] not in PITCH_MODES:
            raise TimelineError("BAD_PITCH", "clip %r pitch must be one of %r" % (cid, list(PITCH_MODES)))
        out["pitch"] = raw["pitch"]
    if raw.get("reverse"):
        if b - a > REVERSE_MAX + EPS:
            raise TimelineError("REVERSE_TOO_LONG", "clip %r reverses %.1fs of source, the limit is %.0fs"
                                % (cid, b - a, REVERSE_MAX))
        out["reverse"] = True
    if raw.get("freeze") is not None:
        fz = raw["freeze"]
        if not isinstance(fz, dict):
            raise TimelineError("BAD_FREEZE", "clip %r freeze must be an object {at, duration}" % cid)
        at = _num(fz.get("at", a), "clip %r freeze.at" % cid, 0.0)
        if at < a - EPS or at > b + EPS:
            raise TimelineError("BAD_FREEZE", "clip %r freeze.at must be inside [in, out]" % cid)
        dur = _num(fz.get("duration"), "clip %r freeze.duration" % cid, MIN_CLIP)
        out["freeze"] = {"at": at, "duration": dur}
    if raw.get("ramp") is not None:
        ramp = raw["ramp"]
        if not isinstance(ramp, (list, tuple)) or not ramp:
            raise TimelineError("BAD_RAMP", "clip %r ramp must be a non-empty list of {at, speed}" % cid)
        keys = []
        for k in ramp:
            if not isinstance(k, dict):
                raise TimelineError("BAD_RAMP", "clip %r ramp keyframes must be objects" % cid)
            at = _num(k.get("at"), "clip %r ramp.at" % cid, a, b)
            sp = _num(k.get("speed"), "clip %r ramp.speed" % cid, SPEED_MIN, MAX_SPEED)
            keys.append({"at": at, "speed": sp})
        keys.sort(key=lambda k: k["at"])
        if keys[0]["at"] > a + EPS:
            raise TimelineError("BAD_RAMP", "clip %r ramp must start at or before its in point" % cid)
        out["ramp"] = keys
    if raw.get("colour") is not None:
        from mt.colour import ColourError, clean_colour
        try:
            out["colour"] = clean_colour(raw["colour"])
        except ColourError as e:
            raise TimelineError(e.code, "clip %r colour: %s" % (cid, e)) from None
    if raw.get("stabilise"):
        out["stabilise"] = True
    if raw.get("transitions") is not None:
        out["transitions"] = _clean_transitions(raw["transitions"], cid)
    return out


def _clean_transitions(raw, cid):
    """P39: {"in": {...}?, "out": {...}?} where each side is {"type": TRANSITIONS, "duration": seconds >= 0}."""
    if not isinstance(raw, dict):
        raise TimelineError("BAD_TRANSITION", "clip %r transitions must be an object" % cid)
    out = {}
    for side in ("in", "out"):
        t = raw.get(side)
        if t is None:
            continue
        if not isinstance(t, dict):
            raise TimelineError("BAD_TRANSITION", "clip %r transitions.%s must be an object" % (cid, side))
        kind = t.get("type", "none")
        if kind not in TRANSITIONS:
            raise TimelineError("BAD_TRANSITION", "clip %r transitions.%s has an unknown type %r" % (cid, side, kind))
        dur = _num(t.get("duration", 0.0), "clip %r transitions.%s duration" % (cid, side), 0.0)
        out[side] = {"type": kind, "duration": dur}
    return out


def normalise(raw):
    """Validate a timeline and return a clean copy with the clips sorted by start. Raises TimelineError."""
    if not isinstance(raw, dict):
        raise TimelineError("BAD_TIMELINE", "the timeline must be an object")
    version = raw.get("version", MODEL_VERSION)
    if version != MODEL_VERSION:
        raise TimelineError("BAD_VERSION", "unsupported timeline version %r" % (version,))
    tracks = raw.get("tracks")
    if not isinstance(tracks, (list, tuple)):
        raise TimelineError("BAD_TRACKS", "tracks must be a list")
    if len(tracks) > MAX_TRACKS:
        raise TimelineError("TOO_MANY_TRACKS", "a timeline may hold at most %d tracks, got %d" % (MAX_TRACKS, len(tracks)))
    seen_ids = set()
    seen_tracks = set()
    out_tracks = []
    for t in tracks:
        if not isinstance(t, dict):
            raise TimelineError("BAD_TRACK", "a track must be an object")
        tid = t.get("id")
        if not isinstance(tid, str) or tid == "":
            raise TimelineError("BAD_ID", "a track needs a non-empty string id")
        if tid in seen_tracks:
            raise TimelineError("DUPLICATE_ID", "track id %r is used twice" % tid)
        seen_tracks.add(tid)
        kind = t.get("kind")
        if kind not in TRACK_KINDS:
            raise TimelineError("BAD_KIND", "track %r has an unknown kind %r" % (tid, kind))
        clips = t.get("clips", [])
        if not isinstance(clips, (list, tuple)):
            raise TimelineError("BAD_CLIPS", "track %r clips must be a list" % tid)
        clean = sorted((_clean_clip(c, tid, seen_ids) for c in clips), key=lambda c: (c["start"], c["id"]))
        for a, b in zip(clean, clean[1:]):
            if b["start"] < clip_end(a) - EPS:
                raise TimelineError("OVERLAP", "track %r: clips %r and %r overlap" % (tid, a["id"], b["id"]))
        if t.get("muted", False) is not True and t.get("muted", False) is not False:
            raise TimelineError("BAD_MUTE", "track %r muted must be a boolean" % tid)
        track = {"id": tid, "kind": kind, "clips": clean}
        if t.get("muted"):
            track["muted"] = True
        out_tracks.append(track)
    return {"version": MODEL_VERSION, "tracks": out_tracks}


def is_legacy(cfg):
    return not isinstance((cfg or {}).get("timeline"), dict)


def from_cfg(cfg, duration=None, track_id="v1", clip_id="clip1"):
    """The timeline of a job: cfg["timeline"] when present, else the legacy single video wrapped in one track."""
    cfg = cfg or {}
    if isinstance(cfg.get("timeline"), dict):
        return normalise(cfg["timeline"])
    video = cfg.get("video")
    if not isinstance(video, str) or video == "":
        return empty_timeline()
    if duration is None or float(duration) <= 0:
        raise TimelineError("NO_DURATION", "wrapping the legacy video needs the clip duration")
    return normalise({"version": MODEL_VERSION,
                      "tracks": [{"id": track_id, "kind": "video",
                                  "clips": [{"id": clip_id, "src": video, "in": 0.0, "out": float(duration),
                                             "start": 0.0, "speed": 1.0}]}]})


def to_cfg(timeline):
    """The value to store in a job (a clean copy)."""
    return normalise(timeline)


def upgrade_cfg(cfg, duration=None):
    """The migration: a copy of a job with cfg["timeline"] filled in from its legacy video. Idempotent - a job that
    already has a timeline is returned unchanged, so running it twice gives the same job. A job with no video, or one
    whose source length is unknown (duration=None: mt.engine.media.probe supplies it), is also returned unchanged rather
    than wrapped with a guessed length."""
    cfg = cfg or {}
    out = copy.deepcopy(cfg)
    if isinstance(cfg.get("timeline"), dict):
        return out
    if not isinstance(cfg.get("video"), str) or cfg.get("video") == "":
        return out
    if duration is None or float(duration) <= 0:
        return out
    out["timeline"] = from_cfg(cfg, duration)
    return out


# ---- queries -----------------------------------------------------------------------------------------------------------------
def find_clip(timeline, clip_id):
    """-> (track, clip) or raises NOT_FOUND."""
    for track in timeline.get("tracks", []):
        for clip in track.get("clips", []):
            if clip["id"] == clip_id:
                return track, clip
    raise TimelineError("NOT_FOUND", "no clip with id %r" % clip_id)


def find_track(timeline, track_id):
    for track in timeline.get("tracks", []):
        if track["id"] == track_id:
            return track
    raise TimelineError("NOT_FOUND", "no track with id %r" % track_id)


def duration(timeline):
    """The longest track in timeline seconds (0.0 for an empty timeline)."""
    return max([clip_end(c) for t in timeline.get("tracks", []) for c in t.get("clips", [])] or [0.0])


def clip_at(timeline, track_id, t):
    """The clip playing at timeline time t on that track, or None (half-open ranges: a clip on a boundary belongs to the
    one that starts there)."""
    try:
        track = find_track(timeline, track_id)
    except TimelineError:
        return None
    for clip in track.get("clips", []):
        if clip["start"] - EPS <= t < clip_end(clip) - EPS:
            return clip
    return None


def edl_from_timeline(timeline, track_id=None):
    """The EDL view of one track (the first video track by default): clips in start order, each [in, out) at its speed.
    Gaps are not represented - an EDL is gapless - which is why this is a derived view, not the model."""
    tracks = timeline.get("tracks", [])
    if track_id is None:
        track_id = next((t["id"] for t in tracks if t["kind"] == "video"), tracks[0]["id"] if tracks else None)
    if track_id is None:
        return {"segments": []}
    track = find_track(timeline, track_id)
    return {"segments": [{"src_in": c["in"], "src_out": c["out"], "speed": c["speed"]}
                         for c in sorted(track["clips"], key=lambda c: (c["start"], c["id"]))]}


# ---- composed time (P44C) -----------------------------------------------------------------------------------------------------
class ComposedMap:
    """P44C: PLACED timeline seconds -> COMPOSED seconds for one track.

    A transition of d seconds overlaps the tail of the outgoing clip with the head of the incoming one, so everything from that
    junction on lands d seconds earlier (composed_layout). Within a clip the offset is constant, so the map is a step function:
    composed(t) = t - (the summed transition durations of the junctions at or before t). For a time inside a gap the same
    offset applies (the gap keeps its length, it just moves with the track).

    It duck-types the two methods mt.edl's registry-driven remap uses (`map_span`, `src_to_out`), so the SAME timed-key
    registry remaps a cfg onto composed time, with no second list of keys to keep in sync.
    """

    def __init__(self, timeline, track_id=None):
        self.track_id = track_id
        self.breaks = []            # [(placed_start, shift_after_this_clip)] in clip order
        self.shift = 0.0
        track = _map_track(timeline, track_id)
        if track is not None:
            self.track_id = track["id"]
            for i, clip in enumerate(track["clips"]):
                tr = transition_before(track, i)
                if tr is not None:
                    self.shift += float(tr["duration"])
                self.breaks.append((float(clip["start"]), self.shift))

    def identity(self):
        """True when no transition shortens the track: placed and composed time are the same, so nothing needs remapping."""
        return not self.breaks or all(abs(sh) <= 1e-12 for _s, sh in self.breaks)

    def shift_at(self, t):
        """How many seconds earlier the placed second t lands (0 before the first junction)."""
        out = 0.0
        for start, sh in self.breaks:
            if float(t) + 1e-9 >= start:
                out = sh
            else:
                break
        return out

    def src_to_out(self, t):
        return max(0.0, float(t) - self.shift_at(t))

    def map_span(self, start, end):
        """[start, end) -> (composed start, composed end); None for an empty span (mt.edl's remap contract)."""
        s, e = float(start), float(end)
        if e <= s:
            return None
        # At a junction the outgoing end maps with its old offset and the incoming start with its new one.
        # The image of a crossing span is contiguous (its pieces overlap), so keep its whole visible extent.
        shift = self.shift_at(s)
        lo, hi = s - shift, s - shift
        for boundary, after in self.breaks:
            if s < boundary < e:
                hi = max(hi, boundary - shift)
                lo = min(lo, boundary - after)
                shift = after
        hi = max(hi, e - shift)
        return (max(0.0, lo), hi) if hi > max(0.0, lo) else None


def _map_track(timeline, track_id=None):
    """The track the composed map is built from: the named one, else the first video track with clips, else the first track
    with clips (an item overlays the film, so the picture track is what it is timed against)."""
    tracks = timeline.get("tracks", []) if isinstance(timeline, dict) else []
    if track_id is not None:
        return find_track(timeline, track_id)
    for t in tracks:
        if t.get("kind") == "video" and t.get("clips"):
            return t
    for t in tracks:
        if t.get("clips"):
            return t
    return None


def composed_map(timeline, track_id=None):
    """The ComposedMap of a timeline (see the class)."""
    return ComposedMap(timeline, track_id)


def remap_cfg_to_composed(cfg, timeline, track_id=None):
    """P44C: a deep copy of cfg whose REGISTERED timed keys (texts, elements, video_layers, the T4 keys: mt.edl's registry) are
    in composed time. cfg itself is never touched, and a timeline without transitions returns the cfg it was given, so a job
    that has nothing to remap builds exactly the items it built before."""
    cmap = composed_map(timeline, track_id)
    if cmap.identity():
        return cfg
    from mt.edl import remap_cfg_timing            # lazy: mt.edl imports this module's siblings, not the reverse
    return remap_cfg_timing(cmap, cfg)


# ---- operations --------------------------------------------------------------------------------------------------------------
def _with_clips(timeline, track_id, clips):
    """A copy of the timeline with one track's clip list replaced."""
    out = copy.deepcopy(timeline)
    find_track(out, track_id)["clips"] = clips
    return normalise(out)


def place(timeline, track_id, clip):
    """Adds a clip to a track. Overlap with a clip already there is an error (see resolve_overlaps)."""
    track = find_track(timeline, track_id)
    clips = list(track.get("clips", [])) + [copy.deepcopy(clip)]
    return _with_clips(timeline, track_id, clips)


def trim(timeline, clip_id, side, delta):
    """Trims a clip's source range by `delta` seconds (positive = shorter on that side). Trimming 'in' moves the clip's
    timeline start so the picture does not jump."""
    if side not in ("in", "out"):
        raise TimelineError("BAD_SIDE", "side must be 'in' or 'out'")
    track, clip = find_clip(timeline, clip_id)
    d = _num(delta, "delta")
    new = copy.deepcopy(clip)
    if side == "in":
        new["in"] = clip["in"] + d
        new["start"] = clip["start"] + d / clip["speed"]
    else:
        new["out"] = clip["out"] - d
    if new["out"] - new["in"] < MIN_CLIP - EPS:
        raise TimelineError("TOO_SHORT", "trimming %r would leave less than %.3fs" % (clip_id, MIN_CLIP))
    if new["start"] < -EPS:
        raise TimelineError("OUT_OF_RANGE", "trimming %r would start before zero" % clip_id)
    clips = [new if c["id"] == clip_id else c for c in track["clips"]]
    return _with_clips(timeline, track["id"], clips)


def split(timeline, clip_id, at):
    """Splits a clip at a TIMELINE second strictly inside it. The two halves keep the source continuity."""
    track, clip = find_clip(timeline, clip_id)
    t = _num(at, "at")
    start, end = clip["start"], clip_end(clip)
    if not (start + MIN_CLIP / clip["speed"] - EPS <= t <= end - MIN_CLIP / clip["speed"] + EPS):
        raise TimelineError("OUT_OF_RANGE", "split point %.3f is not inside clip %r" % (t, clip_id))
    cut_src = clip["in"] + (t - start) * clip["speed"]
    left = {**copy.deepcopy(clip), "out": cut_src}
    right = {**copy.deepcopy(clip), "id": "%s.2" % clip_id, "in": cut_src, "start": t}
    base = clip_id
    n = 2
    ids = {c["id"] for tr in timeline["tracks"] for c in tr["clips"]}
    while right["id"] in ids:
        n += 1
        right["id"] = "%s.%d" % (base, n)
    clips = []
    for c in track["clips"]:
        if c["id"] == clip_id:
            clips.extend([left, right])
        else:
            clips.append(c)
    return _with_clips(timeline, track["id"], clips)


def move(timeline, clip_id, start, track_id=None):
    """Moves a clip to a new timeline start, optionally on another track of the same kind."""
    track, clip = find_clip(timeline, clip_id)
    s = _num(start, "start", 0.0)
    target_id = track_id or track["id"]
    target = find_track(timeline, target_id)
    if target["id"] != track["id"] and target["kind"] != track["kind"]:
        raise TimelineError("KIND_MISMATCH", "cannot move a %s clip to a %s track" % (track["kind"], target["kind"]))
    moved = {**copy.deepcopy(clip), "start": s}
    if target["id"] == track["id"]:
        clips = [moved if c["id"] == clip_id else c for c in track["clips"]]
        return _with_clips(timeline, track["id"], clips)
    src_clips = [c for c in track["clips"] if c["id"] != clip_id]
    dst_clips = list(target["clips"]) + [moved]
    out = _with_clips(timeline, track["id"], src_clips)
    return _with_clips(out, target["id"], dst_clips)


def ripple(timeline, clip_id, delta):
    """Shifts every clip that starts at or after this clip's END on the same track by `delta` (negative closes a gap)."""
    track, clip = find_clip(timeline, clip_id)
    d = _num(delta, "delta")
    end = clip_end(clip)
    clips = []
    for c in track["clips"]:
        if c["start"] >= end - EPS and c["id"] != clip_id:
            moved = {**copy.deepcopy(c), "start": c["start"] + d}
            if moved["start"] < -EPS:
                raise TimelineError("OUT_OF_RANGE", "ripple would push %r before zero" % c["id"])
            clips.append(moved)
        else:
            clips.append(copy.deepcopy(c))
    return _with_clips(timeline, track["id"], clips)


def snap_targets(timeline, track_id=None):
    """P43A: the times a drag should snap to - 0, the start and end of every clip on the track (or on every track when
    track_id is None) and the timeline's composed length, deduplicated and sorted."""
    tracks = [t for t in timeline.get("tracks", []) if track_id is None or t["id"] == track_id]
    out = {0.0, round(composed_duration(timeline), 6)}
    for t in tracks:
        for c in t.get("clips", []):
            out.add(round(float(c["start"]), 6))
            out.add(round(clip_end(c), 6))
    return sorted(out)


def snap(t, targets, threshold=0.15):
    """P43A: the nearest target within `threshold` of t, else t itself. The tie goes to the earlier target, and the input is
    returned unchanged when there is nothing to snap to (so a drag with snap off is just snap(..., threshold=0))."""
    if threshold <= 0 or not targets:
        return float(t)
    best, best_d = float(t), float(threshold) + 1e-9
    for cand in targets:
        d = abs(float(cand) - float(t))
        if d < best_d - 1e-12 or (abs(d - best_d) <= 1e-12 and float(cand) < best):
            best, best_d = float(cand), d
    return best


def snap_move(timeline, clip_id, start, threshold=0.15, track_id=None):
    """P43A: move a clip to the nearest snap point (its own start/end are not targets, so a clip does not snap to itself)."""
    track, clip = find_clip(timeline, clip_id)
    targets = [x for x in snap_targets(timeline, track["id"])
               if abs(x - float(clip["start"])) > 1e-9 and abs(x - clip_end(clip)) > 1e-9]
    return move(timeline, clip_id, snap(start, targets, threshold), track_id)


def ripple_delete(timeline, clip_id):
    """P43A: remove a clip and close the gap - everything that starts at or after its end on that track moves earlier by the
    clip's own length. The inverse of a ripple insert, and the operation an editor's "ripple delete" key runs."""
    track, clip = find_clip(timeline, clip_id)
    length = clip_length(clip)
    end = clip_end(clip)
    clips = []
    for c in track["clips"]:
        if c["id"] == clip_id:
            continue
        if c["start"] >= end - EPS:
            moved = {**copy.deepcopy(c), "start": max(0.0, c["start"] - length)}
            clips.append(moved)
        else:
            clips.append(copy.deepcopy(c))
    return _with_clips(timeline, track["id"], clips)


def resolve_overlaps(timeline, strategy="push"):
    """Makes every track non-overlapping. 'push' (default) moves the later clip to the previous one's end, 'trim' cuts the
    earlier clip so the later one can start where it does, 'drop' removes the later clip. Deterministic."""
    if strategy not in ("push", "trim", "drop"):
        raise TimelineError("BAD_STRATEGY", "strategy must be push, trim or drop")
    out = copy.deepcopy(timeline)
    for track in out["tracks"]:
        clips = sorted(track.get("clips", []), key=lambda c: (c["start"], c["id"]))
        kept = []
        for c in clips:
            if not kept:
                kept.append(c)
                continue
            prev = kept[-1]
            if c["start"] >= clip_end(prev) - EPS:
                kept.append(c)
                continue
            if strategy == "push":
                kept.append({**c, "start": clip_end(prev)})
            elif strategy == "trim":
                room = (c["start"] - prev["start"]) * prev["speed"]
                if prev["in"] + room >= prev["in"] + MIN_CLIP - EPS:
                    prev["out"] = prev["in"] + room
                    kept.append(c)
                else:
                    kept.append({**c, "start": clip_end(prev)})
            # 'drop': the later clip disappears
        track["clips"] = kept
    return normalise(out)
