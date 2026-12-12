"""mt.engine.timeline - P10: timeline export for the GUI, SHA256-cached stills and short low-res preview clips.

export_timeline(cfg, cache_dir=None)           -> dict (canvas, duration, plates, items, caption groups); sprites/plates are PNGs in the cache dir
cached_still(cfg, t, cache_dir=None)           -> path of a PNG cached by sha256(engine version + cfg + time + media stamps)
render_preview(cfg, t0, t1, scale, cache_dir=None, cancel=None) -> short low-res mp4 (own cache folder, never the final output)
All writes are atomic (temp file + os.replace); an incomplete / corrupt cache file is never a hit. The engine is process-global
(P03 run context), so everything that renders is serialised by one lock."""
import copy
import hashlib
import io
import json
import math
import os
import shutil
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

from mt import common as _common
from mt import render as _r
from mt.engine import api as _api
from mt.engine import events as _ev

ENGINE_VERSION = "mt-engine-p10.5"       # bump whenever rendering output may change: it is part of every cache key
PREVIEW_FPS = 5.0
PREVIEW_MAX_SECONDS = 30.0
_LOCK = threading.RLock()


def _err(code, message, details=None):
    return _api.EngineError(code, message, details)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _root(cache_dir, *sub):
    base = Path(str(cache_dir)) if cache_dir not in (None, "") else Path(tempfile.gettempdir()) / "mt_timeline_cache"
    p = base.joinpath(*sub)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _num(v, name):
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise _err("INVALID_ARGUMENT", f"{name} must be a number", {name: repr(v)}) from None
    if not math.isfinite(f):
        raise _err("INVALID_ARGUMENT", f"{name} must be finite", {name: repr(v)})
    return f


def _valid_png(p):
    try:
        p = Path(str(p))
        if not p.is_file() or p.stat().st_size < 8:
            return False
        from PIL import Image
        with Image.open(str(p)) as im:
            im.load()                      # a truncated file fails here
        return True
    except Exception:
        return False


def _atomic_write(final, data):
    final = Path(final)
    tmp = final.with_name(f"{final.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.part")
    try:
        tmp.write_bytes(data)
        os.replace(str(tmp), str(final))
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def _stamps(cfg):
    """(path, mtime_ns, size) of the media files a cfg points at, so edited files invalidate cache entries."""
    paths = [cfg.get("video")]
    def add_lut(raw):
        if isinstance(raw, dict):
            paths.append(raw.get("lut"))
    add_lut(cfg.get("colour"))
    tl = cfg.get("timeline")
    if isinstance(tl, dict):
        for tr in tl.get("tracks") or []:
            if isinstance(tr, dict):
                for clip in tr.get("clips") or []:
                    if isinstance(clip, dict):
                        paths.append(clip.get("src"))
                        add_lut(clip.get("colour"))
    for c in _r.caption_streams(cfg):
        if isinstance(c, dict):
            paths.extend((c.get("srt"), c.get("words_json")))
    for k in ("layers", "elements", "video_layers"):
        paths += [x.get("path") for x in (cfg.get(k) or []) if isinstance(x, dict)]
    for k in ("cards",):
        paths += [x.get("icon_path") for x in cfg.get(k) or [] if isinstance(x, dict)]
    for k in ("t2", "t3", "t4"):
        template = cfg.get(k) if isinstance(cfg.get(k), dict) else {}
        cards = template.get("cards") or []
        if isinstance(cards, dict):
            cards = [cards] if "media" in cards else (cards.get("cards") or [])
        paths += [x.get(field) for x in cards if isinstance(x, dict) for field in ("media", "icon_path")]
        if isinstance(template.get("broll"), dict):
            paths.append(template["broll"].get("media"))
    if isinstance(cfg.get("background"), dict):
        paths.append(cfg["background"].get("path"))
    out = []
    for p in paths:
        if p and os.path.isfile(str(p)):
            st = os.stat(str(p))
            out.append([str(p), st.st_mtime_ns, st.st_size])
    return out


def _key(**parts):
    return _sha(json.dumps(parts, sort_keys=True, default=str).encode("utf-8"))


