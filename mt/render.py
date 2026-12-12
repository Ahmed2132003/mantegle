"""mt.render - moved from montage.py by tools/mt_move.py"""
from mt.common import get_template
from mt.draw import Item, _img_ok, draw_item, load_image_sprite, make_text_sprite, resolve_pos
from mt.fonts import _font_ok, _font_or_fallback, default_font, is_rtl_text
from mt.common import FFMPEG, _WARNED, _hex0x, _require_ffmpeg, _vid_ok, _warn, probe
from mt.captions import caption_streams, make_rich_sprite, parse_srt, remap_srt_cues, stream_groups, t2_caption_items
from mt.split import SPLIT_T, compute_splits, split_at, split_boxes
from mt.anim import anim_state
import os
from pathlib import Path
import json
from PIL import Image
import subprocess
import tempfile
import shutil
import math
import time
import threading
import queue
import types


def _engine_ctx():
    """The active mt.engine.events.RunContext or None. Always None for the CLI (that module is never imported there)."""
    import sys
    ev = sys.modules.get("mt.engine.events")
    return ev.current() if ev else None


def _stop_process(proc, grace=2.0):
    """terminate, wait up to `grace` s, then kill. Returns 'exited' | 'terminated' | 'killed'."""
    if proc.poll() is not None:
        return "exited"
    try:
        proc.terminate()
    except OSError:
        pass
    try:
        proc.wait(timeout=grace)
        return "terminated"
    except subprocess.TimeoutExpired:
        pass
    try:
        proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    return "killed"


def _run_with_progress(cmd, logf, ctx, duration, base, span):
    """Run an ffmpeg command that has '-progress pipe:1'; progress lines become ctx.progress(base + span * t_out / duration).
    stdout is drained by a reader thread (no pipe deadlock), stderr goes to logf, cancel is polled every 0.1 s.
    Any exception (cancel, failing callback) stops ffmpeg first. Returns the exit code."""
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=logf,
                            text=True, encoding="utf-8", errors="replace")
    lines = queue.Queue()

    def _pump():
        try:
            for ln in proc.stdout:
                lines.put(ln)
        except (OSError, ValueError):
            pass
        lines.put(None)
    threading.Thread(target=_pump, daemon=True).start()
    t_out = fps = None
    try:
        while True:
            ctx.check_cancel()
            try:
                ln = lines.get(timeout=0.1)
            except queue.Empty:
                continue
            if ln is None:
                break
            key, _, val = ln.strip().partition("=")
            if key in ("out_time_us", "out_time_ms"):          # both are microseconds in practice
                try:
                    t_out = int(val) / 1e6
                except ValueError:                             # 'N/A' / malformed: keep the last good value
                    pass
            elif key == "fps":
                try:
                    fps = float(val)
                except ValueError:
                    pass
            elif key == "progress" and t_out is not None and duration and duration > 0:
                ctx.progress(base + span * max(0.0, t_out) / duration, t_out, fps)
        while True:
            try:
                return proc.wait(timeout=0.1)
            except subprocess.TimeoutExpired:
                ctx.check_cancel()
    except BaseException:
        _stop_process(proc)
        raise


def _run_capture_cancellable(cmd, ctx):
    """subprocess.run(capture_output=True) look-alike (.returncode, .stderr) that stops ffmpeg when the run is cancelled."""
    with tempfile.TemporaryFile() as ef:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=ef)
        try:
            while True:
                try:
                    rc = proc.wait(timeout=0.1)
                    break
                except subprocess.TimeoutExpired:
                    ctx.check_cancel()
        except BaseException:
            _stop_process(proc)
            raise
        ef.seek(0)
        return types.SimpleNamespace(returncode=rc, stderr=ef.read().decode("utf-8", "replace"))


def preflight_cfg(cfg, need_video=True):
    """Deep copy of cfg with every missing / unreadable asset dropped or replaced (one-line [!] message each)."""
    import copy
    _WARNED.clear()                                   # each render reports its own problems once
    cfg = copy.deepcopy(cfg)
    v = cfg.get("video")
    has_tl = isinstance(cfg.get("timeline"), dict)
    if need_video and not has_tl and (not v or not os.path.isfile(str(v))):
        raise ValueError(f"video file not found: {v}")
    if has_tl:                                       # P38: a clip whose source is gone is dropped, the rest still renders
        from mt import timeline as _TL
        try:
            _tl = _TL.normalise(cfg["timeline"])
        except _TL.TimelineError as e:
            raise ValueError(f"the timeline is not valid: {e}")
        kept = []
        for _t in _tl["tracks"]:
            _c = [c for c in _t["clips"] if os.path.isfile(str(c["src"]))]
            if len(_c) != len(_t["clips"]):
                _warn(f"timeline: {len(_t['clips']) - len(_c)} clip(s) on track '{_t['id']}' have a missing source - skipped")
            _t["clips"] = _c
            kept.append(_t)
        cfg["timeline"] = {"version": _tl["version"], "tracks": kept}
    cfg["layers"] = [L for L in cfg.get("layers", []) if _img_ok(L.get("path"), "template layer")]
    cfg["elements"] = [e for e in cfg.get("elements", []) if _img_ok(e.get("path"), "element")]
    cfg["video_layers"] = [x for x in cfg.get("video_layers", []) if _vid_ok(x.get("path"), "video layer")]
    for t in cfg.get("texts", []):
        t["font"] = _font_or_fallback(t.get("font"), "text")
    caps = []
    for c in cfg.get("captions", []):
        if not (c.get("srt") and os.path.isfile(str(c["srt"]))):
            _warn(f"SRT file '{Path(str(c.get('srt'))).name}' not found - those captions are skipped")
            continue
        c["font"] = _font_or_fallback(c.get("font"), "captions") if c.get("font") else default_font()
        caps.append(c)
    cfg["captions"] = caps
    bg = cfg.get("background") or {}
    if bg.get("type") in ("image", "video") and not os.path.isfile(str(bg.get("path"))):
        _warn(f"background {bg.get('type')} '{bg.get('path')}' not found - using a solid dark background")
        cfg["background"] = {"type": "color", "value": "#101820"}
    for c in cfg.get("cards", []) or []:
        if c.get("icon_path") and not _img_ok(c["icon_path"], "card icon"):
            c["icon"], c["icon_path"] = "none", ""
        if c.get("font") and not _font_ok(c["font"]):
            c["font"] = _font_or_fallback(c["font"], "card")
    if get_template(cfg)["id"] == 2:
        t2 = cfg.setdefault("t2", {})
        try:
            import numpy  # noqa: F401
        except ImportError:
            _warn("numpy is not installed - Template 2 uses a slower pure-Python audio waveform (optional: pip install numpy)")
        fonts = t2.get("fonts") or {}
        for role in list(fonts):
            if not _font_ok(fonts[role]):
                _warn(f"Template 2 font override '{Path(str(fonts[role])).name}' not found - put it in the fonts/ folder "
                      f"(using the automatic choice)")
                fonts.pop(role)
        cards = []
        for c in t2.get("cards", []) or []:
            if not _vid_ok(c.get("media"), "floating card media"):
                continue
            if c.get("icon_path") and not _img_ok(c["icon_path"], "card icon"):
                c["icon"], c["icon_path"] = "none", ""
            cards.append(c)
        t2["cards"] = cards
        for st in t2.get("about", []) or []:
            for r in st.get("rows", []) or []:
                if r.get("icon_path") and not _img_ok(r["icon_path"], "about icon"):
                    r["icon"], r["icon_path"] = "none", ""
    if get_template(cfg)["id"] == 3:                  # Template 3: font overrides that are not files -> one message, automatic choice
        fonts = (cfg.get("t3") or {}).get("fonts") or {}
        for role in list(fonts):
            if not _font_ok(fonts[role]):
                _warn(f"Template 3 font override '{Path(str(fonts[role])).name}' not found - put it in the fonts/ folder "
                      f"(using the automatic choice)")
                fonts.pop(role)
    return cfg


def _load_job(path):
    try:
        job = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        if not isinstance(job, dict):
            raise TypeError("the job file must hold one JSON object {...}")
        from mt.engine.schema import SCHEMA_VERSION, migrate     # lazy import: mt.engine imports mt.render
        job = migrate(job)      # versioned migrations (legacy template-id fix, ...) + schema_version stamp
        if job["schema_version"] > SCHEMA_VERSION:
            raise TypeError(f"the job file uses schema_version {job['schema_version']}, "
                            f"newer than this program supports ({SCHEMA_VERSION})")
        if job.get("template_id") == 5:                 # Template 4: no 'video' -> a clear message, no 'output' -> <video>_edited.mp4
            if not job.get("video"):
                raise KeyError("video")
            if not job.get("output"):
                job["output"] = str(Path(str(job["video"])).with_suffix("")) + "_edited.mp4"
        return job
    except FileNotFoundError:
        raise ValueError(f"job file not found: {path}")
    except ValueError as e:
        raise ValueError(f"job file '{Path(path).name}' is not valid JSON ({e})")


def _item_tracks(raw):
    """P42: an item's "keyframes" (a list of tracks or a {prop: track} object) as validated tracks, or None. A broken track is
    reported once and ignored, so one bad item cannot stop a render."""
    kf = (raw or {}).get("keyframes")
    if not kf:
        return None
    from mt.keyframes import KeyframeError, clean_tracks
    try:
        return clean_tracks(kf) or None
    except KeyframeError as e:
        _warn("keyframes ignored on one item: %s" % e)
        return None


