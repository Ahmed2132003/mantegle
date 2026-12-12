"""mt.audio_graph - P33: the audio chain of a render, as one filter_complex fragment.

cfg["audio"] is OFF by default. With it off (or absent, or junk) build_audio_graph returns None and build_ffmpeg_cmd emits
exactly the command it emitted before, so every existing golden stays byte-identical.

SHAPE (every key optional; junk falls back to the default):
    {"on": true,
     "loudnorm": {"on": true, "target_lufs": -14, "true_peak": -1.5, "lra": 11, "two_pass": false, "measured": null},
     "denoise": {"on": false, "mode": "afftdn", "nr": 12, "model": null},
     "voice": {"preset": "off"},                     # off | clean | podcast | bright
     "music": {"path": "music.mp3", "gain_db": -18, "ducking": {"on": true, "threshold": 0.05, "ratio": 8,
                                                                "attack": 20, "release": 400}},
     "automation": [{"t": 1.0, "gain_db": -4.0}],    # volume points on the music bed
     "sfx": {"dir": "sfx/", "items": [{"t": 0.5, "file": "whoosh.wav", "gain_db": -6}]},
     "output": {"codec": "aac", "bitrate": "192k", "rate": 48000}}

CHAIN, in order: voice (denoise -> preset EQ/compressor) -> music bed (gain, volume automation, ducking keyed by the voice)
-> sfx (delayed to their event time, mixed with the bed) -> amix with the voice -> loudnorm. `arnndn` is used for denoise
when a model path is given, otherwise `afftdn`. Ducking uses `sidechaincompress` with the voice as the sidechain, so the
music drops while somebody talks and comes back after.

TWO-PASS LOUDNESS: pass `loudnorm.measured` (the dict `measure_loudnorm` returns) to get a linear two-pass normalisation;
without it the chain uses the single-pass loudnorm, which is what the default does.

DETERMINISM: the fragment is built from normalised numbers with fixed formatting, so the same cfg always gives the same
string (the selftest snapshots it).
"""

AUDIO_DEFAULTS = {
    "on": False,
    "loudnorm": {"on": True, "target_lufs": -14.0, "true_peak": -1.5, "lra": 11.0, "two_pass": False, "measured": None},
    "denoise": {"on": False, "mode": "afftdn", "nr": 12.0, "model": None},
    "voice": {"preset": "off"},
    "music": {"path": None, "gain_db": -18.0, "ducking": {"on": True, "threshold": 0.02, "ratio": 8.0,
                                                          "attack": 20.0, "release": 400.0}},
    "automation": [],
    "sfx": {"dir": None, "items": []},
    "output": {"codec": "aac", "bitrate": "192k", "rate": 48000},
}
VOICE_PRESETS = {
    "off": (),
    "clean": ("highpass=f=80", "equalizer=f=250:t=q:w=1:g=-2", "equalizer=f=3000:t=q:w=1.2:g=2"),
    "podcast": ("highpass=f=90", "equalizer=f=200:t=q:w=1:g=-3", "equalizer=f=2500:t=q:w=1:g=3",
                "acompressor=threshold=0.089:ratio=3:attack=20:release=250"),
    "bright": ("highpass=f=100", "equalizer=f=4000:t=q:w=1:g=3"),
}
SILENCE = "anullsrc=r=48000:cl=stereo"


def _num(v, lo=None, hi=None, default=None):
    try:
        if isinstance(v, bool) or v is None:
            return default
        x = float(v)
        if x != x or x in (float("inf"), float("-inf")):
            return default
        if lo is not None:
            x = max(lo, x)
        if hi is not None:
            x = min(hi, x)
        return x
    except (TypeError, ValueError):
        return default


def _on(v, default=False):
    if isinstance(v, bool):
        return v
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "y", "on")
    if isinstance(v, (int, float)):
        return bool(v)
    return default


def _g(v):
    return "%.4g" % v


def _copy(raw, base):
    """raw dict over the defaults, one level deep, unknown keys kept."""
    out = {}
    for k, v in base.items():
        if isinstance(v, dict):
            out[k] = dict(v)
        elif isinstance(v, list):
            out[k] = list(v)
        else:
            out[k] = v
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k].update(v)
        else:
            out[k] = v
    return out