def _still_key(cfg, t, version=None):
    return _key(kind="still", v=version or ENGINE_VERSION, t=repr(float(t)), cfg=cfg, media=_stamps(cfg))


def _digest(img):
    return _sha(img.tobytes() + f"{img.width}x{img.height}".encode())


def _put(img, sub, cache_dir):
    """Save an RGBA image once as <sha256(pixels+size)>.png in cache_dir/<sub>; returns the path."""
    img = img if img.mode == "RGBA" else img.convert("RGBA")
    final = _root(cache_dir, sub) / f"{_digest(img)}.png"
    if not _valid_png(final):
        buf = io.BytesIO()
        img.save(buf, "PNG")
        _atomic_write(final, buf.getvalue())
    return str(final)


# ------------------------------------------------------------------------------------------------------------------ stills
def cached_still(cfg, t, cache_dir=None):
    """PNG of the composite at t seconds (same pixels as mt.render.render_still), cached by sha256(cfg + t + engine version)."""
    if not isinstance(cfg, dict):
        raise _err("JOB_INVALID", "cached_still expects a job dict", {"type": type(cfg).__name__})
    t = _num(t, "t")
    if t < 0:
        raise _err("INVALID_ARGUMENT", "t must be >= 0", {"t": t})
    final = _root(cache_dir, "stills") / f"{_still_key(cfg, t)}.png"
    with _LOCK:
        if _valid_png(final):
            return str(final)
        tmp = final.with_name(f"{final.stem}.{os.getpid()}.{uuid.uuid4().hex[:8]}.part.png")
        try:
            _api._guarded("STILL_FAILED", _r.render_still, copy.deepcopy(cfg), str(tmp), t)
            if not _valid_png(tmp):
                raise _err("STILL_FAILED", "the still was not written completely", {"path": str(tmp)})
            os.replace(str(tmp), str(final))
        finally:
            try:
                tmp.unlink()
            except OSError:
                pass
    return str(final)


def cached_still_to(cfg, t, out_path, cache_dir):
    """cached_still, then a copy at out_path (what api.render_still(..., cache_dir=) returns)."""
    p = cached_still(cfg, t, cache_dir)
    out = Path(str(out_path))
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(p, str(out))
    return str(out_path)


# ------------------------------------------------------------------------------------------------------------------ export
def _prepare(cfg):
    """-> (preflighted cfg, SOURCE duration, Edl | None, timeline | None). P28B: the Edl is the frame-snapped one the render would use."""
    pf = _api._guarded("TIMELINE_FAILED", _r.preflight_cfg, cfg, False)
    pf["template_id"] = _r.get_template(pf)["id"]
    tl = _r.render_timeline(pf)
    v = _r._timeline_probe_src(tl, pf)
    edl = None
    if v and os.path.isfile(str(v)):
        _api._require_media_tools()
        info = _api._guarded("PROBE_FAILED", _r.probe, str(v))
        dur = float(info["duration"])
        tl = _r.render_timeline(pf, dur)
        if tl is None:
            edl = _api._guarded("TIMELINE_FAILED", _r.render_edl, pf, info)
    else:
        dur = 5.0                          # same placeholder length render_still uses without a readable video
    return pf, dur, edl, tl


def _bg_image(bg, W, H):
    from PIL import Image
    if bg.get("type") == "color":
        return Image.new("RGBA", (W, H), bg["value"])
    if bg.get("type") == "image":          # same cover-crop as render.render_still
        img = Image.open(bg["path"]).convert("RGB")
        if img.size != (W, H):
            s = max(W / img.width, H / img.height)
            img = img.resize((max(W, int(img.width * s)), max(H, int(img.height * s))), Image.LANCZOS)
            img = img.crop((0, 0, W, H))
        return img.convert("RGBA")
    return Image.new("RGBA", (W, H), (0, 0, 0, 255))


def _json_val(v):
    return list(v) if isinstance(v, tuple) else v