def build_items(cfg, duration, edl=None):
    """P28B: the single entry where the EDL is applied to timing. With edl=None (no cfg["edl"], or edl.on false) this is exactly
    the old build_items. With an Edl from render_edl the items are built from a remapped copy of cfg (timed keys, caption cues)
    and the output duration is edl.out_duration, so every item is in OUTPUT time."""
    if edl is None:
        return _build_items(cfg, duration)
    cfg2, tmp = _edl_cfg(cfg, edl)
    try:
        return _build_items(cfg2, edl.out_duration)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _build_items(cfg, duration):
    W, H = cfg["canvas"]
    box = cfg["video_box"]
    items = []
    T = SPLIT_T
    splits = compute_splits(cfg, duration)
    lbox, rbox = split_boxes(cfg) if splits else (None, None)
    
    for L in cfg.get("layers", []):
        spr = load_image_sprite(L["path"], L.get("width"), W)
        cx, cy = resolve_pos(L["pos"], spr.width, spr.height, W, H)
        items.append(Item(spr, 0.0, duration + 1, cx, cy, L.get("anim", "none"), L.get("anim_dur", 0.6),
                          out=False, opacity=L.get("opacity", 100) / 100.0))

    for e in cfg.get("elements", []):
        if get_template(cfg)["id"] == 3:                  # T3: style "card" (default) sits inside the real frame
            from mt.templates.t3.layout import t3_element_items      # (lazy: render.py never imports templates at top level)
            t3_items = t3_element_items(cfg, e, duration)            # None for style "plain" -> old path below
            if t3_items is not None:
                items += t3_items
                continue
        spr = load_image_sprite(e["path"], None if rbox else e.get("width"), W)
        if rbox:
            r = min(rbox["w"] / spr.width, rbox["h"] / spr.height)
            spr = spr.resize((max(2, int(spr.width * r)), max(2, int(spr.height * r))), Image.LANCZOS)
            cx, cy = rbox["x"] + rbox["w"] / 2.0, rbox["y"] + rbox["h"] / 2.0
        else:
            cx, cy = resolve_pos(e["pos"], spr.width, spr.height, W, H)
        items.append(Item(spr, e["start"], min(e["end"], duration + 1), cx, cy,
                          e.get("anim", "fade"), e.get("anim_dur", 0.5), True,
                          e.get("opacity", 100) / 100.0, tracks=_item_tracks(e)))

    if get_template(cfg)["id"] == 3 and cfg.get("_t2_still") and cfg.get("video_layers"):      # T3 still: side video layers as first-frame cards
        from mt.templates.t3.layout import t3_side_video_items
        items += t3_side_video_items(cfg, duration)

    for t in cfg.get("texts", []):
        spr = make_text_sprite(t["text"], t["font"], t["size"], t["color"],
                               t.get("stroke_color"), t.get("stroke_w", 0), max_w=int(W * 0.92))
        cx, cy = resolve_pos(t["pos"], spr.width, spr.height, W, H)
        items.append(Item(spr, t["start"], min(t["end"], duration + 1), cx, cy,
                          t.get("anim", "fade"), t.get("anim_dur", 0.5), True, 1.0,
                          rtl=is_rtl_text(t["text"]), tracks=_item_tracks(t)))

    # template-specific items (HUD cards for Template 1 / Custom; Template 2 plugs in here)
    items += get_template(cfg)["build_items"](cfg, duration, splits, lbox, rbox)

    for c in caption_streams(cfg):
        cues = parse_srt(c["srt"])
        groups = stream_groups(cues, c)
        if c.get("t2_style") in ("box", "sub"):          # Template 2 caption style (Part 3A)
            items += t2_caption_items(cfg, c, groups, duration)
            continue
        if c.get("t3_style") in ("box", "sub") or c.get("t4_style") in ("pill", "glow", "twoline"):      # T3 / T4 captions come from their build_items hook
            continue
        if c.get("ref", "box") == "box":
            cx = box["x"] + box["w"] / 2.0
            cy = box["y"] + box["h"] * c.get("y_pct", 72) / 100.0
            max_w = int(box["w"] * 0.94)
        else:
            cx = W / 2.0
            cy = H * c.get("y_pct", 73) / 100.0
            max_w = int(W * 0.84)
        for s, e, toks in groups:
            if s >= duration:
                continue
            ccx, ccy, cmw = cx, cy, max_w
            if lbox and c.get("ref", "box") == "box" and split_at(splits, (s + e) / 2.0):
                ccx = lbox["x"] + lbox["w"] / 2.0
                ccy = lbox["y"] + lbox["h"] * c.get("y_pct", 72) / 100.0
                cmw = int(lbox["w"] * 0.94)
            spr = make_rich_sprite([list(t) for t in toks], c["font"], c["size"], c["color"],
                                   c.get("hl_color"), c.get("stroke_color"), c.get("stroke_w", 0),
                                   max_w=cmw, shadow=c.get("shadow", False))
            items.append(Item(spr, s, e, ccx, ccy, c.get("anim", "fade"), c.get("anim_dur", 0.2),
                              out=False, rtl=is_rtl_text(" ".join(t[0] for t in toks))))
    return items


# ---- P38: multi-clip timeline ------------------------------------------------------------------------------------
_VIDSTAB = []


def vidstab_available():
    """P41: does this ffmpeg build carry both vidstab filters? Cached; a missing filter disables stabilisation with a message
    instead of failing a render."""
    if _VIDSTAB:
        return _VIDSTAB[0]
    ok = False
    try:
        r = subprocess.run([FFMPEG, "-hide_banner", "-filters"], stdin=subprocess.DEVNULL,
                           capture_output=True, text=True)
        listing = (r.stdout or "") if r.returncode == 0 else ""
        # the listing has one filter per line (" ... vidstabdetect V->V ..."); "-h filter=X" is useless here because ffmpeg
        # prints "Unknown filter 'X'" to stdout and still exits 0.
        names = {line.split()[1] for line in listing.splitlines() if len(line.split()) > 2 and "->" in line}
        ok = {"vidstabdetect", "vidstabtransform"} <= names
    except Exception:
        ok = False
    _VIDSTAB.append(ok)
    return ok


def prepare_stabilisation(cfg, tmpdir):
    """P41: vidstab is a TWO-PASS filter, so every clip that asks for it gets its detection pass run now and the transform file
    handed to the graph (cfg["timeline"] clips get a "_stab" path). Returns the number of clips stabilised. When the build has no
    vidstab the clips are left alone and one message says so."""
    from mt.timeline import normalise
    raw = cfg.get("timeline")
    if not isinstance(raw, dict):
        return 0
    tl = normalise(raw)
    wanted = [c for t in tl["tracks"] for c in t["clips"] if c.get("stabilise")]
    if not wanted:
        return 0
    if not vidstab_available():
        _warn("stabilisation was requested but this ffmpeg has no vidstab filters - those clips render unstabilised")
        return 0
    done = 0
    for i, clip in enumerate(wanted):
        trf = os.path.join(tmpdir, "stab%d.trf" % i)
        r = subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", str(clip["src"]),
                            "-vf", "vidstabdetect=shakiness=5:accuracy=9:result=" + _stab_escape(trf),
                            "-f", "null", "-"], stdin=subprocess.DEVNULL, capture_output=True)
        if r.returncode != 0 or not os.path.isfile(trf):
            _warn("stabilisation of '%s' failed - that clip renders unstabilised" % Path(str(clip["src"])).name)
            continue
        clip["_stab"] = trf
        done += 1
    if done:
        cfg["timeline"] = {"version": tl["version"], "tracks": tl["tracks"]}
    return done


def _stab_escape(path):
    """The transforms file path for a vidstab filter argument (same escaping rules as a LUT path)."""
    from mt.colour import escape_path
    return escape_path(path)


def render_timeline(cfg, duration=None):
    """The timeline the render composes, or None. None means: no cfg["timeline"] (the legacy single video), an empty one, or
    one that is exactly the legacy single clip, so a job that was merely upgraded still renders the identical command."""
    raw = (cfg or {}).get("timeline")
    if not isinstance(raw, dict):
        return None
    from mt.timeline import normalise
    tl = normalise(raw)                     # TimelineError on a broken timeline: the caller reports it
    if not tl["tracks"]:
        return None
    if _is_legacy_timeline(tl, cfg, duration):
        return None
    return tl


def _is_legacy_timeline(tl, cfg, duration=None):
    """One video track, one clip, at 0 from source 0 at speed 1, on cfg["video"], covering the whole source, with no ramp,
    freeze, reverse or transition: the legacy path already renders exactly that, so the timeline is not used. The source length
    has to be known for this (a clip that stops early is NOT the legacy job), so without it the timeline is used."""
    if duration is None:
        return False
    if len(tl["tracks"]) != 1 or tl["tracks"][0]["kind"] != "video" or len(tl["tracks"][0]["clips"]) != 1:
        return False
    c = tl["tracks"][0]["clips"][0]
    if (abs(float(c["start"])) > 1e-9 or abs(float(c["in"])) > 1e-9 or abs(float(c.get("speed", 1.0)) - 1.0) > 1e-9
            or c.get("ramp") or c.get("freeze") or c.get("reverse") or c.get("transitions")
            or c.get("colour") or c.get("stabilise")):
        return False
    if not cfg.get("video"):
        return False
    if os.path.normcase(os.path.abspath(str(c["src"]))) != os.path.normcase(os.path.abspath(str(cfg["video"]))):
        return False
    return float(c["out"]) >= float(duration) - 1e-3