def audio_cfg(raw):
    """Normalise cfg["audio"] into a complete dict. Never raises; junk gives the OFF default."""
    out = _copy(raw, AUDIO_DEFAULTS)
    try:
        out["on"] = _on(raw.get("on") if isinstance(raw, dict) else None, False)
        ln = out["loudnorm"]
        ln["on"] = _on(ln.get("on"), True)
        ln["target_lufs"] = _num(ln.get("target_lufs"), -70.0, -5.0, -14.0)
        ln["true_peak"] = _num(ln.get("true_peak"), -9.0, 0.0, -1.5)
        ln["lra"] = _num(ln.get("lra"), 1.0, 50.0, 11.0)
        ln["two_pass"] = _on(ln.get("two_pass"), False)
        dn = out["denoise"]
        dn["on"] = _on(dn.get("on"), False)
        dn["mode"] = "arnndn" if str(dn.get("mode", "")).strip().lower() == "arnndn" else "afftdn"
        dn["nr"] = _num(dn.get("nr"), 0.0, 97.0, 12.0)
        dn["model"] = dn.get("model") if isinstance(dn.get("model"), str) and dn.get("model") else None
        vp = str((out.get("voice") or {}).get("preset", "off")).strip().lower()
        out["voice"] = {"preset": vp if vp in VOICE_PRESETS else "off"}
        mu = out["music"]
        mu["path"] = mu.get("path") if isinstance(mu.get("path"), str) and mu.get("path") else None
        mu["gain_db"] = _num(mu.get("gain_db"), -60.0, 12.0, -18.0)
        dk = mu.get("ducking") if isinstance(mu.get("ducking"), dict) else {}
        mu["ducking"] = {"on": _on(dk.get("on"), True),
                         "threshold": _num(dk.get("threshold"), 0.000976563, 1.0, 0.02),
                         "ratio": _num(dk.get("ratio"), 1.0, 20.0, 8.0),
                         "attack": _num(dk.get("attack"), 0.01, 2000.0, 20.0),
                         "release": _num(dk.get("release"), 0.01, 9000.0, 400.0)}
        auto = []
        for p in out.get("automation") or []:
            if isinstance(p, dict):
                t = _num(p.get("t"), 0.0, None, None)
                g = _num(p.get("gain_db"), -60.0, 24.0, None)
                if t is not None and g is not None:
                    auto.append({"t": t, "gain_db": g})
        out["automation"] = sorted(auto, key=lambda p: p["t"])
        sfx = out.get("sfx") if isinstance(out.get("sfx"), dict) else {}
        items = []
        for it in sfx.get("items") or []:
            if isinstance(it, dict) and isinstance(it.get("file"), str) and it.get("file"):
                items.append({"t": _num(it.get("t"), 0.0, None, 0.0), "file": it["file"],
                              "gain_db": _num(it.get("gain_db"), -60.0, 24.0, -6.0)})
        out["sfx"] = {"dir": sfx.get("dir") if isinstance(sfx.get("dir"), str) else None,
                      "items": sorted(items, key=lambda p: (p["t"], p["file"]))}
        o = out["output"]
        o["codec"] = str(o.get("codec") or "aac")
        o["bitrate"] = str(o.get("bitrate") or "192k")
        o["rate"] = int(_num(o.get("rate"), 8000, 192000, 48000))
    except Exception:
        return _copy(None, AUDIO_DEFAULTS)
    return out


def volume_expr(points, base_db=0.0):
    """Volume points -> one ffmpeg volume expression in t (piecewise linear, dB), or None for no points."""
    if not points:
        return None
    pts = sorted(((float(p["t"]), float(p["gain_db"])) for p in points), key=lambda p: p[0])
    expr = _g(pts[-1][1])
    for i in range(len(pts) - 2, -1, -1):
        (t0, v0), (t1, v1) = pts[i], pts[i + 1]
        span = t1 - t0
        if span <= 1e-9:
            lerp = _g(v1)
        else:
            lerp = "(%s+(%s)*min(max((t-%s)/%s,0),1))" % (_g(v0), _g(v1 - v0), _g(t0), _g(span))
        expr = "if(lt(t,%s),%s,%s)" % (_g(t1), lerp, expr)
    return expr


def _lab(v):
    """A filter_complex stream reference: '1:a:0' -> '[1:a:0]', '[ea]' unchanged, None -> None."""
    if not v:
        return None
    return v if v.startswith("[") else "[%s]" % v