def _item_record(idx, it, cache_dir):
    spr = it.sprite if it.sprite.mode == "RGBA" else it.sprite.convert("RGBA")
    d = _digest(spr)
    png = _put(spr, "sprites", cache_dir)
    start, end, cx, cy = float(it.start), float(it.end), float(it.cx), float(it.cy)
    ident = _sha(json.dumps([d, idx, round(start, 4), round(end, 4), round(cx, 2), round(cy, 2), str(it.anim),
                             round(float(it.dur), 4), bool(it.out), round(float(it.opacity), 4), bool(it.rtl)]).encode())[:12]
    return {"id": f"it{idx:03d}_{ident}", "sprite_png": png, "start": start, "end": end, "cx": cx, "cy": cy,
            "anim": it.anim, "anim_dur": float(it.dur), "out": bool(it.out), "opacity": float(it.opacity),
            "rtl": bool(it.rtl), "w": spr.width, "h": spr.height,
            **({"keyframes": it.tracks, "keyframe_start": float(it.track_start),
                **({"tile_progress": True} if it.anim == "t4_pop" and type(it).__name__ == "TileItem" else {})} if it.tracks else {})}


def _captions(pf, edl=None):
    out = []
    for si, c in enumerate(_r.caption_streams(pf)):
        cues = _r.parse_srt(c["srt"])
        if edl is not None:                        # P28B: cue times are OUTPUT times, like the items
            cues = _r.remap_srt_cues(cues, edl)
        groups = _r.stream_groups(cues, c)
        out.append({"stream": si, "ref": c.get("ref", "box"), "mode": c.get("mode", "words"),
                    "groups": [{"start": float(s), "end": float(e), "words": [[w, bool(h)] for w, h in toks],
                                "text": " ".join(w for w, _h in toks)} for s, e, toks in groups]})
    return out


def _export(cfg, cache_dir):
    from PIL import Image
    pf, dur, edl, tl = _prepare(cfg)
    # P44C: a timeline with transitions is shorter than its placed time, and the items / cues are placed times: the export must
    # agree with the render, so it reports the composed duration and composed items.
    tmp_c = None
    if tl is not None:
        from mt.timeline import composed_duration
        dur = composed_duration(tl)
        pf, tmp_c = _r.composed_cfg(pf, tl)
        pf["_composed_duration"] = dur
    pf["_t2_still"] = True   # sprites for video-card previews use thumbnails; render_still can sample a real frame
    W, H = int(pf["canvas"][0]), int(pf["canvas"][1])
    tmp = tempfile.mkdtemp(prefix="montage_tl_")
    try:
        with _LOCK:
            _r.get_template(pf)["build_background"](pf, tmp)     # same order as render_still: it may set cfg['_t2_fg'] etc.
            bg = pf.get("background") or {}
            bg_png = _put(_bg_image(bg, W, H), "plates", cache_dir)
            fg, fg_png = pf.get("_t2_fg"), None
            if fg and os.path.isfile(str(fg)):                   # copy: the template's own file lives in the temp folder
                with Image.open(str(fg)) as im:
                    fg_png = _put(im.convert("RGBA"), "plates", cache_dir)
            items = [_item_record(i, it, cache_dir) for i, it in enumerate(_r.build_items(pf, dur, edl))]
            captions = _captions(pf, edl)
            layers = pf.get("video_layers") or []
            if edl is not None and layers:
                from mt.edl import remap_cfg_timing
                layers = remap_cfg_timing(edl, {"video_layers": layers})["video_layers"]
            overlays = []
            for j, layer in enumerate(layers):
                tracks = _r._item_tracks(layer)
                if not tracks or _r._is_t3_side_layer(pf, layer):
                    continue
                sprite = _r._video_layer_sprite(pf, layer, 0.0)
                if sprite is None:
                    continue
                item = _r.video_layer_item(pf, layer, sprite, tracks)
                rec = _item_record(j + len(items), item, cache_dir)
                rec.update(fade=float(layer.get("fade", 0.3)), under_fg=bool(fg_png and layer.get("area", "box") != "canvas"))
                overlays.append(rec)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        if tmp_c:
            shutil.rmtree(tmp_c, ignore_errors=True)
    return {"version": ENGINE_VERSION, "canvas": {"w": W, "h": H}, "duration": edl.out_duration if edl is not None else dur,
            "video_box": copy.deepcopy(pf.get("video_box")),
            "background": {"type": bg.get("type"), "value": _json_val(bg.get("value"))},
            "background_png": bg_png, "foreground_png": fg_png, "items": items, "caption_groups": captions,
            **({"video_overlays": overlays} if overlays else {}),
            "cache_dir": str(_root(cache_dir))}