def _timeline_probe_src(tl, cfg=None):
    """The file to probe for fps/audio of a timeline job: cfg["video"] when it exists, else the first video-track clip."""
    v = (cfg or {}).get("video")
    if v and os.path.isfile(str(v)):
        return v
    for track in (tl or {}).get("tracks", []):
        if track["kind"] == "video":
            for clip in track["clips"]:
                if os.path.isfile(str(clip["src"])):
                    return clip["src"]
    return None


def _timeline_default_info(cfg, tl):
    """info for a timeline that has no video source at all (images only): 30 fps, the timeline's own length."""
    from fractions import Fraction
    from mt.timeline import duration as _tl_duration
    box = cfg["video_box"]
    return {"w": box["w"], "h": box["h"], "fps": Fraction(30), "duration": _tl_duration(tl) or 0.0, "audio": False}


def _src_has_audio(path):
    """True when the file has an audio stream (ffprobe, tolerant: an unreadable file counts as no audio)."""
    from mt.common import FFPROBE
    try:
        r = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                            "-of", "csv=p=0", str(path)], stdin=subprocess.DEVNULL, capture_output=True, text=True)
        return r.returncode == 0 and bool(r.stdout.strip())
    except Exception:
        return False


def timeline_sources(tl, fps_s):
    """([(src, extra_input_args)] in first-use order, {srcs with audio}) for a timeline. An image track's source is looped for
    the length of its clip; every other source is a plain input."""
    srcs, audio = [], set()
    for track in tl["tracks"]:
        for clip in track["clips"]:
            src = clip["src"]
            if any(src == s for s, _ in srcs):
                continue
            extra = []
            if track["kind"] == "image":
                extra = ["-loop", "1", "-framerate", fps_s, "-t", f"{_clip_len(clip):.3f}"]
            srcs.append((src, extra))
            if track["kind"] != "image" and _src_has_audio(src):
                audio.add(src)
    return srcs, audio


def _clip_len(clip):
    return (float(clip["out"]) - float(clip["in"])) / float(clip.get("speed", 1.0) or 1.0)


def timeline_filter(tl, idx, fps_s, box, audio_srcs, duration):
    """The filter graph of a timeline: (fragment, video_label, audio_label or None).
    Every track is built as ONE chain of segments - a black/silent gap where the timeline has no clip, a clip where it has one -
    joined with concat, or with xfade (video) / acrossfade (audio) where a transition joins two touching clips (P39). A chain is
    padded with black/silence to the full duration, so a gap is black and silent by construction and every track stays aligned.
    The video chains are overlaid in list order (later track on top; a higher track is transparent outside its clips), the audio
    chains are mixed with amix (normalize=0, so one clip keeps its level). Clips are scaled into the video box per its mode."""
    from mt.timeline import composed_layout
    bw, bh = box["w"], box["h"]
    mode = box.get("mode", "fit")
    scale = (f"scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh}" if mode == "fill"
             else f"scale={bw}:{bh}:force_original_aspect_ratio=decrease,"
                  f"pad={bw}:{bh}:(ow-iw)/2:(oh-ih)/2:color=black")
    D = float(duration)
    frag, vs, auds = [], [], []
    for ti, track in enumerate(tl["tracks"]):
        lay = composed_layout(track)
        if track["kind"] in ("video", "image"):
            opaque = not vs                    # the first video track is the base: its gaps are black, the rest are transparent
            frag.append(_chain_video(ti, track, lay, idx, fps_s, scale, opaque, D, bw, bh))
            vs.append(f"tlc{ti}")
        if any(c["clip"]["src"] in audio_srcs for c in lay["clips"]):
            frag.append(_chain_audio(ti, track, lay, idx, audio_srcs, D))
            auds.append(f"tla{ti}")
    if not vs:
        frag.append(f"color=c=black:s={bw}x{bh}:r={fps_s}:d={D:.3f},format=yuv420p[tlv]")
        vlab = "tlv"
    else:
        cur = vs[0]
        for k, other in enumerate(vs[1:], 1):
            frag.append(f"[{cur}][{other}]overlay=0:0:eof_action=pass:format=auto[tlv{k}]")
            cur = f"tlv{k}"
        frag.append(f"[{cur}]null[tlv]")
        vlab = "tlv"
    if not auds:
        return ";".join(frag), vlab, None
    if len(auds) == 1:
        frag.append(f"[{auds[0]}]apad=whole_dur={D:.3f},atrim=0:{D:.3f}[tla]")
    else:
        frag.append("".join(f"[{a}]" for a in auds)
                    + f"amix=inputs={len(auds)}:duration=longest:dropout_transition=0:normalize=0,"
                      f"apad=whole_dur={D:.3f},atrim=0:{D:.3f}[tla]")
    return ";".join(frag), vlab, "tla"


def atempo_chain(speed):
    """P40: the atempo factors that realise one clip speed. atempo itself is only reliable in 0.5..2.0, so a speed outside
    that range is split into a product of factors inside it (0.25x -> 0.5, 0.5; 4x -> 2, 2; 1.5x -> 1.5)."""
    s = float(speed)
    out = []
    while s > 2.0 + 1e-9:
        out.append(2.0)
        s /= 2.0
    while s < 0.5 - 1e-9:
        out.append(0.5)
        s /= 0.5
    out.append(round(s, 9))
    return out


def _clip_video(tag, clip, track, idx, fps_s, scale, fmt):
    """P40: one clip as a chain of its pieces (ramp keyframes, a freeze, or the plain range), with speed and reverse applied.
    Returns (fragment, label)."""
    from mt.timeline import clip_pieces
    parts, labels = [], []
    for j, p in enumerate(clip_pieces(clip)):
        lab = f"{tag}p{j}"
        if p.get("freeze"):
            parts.append(f"[{idx[clip['src']]}:v]trim=start={p['in']:.6f}:end={p['in'] + 0.04:.6f},setpts=PTS-STARTPTS,"
                         f"tpad=stop_mode=clone:stop_duration={p['length'] + 0.5:.6f},trim=duration={p['length']:.6f},"
                         f"setpts=PTS-STARTPTS,fps={fps_s},{scale},setsar=1,format={fmt}[{lab}]")
        else:
            chain = (f"trim=start={p['in']:.6f}:end={p['out']:.6f},setpts=PTS-STARTPTS"
                     + (",reverse" if p.get("reverse") else "")
                     + (f",setpts=(PTS-STARTPTS)/{p['speed']:.9f}" if abs(p["speed"] - 1.0) > 1e-9 else "")
                     + f",fps={fps_s}")
            if clip.get("_stab"):                        # P41: the two-pass stabilisation prepared before the render
                chain += ",vidstabtransform=input=%s:smoothing=10:zoom=3" % _stab_escape(clip["_stab"])
            chain += f",{scale},setsar=1"
            if clip.get("colour"):                       # P41: the clip's grade, before the pixel format is finalised
                from mt.colour import colour_filter
                _cf = colour_filter(clip["colour"], allow_missing_lut=True)
                if _cf:
                    chain += "," + _cf
            chain += f",format={fmt}"
            parts.append(f"[{idx[clip['src']]}:v]{chain}[{lab}]")
        labels.append(lab)
    if len(labels) == 1:
        return ";".join(parts), labels[0]
    cur = labels[0]
    for k, other in enumerate(labels[1:], 1):
        out = f"{tag}c{k}"
        parts.append(f"[{cur}][{other}]concat=n=2:v=1:a=0[{out}]")
        cur = out
    return ";".join(parts), cur


def _clip_audio(tag, clip, idx, has_audio):
    """P40: one clip's audio as a chain of its pieces, with the atempo chain (pitch kept) or asetrate (pitch follows the
    speed), reverse, and silence for a freeze. Returns (fragment, label) or (None, None) when nothing is audible."""
    from mt.timeline import clip_pieces
    parts, labels = [], []
    for j, p in enumerate(clip_pieces(clip)):
        lab = f"{tag}p{j}"
        if p.get("freeze") or not has_audio:
            parts.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{p['length']:.6f}[{lab}]")
        else:
            chain = (f"atrim=start={p['in']:.6f}:end={p['out']:.6f},asetpts=PTS-STARTPTS"
                     + (",areverse" if p.get("reverse") else ""))
            if abs(p["speed"] - 1.0) > 1e-9:
                if clip.get("pitch") == "shift":
                    chain += f",asetrate={int(round(48000 * p['speed']))},aresample=48000"
                else:
                    chain += "".join(f",atempo={f:.6f}" for f in atempo_chain(p["speed"]))
            parts.append(f"[{idx[clip['src']]}:a]{chain},aformat=sample_rates=48000:channel_layouts=stereo[{lab}]")
        labels.append(lab)
    if len(labels) == 1:
        return ";".join(parts), labels[0]
    cur = labels[0]
    for k, other in enumerate(labels[1:], 1):
        out = f"{tag}c{k}"
        parts.append(f"[{cur}][{other}]concat=n=2:v=0:a=1[{out}]")
        cur = out
    return ";".join(parts), cur


