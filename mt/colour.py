"""mt.colour - P41: colour grading as DATA. Pure: builds ffmpeg filter strings, touches no file and runs nothing.

CFG SHAPE (both places use the same keys):
    cfg["colour"]                    the GLOBAL grade, applied to the whole finished frame
    cfg["timeline"]["tracks"][].clips[].colour    a PER-CLIP grade, applied to that clip before it joins its track
    {"lut": "path/to/look.cube",     # .cube (or .3dl) via lut3d; the path is escaped for ffmpeg (see lut_filter)
     "brightness": -1..1, "contrast": 0..4, "saturation": 0..4, "gamma": 0.1..10,
     "temperature": -100..100,       # negative = cooler, positive = warmer (approximated with colorbalance)
     "tint": -100..100,              # negative = green, positive = magenta
     "vignette": 0..1, "sharpen": 0..2,
     "preset": "cinematic"}          # a name from PRESETS, merged under the explicit keys

ORDER OF THE CHAIN (fixed, so two grades always combine the same way): lut3d -> eq -> colorbalance -> vignette -> unsharp.
Anything absent is skipped, and an empty grade returns "" so a clip without a grade builds the exact same filter as before.

Public: COLOUR_KEYS, RANGES, PRESETS, clean_colour, colour_filter, lut_filter, escape_path.
"""
import os

RANGES = {"brightness": (-1.0, 1.0), "contrast": (0.0, 4.0), "saturation": (0.0, 4.0), "gamma": (0.1, 10.0),
          "temperature": (-100.0, 100.0), "tint": (-100.0, 100.0), "vignette": (0.0, 1.0), "sharpen": (0.0, 2.0)}
COLOUR_KEYS = tuple(RANGES) + ("lut", "preset")

PRESETS = {
    "none": {},
    "cinematic": {"contrast": 1.12, "saturation": 0.92, "temperature": -8, "vignette": 0.25},
    "warm": {"temperature": 28, "saturation": 1.05, "brightness": 0.03},
    "cool": {"temperature": -28, "saturation": 0.95},
    "vivid": {"saturation": 1.35, "contrast": 1.1, "sharpen": 0.4},
    "mono": {"saturation": 0.0, "contrast": 1.15},
    "faded": {"contrast": 0.85, "saturation": 0.8, "brightness": 0.06, "gamma": 1.1},
}


class ColourError(ValueError):
    """Invalid colour settings. `code` is stable: BAD_COLOUR | UNKNOWN_KEY | OUT_OF_RANGE | BAD_PRESET | BAD_LUT."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def clean_colour(raw):
    """A validated, flat colour dict (preset expanded, only known keys). Raises ColourError. None -> {}."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ColourError("BAD_COLOUR", "colour must be an object")
    out = {}
    preset = raw.get("preset")
    if preset is not None:
        if preset not in PRESETS:
            raise ColourError("BAD_PRESET", "unknown colour preset %r (known: %s)" % (preset, ", ".join(sorted(PRESETS))))
        out.update(PRESETS[preset])
        out["preset"] = preset
    for k, v in raw.items():
        if k not in COLOUR_KEYS:
            raise ColourError("UNKNOWN_KEY", "unknown colour key %r" % (k,))
        if k == "preset":
            continue
        if k == "lut":
            if v in (None, ""):
                continue
            if not isinstance(v, str):
                raise ColourError("BAD_LUT", "lut must be a path string")
            out["lut"] = v
            continue
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ColourError("OUT_OF_RANGE", "colour %s must be a number" % k)
        lo, hi = RANGES[k]
        if not (lo - 1e-9 <= float(v) <= hi + 1e-9):
            raise ColourError("OUT_OF_RANGE", "colour %s must be between %s and %s" % (k, lo, hi))
        out[k] = float(v)
    return out


def escape_path(path):
    """Escape a file path for an ffmpeg filter argument (P41, the Windows case): backslashes are doubled, and the characters
    that end or split a filter argument (':' ',' ''' '[' ']' ';' '=') are backslash-escaped, then the whole thing is single
    quoted so the shell and ffmpeg both read it as one value. ffmpeg reads C:\\clips\\look.cube as C:/clips/look.cube."""
    p = str(path).replace("\\", "/")
    out = []
    for ch in p:
        if ch in ":'[],;=":
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "'" + "".join(out) + "'"


def lut_filter(path):
    """The lut3d filter for one .cube/.3dl file. Raises ColourError BAD_LUT when the file is missing, so a typo is a message
    and not an ffmpeg crash in the middle of a render."""
    if not path or not os.path.isfile(str(path)):
        raise ColourError("BAD_LUT", "LUT file not found: %s" % (path,))
    ext = os.path.splitext(str(path))[1].lower()
    if ext not in (".cube", ".3dl", ".dat", ".m3d"):
        raise ColourError("BAD_LUT", "LUT must be a .cube/.3dl/.dat/.m3d file, got %s" % (ext or "no extension"))
    return "lut3d=file=%s:interp=tetrahedral" % escape_path(path)


def colour_filter(raw, allow_missing_lut=False):
    """The ffmpeg filter chain for a colour dict ("" when there is nothing to do). `allow_missing_lut` keeps a missing LUT out
    of the chain instead of raising (the render uses it so one bad LUT does not stop a job; the probe path does not)."""
    c = clean_colour(raw)
    parts = []
    if c.get("lut"):
        try:
            parts.append(lut_filter(c["lut"]))
        except ColourError:
            if not allow_missing_lut:
                raise
    eq = []
    for k, name in (("brightness", "brightness"), ("contrast", "contrast"), ("saturation", "saturation"),
                    ("gamma", "gamma")):
        if k in c:
            eq.append("%s=%.4f" % (name, c[k]))
    if eq:
        parts.append("eq=" + ":".join(eq))
    if c.get("temperature") or c.get("tint"):
        t = float(c.get("temperature", 0.0)) / 100.0
        g = float(c.get("tint", 0.0)) / 100.0
        # an approximation: warm pushes the midtones red and pulls blue, tint pushes green (negative) or magenta (positive)
        parts.append("colorbalance=rm=%.4f:bm=%.4f:gm=%.4f" % (t * 0.35, -t * 0.35, g * 0.25))
    if c.get("vignette"):
        parts.append("vignette=angle=%.4f" % (0.15 + 0.85 * float(c["vignette"])))
    if c.get("sharpen"):
        parts.append("unsharp=5:5:%.4f:5:5:0" % (float(c["sharpen"])))
    return ",".join(parts)