def export_timeline(cfg, cache_dir=None):
    """Everything a GUI needs to composite the preview itself: canvas, duration, background / foreground plate PNGs,
    items [{id, sprite_png, start, end, cx, cy, anim, anim_dur, ...}] (one per mt.render.build_items item, deterministic ids)
    and caption groups with times. Sprites / plates are written to cache_dir (default: <tmp>/mt_timeline_cache)."""
    if not isinstance(cfg, dict):
        raise _err("JOB_INVALID", "export_timeline expects a job dict", {"type": type(cfg).__name__})
    return _api._guarded("TIMELINE_FAILED", _export, cfg, cache_dir)


# ------------------------------------------------------------------------------------------------------------------ preview
def _meta_ok(final, meta):
    try:
        m = json.loads(Path(meta).read_text(encoding="utf-8"))
        return Path(final).is_file() and Path(final).stat().st_size == m["size"] > 0
    except Exception:
        return False


def render_timeline_proxy(cfg, cache_dir=None, cancel=None, on_event=None):
    """Render the full timeline once, using the export graph, to a private low-resolution playback file."""
    _api._require_media_tools()
    pf, dur, _edl, tl = _prepare(cfg)
    if not any(t.get("clips") for t in (pf.get("timeline") or {}).get("tracks", [])):
        raise _err("EMPTY_TIMELINE", "add a playable clip to the timeline first")
    dur = _r.out_duration(tl) if tl is not None else dur
    W, H = map(int, pf["canvas"])
    scale = min(1.0, 640 / max(W, H))
    w, h = (max(2, int(round(x * scale / 2)) * 2) for x in (W, H))
    pdir = _root(cache_dir, "timeline_playback")
    job = {k: v for k, v in cfg.items() if k not in ("output", "preview", "encoder", "export_preset", "export", "best_quality")}
    key = _key(kind="timeline-proxy", v=ENGINE_VERSION, cfg=job, media=_stamps(job), size=(w, h))
    final, meta = pdir / f"{key}.mp4", pdir / f"{key}.json"

    def result(info, cached):
        return {"path": str(final), "w": info["w"], "h": info["h"], "fps": float(info["fps"]), "duration": dur, "cached": cached}

    try:
        with _LOCK:
            if cancel is not None:
                cancel.raise_if_cancelled()
            if _meta_ok(final, meta):
                return result(_r.probe(str(final)), True)
            part = pdir / f"{key}.{uuid.uuid4().hex}.part.mp4"
            try:
                staged = dict(job, output=str(part), export_preset="custom", encoder="cpu",
                              export={"width": w, "height": h, "crf": 27, "audio_bitrate": "128k"})
                _api.render_job(staged, cancel=cancel, on_event=on_event)
                if cancel is not None:
                    cancel.raise_if_cancelled()
                info = _r.probe(str(part))
                os.replace(part, final)
                _atomic_write(meta, json.dumps({"size": final.stat().st_size}).encode("utf-8"))
                # Keep a small number of previous edits so Undo can reuse them without unbounded disk growth.
                old = sorted((p for p in pdir.glob("*.json") if p != meta), key=lambda p: p.name)
                old.sort(key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True)
                for p in old[2:]:
                    for asset in (p.with_suffix(".mp4"), p):
                        try:
                            asset.unlink()
                        except OSError:
                            break  # leave its metadata for the next cleanup if Windows still has it open
                return result(info, False)
            finally:
                part.unlink(missing_ok=True)
    except _ev.RenderCancelled as e:
        raise _err("CANCELLED", "timeline playback preparation was cancelled") from e