def _chain_video(ti, track, lay, idx, fps_s, scale, opaque, duration, bw, bh):
    """One video/image track as a single chain (P39). Returns the filter fragment; its output label is "tlc<ti>"."""
    fmt = "yuv420p" if opaque else "yuva420p"
    fill = "black" if opaque else "black@0.0"
    parts, cur, pos, n = [], None, 0.0, 0

    def gap(length):
        nonlocal cur, n
        if length <= 1e-6:
            return
        lab = f"g{ti}_{n}"
        parts.append(f"color=c={fill}:s={bw}x{bh}:r={fps_s}:d={length:.6f},format={fmt}[{lab}]")
        n += 1
        if cur is None:
            cur = lab
        else:
            out = f"gc{ti}_{n}"
            parts.append(f"[{cur}][{lab}]concat=n=2:v=1:a=0[{out}]")
            cur = out

    for i, item in enumerate(lay["clips"]):
        clip, start, length, tr = item["clip"], float(item["start"]), float(item["length"]), item["transition"]
        gap(max(0.0, start - pos))
        pos = max(pos, start)
        seg = f"s{ti}_{i}"
        if track["kind"] == "image":                 # an image has no time of its own: it is looped by its input
            chain = f"fps={fps_s},{scale},setsar=1,format={fmt}"
            parts.append(f"[{idx[clip['src']]}:v]{chain}[{seg}]")
        else:
            frag_c, seg = _clip_video(f"k{ti}_{i}", clip, track, idx, fps_s, scale, fmt)
            parts.append(frag_c)
        if cur is None:
            cur = seg
        elif tr is not None:
            out = f"x{ti}_{i}"
            parts.append(f"[{cur}][{seg}]xfade=transition={tr['type']}:duration={tr['duration']:.6f}:"
                         f"offset={max(0.0, pos - tr['duration']):.6f}[{out}]")
            cur = out
        else:
            out = f"c{ti}_{i}"
            parts.append(f"[{cur}][{seg}]concat=n=2:v=1:a=0[{out}]")
            cur = out
        pos += length - (tr["duration"] if tr is not None else 0.0)
    gap(max(0.0, duration - pos))
    parts.append(f"[{cur}]null[tlc{ti}]")
    return ";".join(parts)


def _chain_audio(ti, track, lay, idx, audio_srcs, duration):
    """One track's audio as a single chain (P39): clips trimmed to [in, out), gaps and silent clips as anullsrc, joined with
    concat or acrossfade. Returns the fragment; its output label is "tla<ti>"."""
    parts, cur, pos, n = [], None, 0.0, 0

    def silence(length):
        nonlocal cur, n
        if length <= 1e-6:
            return
        lab = f"ag{ti}_{n}"
        parts.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{length:.6f}[{lab}]")
        n += 1
        if cur is None:
            cur = lab
        else:
            out = f"agc{ti}_{n}"
            parts.append(f"[{cur}][{lab}]concat=n=2:v=0:a=1[{out}]")
            cur = out

    for i, item in enumerate(lay["clips"]):
        clip, start, length, tr = item["clip"], float(item["start"]), float(item["length"]), item["transition"]
        silence(max(0.0, start - pos))
        pos = max(pos, start)
        frag_c, seg = _clip_audio(f"ka{ti}_{i}", clip, idx, clip["src"] in audio_srcs)
        parts.append(frag_c)
        if cur is None:
            cur = seg
        elif tr is not None:
            out = f"ax{ti}_{i}"
            parts.append(f"[{cur}][{seg}]acrossfade=d={tr['duration']:.6f}:c1=tri:c2=tri[{out}]")
            cur = out
        else:
            out = f"ac{ti}_{i}"
            parts.append(f"[{cur}][{seg}]concat=n=2:v=0:a=1[{out}]")
            cur = out
        pos += length - (tr["duration"] if tr is not None else 0.0)
    silence(max(0.0, duration - pos))
    parts.append(f"[{cur}]anull[tla{ti}]")
    return ";".join(parts)


def _composed_to_src(clip, offset):
    """P40: the SOURCE second a clip shows `offset` seconds into its composed length, honouring ramp pieces, speed and a
    freeze (which always shows its own frame)."""
    from mt.timeline import clip_pieces
    pos = 0.0
    for p in clip_pieces(clip):
        if p.get("freeze"):
            return float(p["in"])
        if offset < pos + p["length"] - 1e-9:
            d = offset - pos
            return (float(p["out"]) - d * p["speed"]) if p.get("reverse") else (float(p["in"]) + d * p["speed"])
        pos += p["length"]
    last = clip_pieces(clip)[-1]
    return float(last["in"] if last.get("reverse") else last["out"])


def timeline_frame(tl, t, size=None):
    """The RGB frame a timeline shows at composed second t: the topmost video/image clip playing then, or black (a gap).
    Used by render_still so a still matches what the render draws at that instant (P39: composed positions, so a transition
    shows the incoming clip)."""
    from mt.timeline import composed_layout
    for track in reversed(tl["tracks"]):
        if track["kind"] not in ("video", "image"):
            continue
        clip, src_t = None, None
        for item in composed_layout(track)["clips"]:
            if item["start"] - 1e-9 <= t < item["start"] + item["length"] - 1e-9:
                clip = item["clip"]
                src_t = _composed_to_src(clip, float(t) - item["start"])   # P40: speed, ramp pieces and freeze
        if clip is None:
            continue
        if track["kind"] == "image":
            try:
                return Image.open(clip["src"]).convert("RGB")
            except Exception:
                return None
        return _frame_at(clip["src"], src_t)
    return None