def build_audio_graph(cfg, info, voice=None, first_index=0, duration=None):
    """-> None when cfg["audio"] is off, else {inputs, filter, label, post, rate}.

    voice: the label the caller already has for the spoken audio (e.g. "[ea]" from the P28A EDL), "1:a:0" or None.
    first_index: ffmpeg input index of the first extra file this graph needs (music, then the sfx in order).
    duration: output seconds (used for the silent base and to clamp the sfx delays)."""
    ac = audio_cfg((cfg or {}).get("audio"))
    if not ac["on"]:
        return None
    dur = _num(duration, 0.0, None, None)
    if dur is None:
        dur = _num((info or {}).get("duration"), 0.0, None, 0.0)
    rate = ac["output"]["rate"]
    inputs, parts = [], []
    idx = int(first_index)

    # ---- voice: denoise + preset EQ/compressor ---------------------------------------------------------------
    vparts = []
    if ac["denoise"]["on"]:
        if ac["denoise"]["mode"] == "arnndn" and ac["denoise"]["model"]:
            vparts.append("arnndn=m='%s'" % ac["denoise"]["model"].replace("'", ""))
        else:
            vparts.append("afftdn=nr=%s" % _g(ac["denoise"]["nr"]))
    vparts.extend(VOICE_PRESETS[ac["voice"]["preset"]])
    vlab = _lab(voice)
    if vlab is None:                                   # no voice in the source: a silent base keeps the graph valid
        head = SILENCE + (",atrim=0:%.3f" % dur if dur else "")
        parts.append("%s%s[voice]" % (head, ("," + ",".join(vparts)) if vparts else ""))
        vlab = "[voice]"
    elif vparts:
        parts.append("%s%s[voice]" % (vlab, "," + ",".join(vparts)))
        vlab = "[voice]"

    # ---- music bed: gain, volume automation, ducking keyed by the voice --------------------------------------
    bed = None
    if ac["music"]["path"]:
        inputs.append(ac["music"]["path"])
        chain = ["[%d:a]aresample=%d" % (idx, rate), "volume=%sdB" % _g(ac["music"]["gain_db"])]
        idx += 1
        vex = volume_expr(ac["automation"])
        if vex:
            chain.append("volume=volume='%s':eval=frame" % vex)
        parts.append("%s[bed0]" % ",".join(chain))
        bed = "[bed0]"
        if ac["music"]["ducking"]["on"]:
            d = ac["music"]["ducking"]
            parts.append("%s%ssidechaincompress=threshold=%s:ratio=%s:attack=%s:release=%s[bed1]"
                         % (bed, vlab, _g(d["threshold"]), _g(d["ratio"]), _g(d["attack"]), _g(d["release"])))
            bed = "[bed1]"

    # ---- sfx on events: delayed to their time, then mixed into the bed ---------------------------------------
    sfx_labels = []
    for it in ac["sfx"]["items"]:
        path = it["file"]
        if ac["sfx"]["dir"] and not (path.startswith("/") or (len(path) > 1 and path[1] == ":")):
            path = "%s/%s" % (ac["sfx"]["dir"].rstrip("/\\"), path)
        inputs.append(path)
        delay = int(round(max(0.0, it["t"]) * 1000))
        parts.append("[%d:a]aresample=%d,adelay=%d|%d,volume=%sdB[sfx%d]"
                     % (idx, rate, delay, delay, _g(it["gain_db"]), len(sfx_labels)))
        idx += 1
        sfx_labels.append("[sfx%d]" % len(sfx_labels))
    if sfx_labels:
        if bed:
            parts.append("%s%samix=inputs=%d:duration=first:dropout_transition=0[bedx]"
                         % (bed, "".join(sfx_labels), 1 + len(sfx_labels)))
        else:
            parts.append("%samix=inputs=%d:duration=first:dropout_transition=0[bedx]"
                         % ("".join(sfx_labels), len(sfx_labels)))
        bed = "[bedx]"

    # ---- mix + loudness --------------------------------------------------------------------------------------
    if bed:
        parts.append("%s%samix=inputs=2:duration=first:dropout_transition=0[mix]" % (vlab, bed))
        mix = "[mix]"
    else:
        mix = vlab
    tail = []
    if ac["loudnorm"]["on"]:
        ln = ac["loudnorm"]
        m = ln.get("measured") if isinstance(ln.get("measured"), dict) else None
        if ln["two_pass"] and m:
            tail.append("loudnorm=I=%s:TP=%s:LRA=%s:measured_I=%s:measured_TP=%s:measured_LRA=%s:"
                        "measured_thresh=%s:offset=%s:linear=true"
                        % (_g(ln["target_lufs"]), _g(ln["true_peak"]), _g(ln["lra"]),
                           _g(_num(m.get("input_i"), default=ln["target_lufs"])),
                           _g(_num(m.get("input_tp"), default=ln["true_peak"])),
                           _g(_num(m.get("input_lra"), default=ln["lra"])),
                           _g(_num(m.get("input_thresh"), default=-24.0)),
                           _g(_num(m.get("target_offset"), default=0.0))))
        else:
            tail.append("loudnorm=I=%s:TP=%s:LRA=%s" % (_g(ln["target_lufs"]), _g(ln["true_peak"]), _g(ln["lra"])))
    tail.append("aresample=%d" % rate)
    parts.append("%s%s[aout]" % (mix, ",".join(tail)))
    return {"inputs": inputs, "filter": ";".join(parts), "label": "[aout]",
            "post": ["-c:a", ac["output"]["codec"], "-b:a", ac["output"]["bitrate"]], "rate": rate}


def measure_loudnorm(media):
    """One ffmpeg analysis pass -> the dict loudnorm's two-pass mode wants (input_i, input_tp, input_lra, input_thresh,
    target_offset), or None when ffmpeg cannot read the file."""
    import json
    import subprocess
    from mt import common as _c
    try:
        r = subprocess.run([_c.FFMPEG, "-v", "info", "-nostdin", "-i", str(media), "-vn",
                            "-af", "loudnorm=print_format=json", "-f", "null", "-"],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           text=True, encoding="utf-8", errors="replace")
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    text = (r.stderr or "") + "\n" + (r.stdout or "")
    start = text.rfind("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start:end + 1])
    except ValueError:
        return None
    keys = ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")
    return {k: data.get(k) for k in keys}