def render_preview(cfg, t0, t1, scale, cache_dir=None, cancel=None):
    """Short low-resolution mp4 of [t0, t1] (frames = cached stills at PREVIEW_FPS, scaled by `scale` in (0, 1]).
    -> {'path','duration' (= t1 - t0),'t0','t1','scale','w','h','fps','frames','cached'}. Kept in cache_dir/previews, never in cfg['output']."""
    if not isinstance(cfg, dict):
        raise _err("JOB_INVALID", "render_preview expects a job dict", {"type": type(cfg).__name__})
    t0, t1, scale = _num(t0, "t0"), _num(t1, "t1"), _num(scale, "scale")
    if t0 < 0 or t1 <= t0:
        raise _err("INVALID_ARGUMENT", "need 0 <= t0 < t1", {"t0": t0, "t1": t1})
    if t1 - t0 > PREVIEW_MAX_SECONDS:
        raise _err("INVALID_ARGUMENT", f"a preview is at most {PREVIEW_MAX_SECONDS:g} s", {"t0": t0, "t1": t1})
    if not (0 < scale <= 1):
        raise _err("INVALID_ARGUMENT", "scale must be in (0, 1]", {"scale": scale})
    _api._require_media_tools()
    try:
        W, H = int(cfg["canvas"][0]), int(cfg["canvas"][1])
    except (KeyError, TypeError, ValueError, IndexError):
        raise _err("JOB_INVALID", "the job has no valid canvas", {}) from None
    pf, sd, edl, tl = _prepare(cfg)
    limit = _r.out_duration(tl) if tl is not None else edl.out_duration if edl is not None else sd
    if (tl is not None or pf.get("video")) and t1 > limit + 1e-6:
        raise _err("PREVIEW_RANGE", "the preview interval ends after the output", {"t1": t1, "duration": limit})
    w, h = max(2, 2 * int(round(W * scale / 2.0))), max(2, 2 * int(round(H * scale / 2.0)))
    dur = t1 - t0
    n = max(1, int(math.ceil(dur * PREVIEW_FPS - 1e-9)))
    fps = n / dur                                   # n frames at n/dur fps last exactly t1 - t0
    key = _key(kind="preview", v=ENGINE_VERSION, cfg=cfg, media=_stamps(cfg), t0=repr(t0), t1=repr(t1), scale=repr(scale), fps=PREVIEW_FPS)
    pdir = _root(cache_dir, "previews")
    final, meta = pdir / f"{key}.mp4", pdir / f"{key}.json"

    def result(cached):
        return {"path": str(final), "duration": dur, "t0": t0, "t1": t1, "scale": scale, "w": w, "h": h, "fps": fps,
                "frames": n, "cached": cached}
    with _LOCK:
        if _meta_ok(final, meta):
            return result(True)
        work = tempfile.mkdtemp(prefix="montage_pv_")
        part = final.with_name(f"{key}.{os.getpid()}.{uuid.uuid4().hex[:8]}.part.mp4")
        try:
            try:
                for i in range(n):
                    if cancel is not None:
                        cancel.raise_if_cancelled()
                    shutil.copyfile(cached_still(cfg, t0 + i * dur / n, cache_dir), os.path.join(work, f"f{i:05d}.png"))
                if cancel is not None:
                    cancel.raise_if_cancelled()
            except _ev.RenderCancelled as e:
                raise _err("CANCELLED", "the preview was cancelled", {}) from e
            from mt.h264 import h264_cpu_args
            cmd = [_common.FFMPEG, "-v", "error", "-y", "-framerate", f"{fps:.6f}", "-i", os.path.join(work, "f%05d.png"),
                   "-vf", f"scale={w}:{h}:flags=bicubic,format=yuv420p", *h264_cpu_args("ultrafast", crf=28),
                   "-movflags", "+faststart", str(part)]
            p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace")
            if p.returncode != 0 or not part.is_file() or part.stat().st_size <= 0:
                raise _err("PREVIEW_FAILED", "FFmpeg could not encode the preview", {"stderr": (p.stderr or "")[-600:]})
            size = part.stat().st_size
            os.replace(str(part), str(final))
            _atomic_write(meta, json.dumps({"size": size, "version": ENGINE_VERSION}).encode("utf-8"))
        finally:
            shutil.rmtree(work, ignore_errors=True)
            try:
                part.unlink()
            except OSError:
                pass
    return result(False)