def build_ffmpeg_cmd(cfg, info, duration, out_path, preview, overlay_path):
    W, H = cfg["canvas"]
    box = cfg["video_box"]
    fps = info["fps"]
    fps_s = f"{fps.numerator}/{fps.denominator}" if fps.denominator != 1 else str(fps.numerator)
    bg = cfg["background"]
    T = SPLIT_T
    splits = compute_splits(cfg, duration)
    lbox, rbox = split_boxes(cfg) if splits else (None, None)

    lay3 = cfg.get("_t3_lay")            # Template 3 adaptive layout: animated frame (see mt/templates/t3/layout.py)
    lay3 = lay3 if lay3 and not lay3.get("still") else None
    cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error"]
    # input 0: background
    if bg["type"] == "color":
        cmd += ["-f", "lavfi", "-t", f"{duration:.3f}", "-i", f"color=c={_hex0x(bg['value'])}:s={W}x{H}:r={fps_s}"]
        bg_f = "[0:v]setsar=1,format=yuv420p[bg]"
    elif bg["type"] == "image":
        cmd += ["-loop", "1", "-framerate", fps_s, "-t", f"{duration:.3f}", "-i", bg["path"]]
        bg_f = (f"[0:v]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
                f"setsar=1,fps={fps_s},format=yuv420p[bg]")
    else:
        cmd += ["-stream_loop", "-1", "-t", f"{duration:.3f}", "-i", bg["path"]]
        bg_f = (f"[0:v]fps={fps_s},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
                f"setsar=1,format=yuv420p[bg]")
    blur4 = cfg.get("_t4_blur") if cfg.get("template_id") == 5 else None      # Template 4 blur backdrop (see mt/templates/t4/base.py)
    if blur4:
        from mt.templates.t4.base import t4_blur_filter
        bg_f = f"[rb]{t4_blur_filter(blur4)}[bg]"                              # input 0 stays an unused solid colour (keeps input numbering)
    # input 1: source video (a timeline job without cfg["video"] uses its first video clip here; the timeline's own inputs follow)
    cmd += ["-i", cfg.get("video") or _timeline_probe_src(render_timeline(cfg) if isinstance(cfg.get("timeline"), dict) else None, cfg)]
    # input 2: overlay frames (texts/captions/cards) pre-rendered by Python into a lossless alpha file
    cmd += ["-i", overlay_path]
    # inputs 3..: timed video layers (screen recordings, b-roll...)
    vl = [L for L in (cfg.get("video_layers") or [])
          if float(L["end"]) > float(L["start"]) and float(L["start"]) < duration]
    for L in vl:
        # -itsoffset delivers the frames at their real time (no early buffering);
        # L["path"] is already a small pre-scaled proxy (see prepare_video_layers)
        cmd += ["-thread_queue_size", "32", "-itsoffset", f"{float(L['start']):.3f}",
                "-t", f"{float(L['end']) - float(L['start']):.3f}", "-i", L["path"]]
    
    sb_idx = 3 + len(vl)
    if splits:
        cmd += ["-loop", "1", "-framerate", fps_s, "-t", f"{duration:.3f}", "-i", cfg["_split_bg"]]
    rg_idx = None   # Template 2 split: lime rounded borders + corner masks (fade/enable like the split background)
    if splits and cfg.get("_t2_split_ring"):
        rg_idx = sb_idx + 1
        cmd += ["-loop", "1", "-framerate", fps_s, "-t", f"{duration:.3f}", "-i", cfg["_t2_split_ring"]]
    fg_idx = None   # Template 2: foreground plate (design + rounded transparent video window)
    if cfg.get("_t2_fg"):
        fg_idx = sb_idx + (1 if splits else 0) + (1 if rg_idx is not None else 0)
        cmd += ["-loop", "1", "-framerate", fps_s, "-t", f"{duration:.3f}", "-i", cfg["_t2_fg"]]
    ph_idx, ph = None, cfg.get("_t2_playhead")     # Template 2 panel playhead: one tiny looped png moved by an x-expression
    if fg_idx is not None and ph:
        ph_idx = fg_idx + 1
        cmd += ["-loop", "1", "-framerate", fps_s, "-t", f"{duration:.3f}", "-i", ph["path"]]

    lay_idx = 3 + len(vl) + (1 if splits else 0) + (1 if rg_idx is not None else 0) + (1 if fg_idx is not None else 0) \
        + (1 if ph_idx is not None else 0)
    if lay3:
        from mt.templates.t3.layout import t3_layout_inputs
        cmd += t3_layout_inputs(cfg, fps_s, duration)
    bw, bh = box["w"], box["h"]
    vw, vh = info["w"], info["h"]
    ns = 1 + len(splits)
    # P38: cfg["timeline"] -> the base video is the composed timeline instead of input 1. Its inputs are appended after every
    # other input, so with no timeline the command below is byte-identical to before.
    tl = render_timeline(cfg, info.get("duration"))
    tl_f, tl_audio = None, False
    if tl is not None:
        _tl_idx = sum(1 for _x in cmd if _x == "-i")
        _tl_srcs, _tl_audio = timeline_sources(tl, fps_s)
        _idx = {}
        for _src, _extra in _tl_srcs:
            _idx[_src] = sum(1 for _x in cmd if _x == "-i")
            cmd += _extra + ["-i", _src]
        tl_f, tl_v, tl_a = timeline_filter(tl, _idx, fps_s, box, _tl_audio, duration)
    edl = None if tl is not None else render_edl(cfg, info)   # the timeline and the EDL are not mixed: timeline wins
    vin, ed_f, ea = ("[" + tl_v + "]" if tl is not None else "[1:v]"), "", None
    if tl is not None and tl_a:
        ea = tl_a
    if edl is not None:
        ed_f, ea = edl_filter(edl, fps, fps_s, info["audio"], info.get("duration"))
        vin = "[edv]"
    if tl is not None:                       # the timeline already delivers box-sized, fps-normalised frames
        src = (f"{vin}split={ns + (1 if blur4 else 0)}" + "".join(f"[r{i}]" for i in range(ns))
               + ("[rb]" if blur4 else "")) if (ns > 1 or blur4) else f"{vin}null[r0]"
        v_f = "[r0]setsar=1,format=yuv420p[v]"
        ox, oy = box["x"], box["y"]
        if tl_f:
            pass
    elif ns > 1 or blur4:
        src = (f"{vin}fps={fps_s},setpts=PTS-STARTPTS,split={ns + (1 if blur4 else 0)}"
               + "".join(f"[r{i}]" for i in range(ns)) + ("[rb]" if blur4 else ""))
    else:
        src = f"{vin}fps={fps_s},setpts=PTS-STARTPTS[r0]"
    if ed_f:
        src = f"{ed_f};{src}"
    if tl is not None:
        pass
    elif box.get("mode", "fit") == "fill":
        v_f = (f"[r0]scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh},"
               f"setsar=1[v]")
        ox, oy = box["x"], box["y"]
    else:
        sc = min(bw / vw, bh / vh)
        sw, sh = max(2, int(vw * sc) // 2 * 2), max(2, int(vh * sc) // 2 * 2)
        v_f = f"[r0]scale={sw}:{sh}:flags=lanczos,setsar=1[v]"
        ox, oy = box["x"] + (bw - sw) // 2, box["y"] + (bh - sh) // 2

    if lay3:
        from mt.templates.t3.layout import t3_layout_video
        _vf, ox, oy = t3_layout_video(cfg)
    if cfg.get("template_id") == 5:             # T4 reframe (mt/templates/t4/reframe.py): zoom + shift the speaker while the split is shown
        from mt.templates.t4.reframe import t4_reframe_vf
        _rf = t4_reframe_vf(cfg, info, box)
        if _rf:
            _vf, ox, oy = _rf
            v_f = f"[r0]{_vf}[v]"
    fc = (f"{tl_f};" if tl_f else "") + f"{bg_f};{src};{v_f};[bg][v]overlay={ox}:{oy}[base0]"
    cur = "base0"
    if splits:
        n = len(splits)
        if n > 1:
            fc += f";[{sb_idx}:v]split={n}" + "".join(f"[sbr{i}]" for i in range(n))
            srcs = [f"sbr{i}" for i in range(n)]
        else:
            srcs = [f"{sb_idx}:v"]
        for i, (a, b) in enumerate(splits):
            s0, e1 = max(0.0, a - T), b + T
            fd = (f"fade=t=in:st={s0:.3f}:d={max(0.05, a - s0):.3f}:alpha=1,"
                  f"fade=t=out:st={b:.3f}:d={T}:alpha=1")
            en = f"enable='between(t,{s0:.3f},{e1:.3f})'"
            fc += (f";[{srcs[i]}]format=yuva420p,{fd}[sbf{i}]"
                   f";[{cur}][sbf{i}]overlay=0:0:eof_action=pass:{en}[sbo{i}]"
                   f";[r{i + 1}]scale={lbox['w']}:{lbox['h']}:force_original_aspect_ratio=increase,"
                   f"crop={lbox['w']}:{lbox['h']},setsar=1,format=yuva420p,{fd}[lv{i}]"
                   f";[sbo{i}][lv{i}]overlay={lbox['x']}:{lbox['y']}:eof_action=pass:{en}[sp{i}]")
            cur = f"sp{i}"    
    seq = list(enumerate(vl))
    if fg_idx is not None or lay3:
        # layers over the video box go UNDER the rounded frame (clipped by it), full-canvas layers above it
        seq = ([x for x in seq if x[1].get("area", "box") != "canvas"] + [(None, None)]
               + [x for x in seq if x[1].get("area", "box") == "canvas"])
    for i, L in seq:
        if i is None and lay3:
            from mt.templates.t3.layout import t3_layout_graph
            _frag, cur = t3_layout_graph(cfg, cur, lay_idx)
            fc += _frag
            continue
        if i is None:
            if rg_idx is not None:
                n = len(splits)
                if n > 1:
                    fc += f";[{rg_idx}:v]split={n}" + "".join(f"[rgs{j}]" for j in range(n))
                for j, (a, b) in enumerate(splits):
                    s0, e1 = max(0.0, a - T), b + T
                    fd = (f"fade=t=in:st={s0:.3f}:d={max(0.05, a - s0):.3f}:alpha=1,"
                          f"fade=t=out:st={b:.3f}:d={T}:alpha=1")
                    rsrc = f"rgs{j}" if n > 1 else f"{rg_idx}:v"
                    fc += (f";[{rsrc}]format=yuva420p,{fd}[rgf{j}]"
                           f";[{cur}][rgf{j}]overlay=0:0:eof_action=pass:enable='between(t,{s0:.3f},{e1:.3f})'[rgo{j}]")
                    cur = f"rgo{j}"
            fc += f";[{cur}][{fg_idx}:v]overlay=0:0:eof_action=repeat:format=auto[tfg]"
            cur = "tfg"
            continue
        s, e = float(L["start"]), float(L["end"])
        if L.get("area", "box") == "canvas":
            ax, ay, aw, ah = 0, 0, W, H
        elif rbox:
            ax, ay, aw, ah = rbox["x"], rbox["y"], rbox["w"], rbox["h"]
        else:
            ax, ay, aw, ah = box["x"], box["y"], bw, bh
        pos = f"{ax}:{ay}"
        if L.get("mode", "fill") != "fill":
            pos = f"{ax}+({aw}-overlay_w)/2:{ay}+({ah}-overlay_h)/2"
        if L.get("_xy"):                     # Template 2 floating card: fixed canvas position
            pos = f"{int(L['_xy'][0])}:{int(L['_xy'][1])}"
        fd = float(L.get("fade", 0.3))
        fades = ""
        if fd > 0:
            fades = (f",fade=t=in:st={s:.3f}:d={fd}:alpha=1"
                     f",fade=t=out:st={max(s, e - fd):.3f}:d={fd}:alpha=1")
        fc += (f";[{3 + i}:v]format=yuva420p{fades}[vl{i}]"
               f";[{cur}][vl{i}]overlay={pos}:eof_action=pass:"
               f"enable='between(t,{s:.3f},{e:.3f})'[base{i + 1}]")
        cur = f"base{i + 1}"
    if ph_idx is not None:
        fc += (f";[{cur}][{ph_idx}:v]overlay=x='{ph['cx0']:.3f}+({ph['cx1']:.3f}-{ph['cx0']:.3f})"
               f"*min(max(t/{float(info['duration']):.4f},0),1)-{ph['w'] / 2.0:.2f}':y={ph['y']}:"
               f"eof_action=repeat:format=auto[tph]")
        cur = "tph"
    fc += f";[{cur}][2:v]overlay=0:0:format=auto,format=yuv420p[out]"
    _outl = "out"
    if cfg.get("colour"):                     # P41: the GLOBAL grade, on the finished frame
        from mt.colour import colour_filter
        _gc = colour_filter(cfg["colour"], allow_missing_lut=True)
        if _gc:
            fc += f";[out]{_gc},format=yuv420p[outc]"
            _outl = "outc"
    _ex = cfg.get("_export")                  # P21: resolved export settings; absent = the legacy command, byte-identical
    _lab = f"[{_outl}]"
    if _ex:
        from mt.engine.export import post_filter
        _pf = post_filter(_ex, (W, H), fps)
        if _pf:
            fc += f";[{_outl}]{_pf},format=yuv420p[outx]"
            _lab = "[outx]"
    _ag = None                                  # P33: cfg["audio"] chain; None (the default) = the command below is unchanged
    if isinstance(cfg.get("audio"), dict) and cfg["audio"].get("on"):
        try:
            from mt.audio_graph import build_audio_graph
            _ag = build_audio_graph(cfg, info, voice=(f"[{ea}]" if ea else ("1:a:0" if info["audio"] else None)),
                                    first_index=sum(1 for _x in cmd if _x == "-i"), duration=float(duration))
        except Exception:
            _ag = None
    if _ag is not None:
        for _p in _ag["inputs"]:
            cmd += ["-i", _p]
        if _ag["filter"]:
            fc = fc + ";" + _ag["filter"]
    cmd += ["-filter_complex", fc, "-map", _lab]
    if _ag is not None:
        cmd += ["-map", _ag["label"]]
        if _ex:
            from mt.engine.export import audio_args
            cmd += audio_args(_ex)
        else:
            cmd += _ag["post"]
    elif info["audio"] or tl_audio:
        amap = f"[{ea}]" if ea else "1:a:0"
        if _ex:
            from mt.engine.export import audio_args
            cmd += ["-map", amap] + audio_args(_ex)
        else:
            cmd += ["-map", amap, "-c:a", "aac", "-b:a", "192k"]
    if _ex:
        from mt.engine.export import video_args
        cmd += ["-t", f"{duration:.3f}"] + video_args(_ex, preview) + ["-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path]
        return cmd
    from mt.h264 import h264_cpu_args
    cmd += ["-t", f"{duration:.3f}", *h264_cpu_args("ultrafast" if preview else "veryfast", crf=23 if preview else 18),
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path]
    return cmd


EDL_XFADE = 0.02          # P28A: audio crossfade at every cut, output seconds, centred on the cut (each side gives half)


def render_edl(cfg, info):
    """P28A: the EDL the render applies, or None (no cfg['edl'] / edl.on False = feature off). Edges are snapped to the source
    frame grid (mt.edl.snap_to_frames) so video frames and audio are cut at the same instants; its out_duration is the output
    duration. Overlay / caption remapping (P28B) must use THIS Edl, not the raw one. Invalid edl -> mt.edl.EdlError."""
    from mt.edl import edl_from_cfg, snap_to_frames      # lazy, like the template imports in this module
    edl = edl_from_cfg(cfg)
    return None if edl is None else snap_to_frames(edl, info["fps"], info.get("duration"))


def _srt_ts(t):
    """P28B: seconds -> SRT timestamp (hh:mm:ss,mmm)."""
    ms = int(round(max(0.0, float(t)) * 1000.0))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def _srt_write(cues, path):
    """P28B: write [(start, end, text)] as an SRT file (the shape mt.captions.parse_srt reads back)."""
    lines = []
    for i, c in enumerate(cues, 1):
        lines += [str(i), "%s --> %s" % (_srt_ts(c[0]), _srt_ts(c[1])), str(c[2]), ""]
    Path(path).write_text("\n".join(lines), encoding="utf-8")


def _edl_cfg(cfg, edl):
    """P28B: (a deep copy of cfg with the P27 remap applied, a temp folder to delete afterwards). The copy carries the timed keys
    of its template remapped (mt.edl.remap_cfg_timing); every caption stream's cues are remapped and written to a temp SRT the
    copy points at, so every reader of cfg["captions"] (build_items, the template caption hooks, the timeline export) sees
    output times. The user's own SRT files are never touched. cfg["video_layers"] is left alone when render() already remapped
    it (cfg["_edl_vl"]), so a layer window is never mapped twice."""
    from mt.edl import remap_cfg_timing, remap_cues          # lazy, like the other mt.edl uses in this module
    src = cfg
    if cfg.get("_edl_vl"):
        src = dict(cfg)
        src["video_layers"] = []                             # already output times: keep it out of the second pass
    out = remap_cfg_timing(edl, src)
    if cfg.get("_edl_vl"):
        out["video_layers"] = cfg.get("video_layers") or []
    tmp = tempfile.mkdtemp(prefix="montage_edl_")
    streams = out.get("captions")
    if isinstance(streams, list):
        for i, c in enumerate(streams):
            if not isinstance(c, dict) or not c.get("srt"):
                continue
            try:
                cues = parse_srt(c["srt"])
            except (OSError, ValueError):
                continue                                     # unreadable SRT: leave the stream as it was
            p = os.path.join(tmp, "cap%d.srt" % i)
            _srt_write(remap_cues(edl, cues), p)
            c["srt"] = p
    return out, tmp


def composed_cfg(cfg, tl):
    """P44C: (the cfg the items are built from, a temp folder to delete or None).

    A timeline's transitions overlap clips, so its composed time is shorter than its placed time (composed_duration). Items are
    written in PLACED time, so after a transition (or a speed change / freeze before them) they would sit late. This returns a
    deep copy whose timed keys - texts, elements, video_layers and the template's own registered keys, through mt.edl's
    registry - and whose caption cues are in COMPOSED time, so an item placed at 6 s lands where the picture at 6 s lands.

    Identity (the very same cfg, no temp folder) when the timeline has no transition: a job with nothing to shift builds exactly
    the items it built before, byte for byte.
    """
    from mt.timeline import composed_map, remap_cfg_to_composed
    if tl is None:
        return cfg, None
    cmap = composed_map(tl)
    if cmap.identity():
        return cfg, None
    from mt.edl import remap_cues
    out = remap_cfg_to_composed(cfg, tl)
    tmp = tempfile.mkdtemp(prefix="montage_composed_")
    streams = out.get("captions")
    if isinstance(streams, list):
        for i, c in enumerate(streams):
            if not isinstance(c, dict) or not c.get("srt"):
                continue
            try:
                cues = parse_srt(c["srt"])
            except (OSError, ValueError):
                continue                      # unreadable SRT: leave the stream as it was
            p = os.path.join(tmp, "cap%d.srt" % i)
            _srt_write(remap_cues(cmap, cues), p)
            c["srt"] = p
    return out, tmp


def _frame_at(video, t):
    """P28B: the frame of `video` at source time t as an RGB PIL image (None when it cannot be read)."""
    if not video or not os.path.isfile(str(video)) or not FFMPEG:
        return None
    fd, png = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        r = subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-ss", "%.3f" % max(0.0, float(t)),
                            "-i", str(video), "-frames:v", "1", png], capture_output=True)
        return Image.open(png).convert("RGB").copy() if r.returncode == 0 and os.path.getsize(png) > 0 else None
    except Exception:
        return None
    finally:
        try:
            os.remove(png)
        except OSError:
            pass


def _edl_video_layers(cfg):
    """P28B: remap cfg["video_layers"] start/end to OUTPUT times, once, before the proxies are cut and before build_ffmpeg_cmd
    reads their enable windows. Sets cfg["_edl_vl"] so build_items does not remap the same windows a second time."""
    layers = cfg.get("video_layers") or []
    if not layers or cfg.get("_edl_vl") or isinstance(cfg.get("timeline"), dict):
        return                              # P38: a timeline already places the layers' window in timeline time
    from mt.edl import remap_cfg_timing
    edl = render_edl(cfg, probe(cfg["video"]))
    if edl is None:
        return
    cfg["video_layers"] = remap_cfg_timing(edl, {"video_layers": layers})["video_layers"]
    cfg["_edl_vl"] = True


def _atempo(sp):
    """',atempo=..' chain for a speed factor; every stage stays in 0.5..2.0 (accepted by every ffmpeg version). 1.0 -> ''."""
    stages, sp = [], float(sp)
    while sp > 2.0:
        stages.append(2.0)
        sp /= 2.0
    while sp < 0.5:
        stages.append(0.5)
        sp /= 0.5
    if abs(sp - 1.0) > 1e-9:
        stages.append(sp)
    return "".join(",atempo=%.6f" % x for x in stages)


def edl_filter(edl, fps, fps_s, has_audio, src_duration=None):
    """P28A: filter_complex fragment that plays the retained ranges of input 1 back to back -> (fragment, audio label | None).
    Video: [1:v] on the fps grid, one trim (start_frame / end_frame = exact frames) per segment, settb + setpts / speed, concat
    (skipped for one segment) -> [edv]. Audio: [1:a:0] one atrim (+ atempo for speed) per segment; at every CUT an EDL_XFADE
    acrossfade with each side extended by half of it, so the audio length stays the sum of the segments; plain concat where the
    segments touch (speed change), a segment is too short or the source has no room for the extension; apad -> [eda] (the
    output -t ends it). edl must come from render_edl (edges on the frame grid). An empty edl -> ValueError."""
    segs = edl.segments
    if not segs:
        raise ValueError("the edit list (edl) keeps no part of the video")
    n, ff = len(segs), float(fps)
    fr = [(int(round(g.src_in * ff)), int(round(g.src_out * ff))) for g in segs]
    vo = ["edv"] if n == 1 else [f"edv{i}" for i in range(n)]
    parts = [f"[1:v]fps={fps_s},setpts=PTS-STARTPTS" + (f",split={n}" if n > 1 else "") + "".join(f"[eds{i}]" for i in range(n))]
    for i, g in enumerate(segs):
        pts = "PTS-STARTPTS" if g.speed == 1.0 else f"(PTS-STARTPTS)/{g.speed:.6g}"
        parts.append(f"[eds{i}]trim=start_frame={fr[i][0]}:end_frame={fr[i][1]},settb=AVTB,setpts={pts}[{vo[i]}]")
    if n > 1:
        parts.append("".join(f"[{v}]" for v in vo) + f"concat=n={n}:v=1:a=0[edv]")
    if not has_audio:
        return ";".join(parts), None
    try:
        sd = float(src_duration)
    except (TypeError, ValueError):
        sd = 0.0
    h = EDL_XFADE / 2.0
    xf = [False] * (n + 1)                   # xf[i]: crossfade at the join between segment i - 1 and segment i
    for i in range(1, n):
        p, g = segs[i - 1], segs[i]
        xf[i] = (fr[i][0] > fr[i - 1][1]
                 and (p.src_out - p.src_in) / p.speed > 2 * EDL_XFADE and (g.src_out - g.src_in) / g.speed > 2 * EDL_XFADE
                 and g.src_in - h * g.speed >= 0.0 and (not sd > 0 or p.src_out + h * p.speed <= sd))
    ao = ["edap"] if n == 1 else [f"eda{i}" for i in range(n)]
    parts.append("[1:a:0]asetpts=PTS-STARTPTS" + (f",asplit={n}" if n > 1 else "") + "".join(f"[eas{i}]" for i in range(n)))
    for i, g in enumerate(segs):
        a = g.src_in - (h * g.speed if xf[i] else 0.0)
        b = g.src_out + (h * g.speed if xf[i + 1] else 0.0)
        parts.append(f"[eas{i}]atrim=start={a:.6f}:end={b:.6f},asetpts=PTS-STARTPTS{_atempo(g.speed)}[{ao[i]}]")
    cur = ao[0]
    for i in range(1, n):
        nxt = "edap" if i == n - 1 else f"edx{i}"
        join = f"acrossfade=d={EDL_XFADE}:c1=tri:c2=tri" if xf[i] else "concat=n=2:v=0:a=1"
        parts.append(f"[{cur}][{ao[i]}]{join}[{nxt}]")
        cur = nxt
    parts.append("[edap]apad[eda]")
    return ";".join(parts), "eda"


def video_layer_area(cfg, L):
    W, H = cfg["canvas"]
    if L.get("area", "box") == "canvas":
        return W, H
    if cfg.get("split") and cfg.get("_split_bg"):
        r = split_boxes(cfg)[1]
        return r["w"], r["h"]
    box = cfg["video_box"]
    return box["w"], box["h"]


def prepare_video_layers(cfg, info, tmpdir):
    """Pre-render every video layer (screen recording / b-roll) into a small, already
    scaled/cropped video with the right fps. This keeps FFmpeg's memory low even when
    the recording is huge (4K / 60fps / high bitrate)."""
    fps = info["fps"]
    fps_s = f"{fps.numerator}/{fps.denominator}" if fps.denominator != 1 else str(fps.numerator)
    out = []
    for i, L in enumerate(cfg.get("video_layers") or []):
        L = dict(L)
        dur = float(L["end"]) - float(L["start"])
        aw, ah = video_layer_area(cfg, L)
        if L.get("mode", "fill") == "fill":
            vf = (f"fps={fps_s},scale={aw}:{ah}:force_original_aspect_ratio=increase,"
                  f"crop={aw}:{ah},setsar=1,format=yuv420p")
        else:
            vf = (f"fps={fps_s},scale={aw}:{ah}:force_original_aspect_ratio=decrease:"
                  f"force_divisible_by=2,setsar=1,format=yuv420p")
        proxy = os.path.join(tmpdir, f"vlayer{i}.mp4")
        print(f"Preparing video layer {i + 1} ({Path(L['path']).name})...")
        from mt.h264 import h264_cpu_args
        cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", f"{dur:.3f}", "-i", L["path"],
               "-an", "-vf", vf, "-threads", "2", *h264_cpu_args("veryfast", crf=16),
               "-pix_fmt", "yuv420p", proxy]
        ctx = _engine_ctx()
        if ctx is None:
            r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                               errors="replace")
        else:
            r = _run_capture_cancellable(cmd, ctx)
        if r.returncode != 0 or not os.path.isfile(proxy):
            if ctx is not None:
                raise RuntimeError("Could not prepare the video layer: " + r.stderr[-300:].strip())
            raise SystemExit("[!] Could not prepare the video layer:\n" + r.stderr[-800:])
        L["path"] = proxy
        out.append(L)
    return out


def render(cfg):
    ctx = _engine_ctx()
    if ctx is not None:
        ctx.check_cancel()                      # cancelled before anything started: nothing created, nothing to clean
    cfg = preflight_cfg(cfg)
    cfg = dict(cfg)
    # old job files have no template_id -> Template 1
    cfg["template_id"] = get_template(cfg)["id"]
    # temp folders live next to the output file (not on the system drive)
    Path(cfg["output"]).parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="montage_", dir=str(Path(cfg["output"]).parent))
    try:
        # the template builds its static background (and split background) into cfg
        get_template(cfg)["build_background"](cfg, tmp)
        if ctx is not None:
            ctx.check_cancel()
        _require_ffmpeg()
        _edl_video_layers(cfg)                                        # P28B: layer windows are output times before the proxies are cut
        if cfg["template_id"] == 3 and cfg.get("video_layers"):       # T3: video layers with place "side" become baked cards beside the frame
            from mt.templates.t3.layout import t3_split_side_video_layers
            cfg["video_layers"], cfg["_t3_side_vl"] = t3_split_side_video_layers(cfg)
        prepare_stabilisation(cfg, tmp)                          # P41: vidstab pass 1 (no-op without cfg["timeline"])
        _psrc = _timeline_probe_src(render_timeline(cfg) if isinstance(cfg.get("timeline"), dict) else None, cfg)
        pre = prepare_video_layers(cfg, probe(_psrc), tmp) if cfg.get("video_layers") else None
        _hook = get_template(cfg).get("prepare_layers")      # only Template 2 registers one (t2_prepare_card_layers); render.py must not import template code
        cards = _hook(cfg, probe(_psrc), tmp) if _hook and cfg["template_id"] in (2, 3, 5) else []
        if pre is not None or cards:
            cfg["video_layers"] = (pre or []) + cards      # floating video cards last = on top
        if ctx is not None:
            ctx.check_cancel()
        from mt.engine import export as _xp
        if _xp.wanted(cfg):                              # P21: preset / encoder requested (otherwise nothing changes)
            cfg["_export"] = _xp.resolve_export(cfg)
        try:
            _render(cfg)
        except Exception as e:
            _x = cfg.get("_export")
            if not _x or not _x.get("hw") or type(e).__name__ == "RenderCancelled":
                raise
            cfg["_export"] = _xp.cpu_fallback(_x, f"hardware encode failed: {e}")       # encoder vanished after probing: retry once on CPU
            _render(cfg)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _render(cfg):
    ctx = _engine_ctx()
    _require_ffmpeg()
    tl = render_timeline(cfg) if isinstance(cfg.get("timeline"), dict) else None      # P38: multi-clip composition
    _src0 = _timeline_probe_src(tl, cfg) if tl is not None else cfg["video"]
    info = probe(_src0) if _src0 else _timeline_default_info(cfg, tl)
    W, H = cfg["canvas"]
    duration = info["duration"]
    if tl is not None and not any(t["clips"] for t in tl["tracks"]):
        msg = "the timeline keeps no clip - nothing to render"
        if ctx is not None:
            raise RuntimeError(msg)
        raise SystemExit("[!] " + msg)
    if tl is not None:                           # now that the source length is known, a timeline that IS the legacy clip is skipped
        tl = render_timeline(cfg, info["duration"])
    if tl is not None:
        from mt.timeline import composed_duration as _tl_duration
        duration = _tl_duration(tl)              # P39: transitions overlap clips, so the composed length is the output length
        edl = None
    else:
        edl = render_edl(cfg, info)              # P28A: the cut sets the output length
    if edl is not None:
        if not edl:
            msg = "the edit list (edl) keeps no part of the video - nothing to render"
            if ctx is not None:
                raise RuntimeError(msg)
            raise SystemExit("[!] " + msg)
        duration = edl.out_duration
    preview = cfg.get("preview")
    if preview:
        duration = min(duration, float(preview))
    fps = info["fps"]
    fps_f = float(fps)
    n_frames = int(math.ceil(duration * fps_f))
    if ctx is not None:
        ctx.out_duration = duration

    print("\nPreparing texts, captions and elements...")
    _icfg, _itmp = composed_cfg(cfg, tl)                        # P44C: items in COMPOSED time when a transition shifts them
    try:
        items = build_items(_icfg, duration if tl is not None else info["duration"], edl)   # P28B: every item is in output time
    finally:
        if _itmp:
            shutil.rmtree(_itmp, ignore_errors=True)
    print(f"   {len(items)} timeline items ready.")

    out_path = cfg["output"]
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    log_path = Path(out_path).with_suffix(".ffmpeg.log")
    fps_s = f"{fps.numerator}/{fps.denominator}" if fps.denominator != 1 else str(fps.numerator)
    work = tempfile.mkdtemp(prefix="montage_ov_", dir=str(Path(out_path).parent))
    overlay_path = os.path.join(work, "overlay.mov")

    # ---- Pass 1: draw the overlay frames in Python and encode them to a small lossless alpha file.
    # ffmpeg has NO other input in this pass, so it never buffers decoded video while waiting
    # for Python (that buffering is what filled the RAM before).
    cmd1 = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", f"{W}x{H}", "-framerate", fps_s, "-i", "pipe:0",
            "-c:v", "qtrle", "-pix_fmt", "argb", overlay_path]
    logf = open(log_path, "w", encoding="utf-8", errors="replace")
    proc = subprocess.Popen(cmd1, stdin=subprocess.PIPE, stderr=logf, stdout=subprocess.DEVNULL)

    empty_bytes = bytes(W * H * 4)
    last_sig, last_bytes = (), empty_bytes
    t0 = time.time()
    print(f"Pass 1/2: drawing {n_frames} overlay frames ({W}x{H} @ {fps_f:.2f} fps)...")
    try:
        for i in range(n_frames):
            t = i / fps_f
            active = []
            sig = []
            for it in items:
                if it.start <= t < it.end:
                    st = anim_state(it.anim, it.progress(t), W, H)
                    if getattr(it, "tracks", None):          # P42: keyframes override the animation's state
                        from mt.keyframes import state_with_tracks
                        st = state_with_tracks(it, t, st)
                    active.append((it, st))
                    sig.append((id(it), round(st[0], 3), round(st[1]), round(st[2]), round(st[3], 3),
                                round(st[4], 1), None if st[5] is None else round(st[5], 3)))
            sig = tuple(sig)
            if sig != last_sig:
                if not active:
                    last_bytes = empty_bytes
                else:
                    canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
                    for it, st in active:
                        draw_item(canvas, it, st)
                    last_bytes = canvas.tobytes()
                    del canvas
                last_sig = sig
            if ctx is not None:
                ctx.check_cancel()
            proc.stdin.write(last_bytes)
            if i % 20 == 0 or i == n_frames - 1:
                if ctx is not None:                      # pass 1 (drawing) = 0..50 %, pass 2 (ffmpeg -progress) = 50..100 %
                    ctx.progress((i + 1) * 50.0 / n_frames, t, (i + 1) / max(time.time() - t0, 1e-6))
                el = time.time() - t0
                eta = el / (i + 1) * (n_frames - i - 1)
                print(f"\r   {i + 1}/{n_frames}  ({(i + 1) * 100 // n_frames}%)  ETA {eta:4.0f}s   ",
                      end="", flush=True)
        proc.stdin.close()
    except (BrokenPipeError, OSError):
        pass
    except KeyboardInterrupt:
        proc.kill()
        logf.close()
        shutil.rmtree(work, ignore_errors=True)
        raise SystemExit("\nStopped.")
    except BaseException:                # cancel / failing on_event callback / anything else: no ffmpeg, no temp files left
        _stop_process(proc)
        for _h in (proc.stdin, logf):
            try:
                _h.close()
            except Exception:
                pass
        shutil.rmtree(work, ignore_errors=True)
        if ctx is not None:
            try:
                log_path.unlink()
            except OSError:
                pass
        raise
    rc = proc.wait()
    logf.close()
    print()
    if rc != 0 or not os.path.isfile(overlay_path):
        tail = Path(log_path).read_text(encoding="utf-8", errors="replace")[-1500:]
        shutil.rmtree(work, ignore_errors=True)
        print("[!] FFmpeg failed while saving the overlay:\n" + tail)
        if ctx is not None:
            raise RuntimeError(f"FFmpeg failed while saving the overlay (exit code {rc}); see {log_path.name}")
        raise SystemExit(1)

    # ---- Pass 2: combine background + video + video layers + overlay file (all plain files).
    print("Pass 2/2: combining everything and encoding the final video...")
    cmd2 = build_ffmpeg_cmd(cfg, info, duration, out_path, bool(preview), overlay_path)
    cmd2[cmd2.index("-loglevel") + 1] = "error"
    try:
        with open(log_path, "w", encoding="utf-8", errors="replace") as logf2:
            if ctx is None:
                rc = subprocess.run(cmd2, stdin=subprocess.DEVNULL, stderr=logf2, stdout=subprocess.DEVNULL).returncode
            else:                                    # engine run: '-progress pipe:1' is parsed, cancel is polled
                rc = _run_with_progress(cmd2[:5] + ["-progress", "pipe:1", "-nostats"] + cmd2[5:], logf2, ctx,
                                        duration, 50.0, 50.0)
    except BaseException:
        if ctx is not None:                          # cancelled / failing callback: no half-written output or log behind
            for _p in (out_path, log_path):
                try:
                    os.remove(_p)
                except OSError:
                    pass
        raise
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if rc != 0:
        tail = Path(log_path).read_text(encoding="utf-8", errors="replace")[-1500:]
        print("[!] FFmpeg failed:\n" + tail)
        if ctx is not None:
            raise RuntimeError(f"FFmpeg failed (exit code {rc}); see {log_path.name}")
        raise SystemExit(1)
    try:
        log_path.unlink()
    except Exception:
        pass
    size = os.path.getsize(out_path) / (1024 * 1024)
    print(f"Done in {time.time() - t0:.0f}s  ->  {out_path}  ({size:.1f} MB)")


# ---- Template 2: still preview (--still) ------------------------------------------------
def _first_frame(video, size_hint=None):
    """First frame of the video as an RGB PIL image (None if it cannot be read)."""
    if not video or not os.path.isfile(str(video)) or not FFMPEG:
        return None
    fd, png = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        r = subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", str(video),
                            "-frames:v", "1", png], stdin=subprocess.DEVNULL, capture_output=True)
        return Image.open(png).convert("RGB").copy() if r.returncode == 0 and os.path.getsize(png) > 0 else None
    except Exception:
        return None
    finally:
        try:
            os.remove(png)
        except OSError:
            pass


def render_still(cfg, out_png, t=0.5):
    """ONE png of the final composite at time t (default 0.5 s), in about a second - no video encoding.
    Video = the frame of cfg['video'] at that moment (mid-grey placeholder when there is no readable video).
    P28B: with an EDL on, t is an OUTPUT time - the frame shown is the source frame the EDL maps it to, and the items are the
    remapped ones, so the still matches what the render produces at that instant."""
    cfg = preflight_cfg(cfg, need_video=False)
    cfg["template_id"] = get_template(cfg)["id"]
    cfg["_t3_still_t"] = t               # Template 3 layout: which layout state to preview
    cfg["_t2_still"] = True              # video cards are drawn as Items (first frame) in a still
    tl = render_timeline(cfg) if isinstance(cfg.get("timeline"), dict) else None        # P38: a still of the timeline
    _src0 = _timeline_probe_src(tl, cfg) if tl is not None else (cfg.get("video") if cfg.get("video") else None)
    info = probe(_src0) if _src0 and os.path.isfile(str(_src0)) else (_timeline_default_info(cfg, tl) if tl else None)
    if tl is not None and info is not None:
        tl = render_timeline(cfg, info["duration"])
    edl = render_edl(cfg, info) if (info and tl is None) else None      # P28B: the frame-snapped EDL the render would use
    src_t = None
    if edl is not None:
        src_t = edl.out_to_src(min(float(t), max(0.0, edl.out_duration - 1e-6)))
    W, H = cfg["canvas"]
    tmp = tempfile.mkdtemp(prefix="montage_still_")
    try:
        get_template(cfg)["build_background"](cfg, tmp)
        bg = cfg["background"]
        if bg["type"] == "color":
            img = Image.new("RGBA", (W, H), bg["value"])
        elif bg["type"] == "image":
            img = Image.open(bg["path"]).convert("RGB")
            if img.size != (W, H):
                s = max(W / img.width, H / img.height)
                img = img.resize((max(W, int(img.width * s)), max(H, int(img.height * s))), Image.LANCZOS)
                img = img.crop((0, 0, W, H))
            img = img.convert("RGBA")
        else:
            img = Image.new("RGBA", (W, H), (0, 0, 0, 255))
        box = cfg["video_box"]
        bw, bh = box["w"], box["h"]
        if tl is not None:
            from mt.timeline import composed_duration as _tl_duration
            frame = timeline_frame(tl, min(float(t), max(0.0, _tl_duration(tl) - 1e-6)))
            frame = frame or Image.new("RGB", (max(2, bw), max(2, bh)), (0, 0, 0))       # a gap is black
        else:
            frame = (_frame_at(cfg.get("video"), src_t) if src_t is not None else _first_frame(cfg.get("video"))) \
                or Image.new("RGB", (max(2, bw), max(2, bh)), (128, 128, 128))
        if cfg.get("template_id") == 5 and cfg.get("_t4_blur"):                # Template 4 blur backdrop: blurred cover copy of the frame
            from mt.templates.t4.base import t4_blur_still
            img = t4_blur_still(frame, W, H, cfg["_t4_blur"])
        if box.get("mode", "fit") == "fill":
            s = max(bw / frame.width, bh / frame.height)
            fr = frame.resize((max(bw, int(round(frame.width * s))), max(bh, int(round(frame.height * s)))),
                              Image.LANCZOS)
            l, tp = (fr.width - bw) // 2, (fr.height - bh) // 2
            img.paste(fr.crop((l, tp, l + bw, tp + bh)), (box["x"], box["y"]))
        else:
            s = min(bw / frame.width, bh / frame.height)
            fr = frame.resize((max(2, int(frame.width * s)), max(2, int(frame.height * s))), Image.LANCZOS)
            img.paste(fr, (box["x"] + (bw - fr.width) // 2, box["y"] + (bh - fr.height) // 2))
        if cfg.get("_t2_fg"):
            img.alpha_composite(Image.open(cfg["_t2_fg"]).convert("RGBA"))
        ph = cfg.get("_t2_playhead")
        if ph:
            out_dur = edl.out_duration if edl is not None else (info["duration"] if info else 5.0)
            frac = max(0.0, min(1.0, t / float(out_dur or 5.0)))
            sp = Image.open(ph["path"]).convert("RGBA")
            img.alpha_composite(sp, (int(ph["cx0"] + (ph["cx1"] - ph["cx0"]) * frac - sp.width / 2.0), ph["y"]))
        _idur = info["duration"] if info else 5.0
        if tl is not None:
            from mt.timeline import composed_duration as _tl_duration
            _idur = _tl_duration(tl)
        _icfg, _itmp = composed_cfg(cfg, tl)      # P44C: items in COMPOSED time when a transition shifts them
        try:
            items = build_items(_icfg, _idur, edl)      # P28B: items in output time
        finally:
            if _itmp:
                shutil.rmtree(_itmp, ignore_errors=True)
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        for it in items:
            if it.start <= t < it.end:
                _st = anim_state(it.anim, it.progress(t), W, H)
                if getattr(it, "tracks", None):              # P42
                    from mt.keyframes import state_with_tracks
                    _st = state_with_tracks(it, t, _st)
                draw_item(ov, it, _st)
        img.alpha_composite(ov)
        Path(out_png).parent.mkdir(parents=True, exist_ok=True)
        img.convert("RGB").save(out_png)
        return out_png
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
