"""mt.engine.timeline_selftest - body of the P10 selftest (registered in mt/selftest.py): export_timeline, cached stills and
render_preview on a tiny synthetic job (320x240 canvas, 2 s lavfi clip). Needs ffmpeg."""
import shutil
import tempfile
from pathlib import Path

from mt.engine.media_selftest import _clip, _recorder

_SRT = ("1\n00:00:00,100 --> 00:00:00,900\nhello world\n\n2\n00:00:01,000 --> 00:00:01,800\nsecond line\n")


def _cfg(root, video, text="Hello", plain=False):
    from mt.fonts import default_font
    cfg = {"canvas": [320, 240], "video": str(video), "video_box": {"x": 0, "y": 0, "w": 320, "h": 240, "mode": "fit"},
           "background": {"type": "color", "value": "#101820"}, "layers": [], "elements": [], "texts": [], "captions": [],
           "output": str(root / "out.mp4")}
    if not plain:
        cfg["texts"] = [{"text": text, "font": default_font(), "size": 36, "color": "#ffffff", "start": 0.2, "end": 1.6,
                         "pos": "center", "anim": "fade", "anim_dur": 0.3}]
        srt = root / "c.srt"
        srt.write_text(_SRT, encoding="utf-8")
        cfg["captions"] = [{"srt": str(srt), "font": default_font(), "size": 24, "color": "#ffffff", "mode": "words",
                            "words_per_group": 1, "ref": "box", "y_pct": 70}]
    return cfg


def run_p10(rec):
    from mt import common
    R = _recorder(rec)
    if not (common.FFMPEG and common.FFPROBE):
        R("P10-SKIP", True, "ffmpeg not found")
        return
    root = Path(tempfile.mkdtemp(prefix="mt_p10_"))
    try:
        _body(R, root)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def _body(R, root):
    import copy
    from mt import common, render as r
    from mt.engine import api, timeline as tl
    vid = root / "src.mp4"
    _clip(common.FFMPEG, vid, dur=2, audio=False)
    cache = root / "cache"
    cfg = _cfg(root, vid)

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:                      # a failing check must not stop the others
            ok, detail = False, f"{type(e).__name__}: {e}"
        R(cid, ok, detail)

    ex = {}

    def t_export():
        ex["a"] = api.export_timeline(copy.deepcopy(cfg), cache_dir=str(cache))
        a = ex["a"]
        ok = a["canvas"] == {"w": 320, "h": 240} and 1.5 < a["duration"] < 2.5
        return ok, f"canvas={a['canvas']} duration={a['duration']}"
    chk("P10-TIMELINE-01", t_export)

    def t_count():
        pf = r.preflight_cfg(cfg, False)
        pf["template_id"] = r.get_template(pf)["id"]
        tmp = tempfile.mkdtemp(prefix="p10_")
        try:
            r.get_template(pf)["build_background"](pf, tmp)
            n = len(r.build_items(pf, ex["a"]["duration"]))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        return n == len(ex["a"]["items"]) and n > 0, f"build_items={n} exported={len(ex['a']['items'])}"
    chk("P10-TIMELINE-02", t_count)

    def t_sprites():
        its = ex["a"]["items"]
        keys = {"id", "sprite_png", "start", "end", "cx", "cy", "anim", "anim_dur"}
        bad = [i["id"] for i in its if not keys <= set(i) or not tl._valid_png(i["sprite_png"])]
        return bool(its) and not bad, f"bad={bad}"
    chk("P10-TIMELINE-03", t_sprites)

    def t_ids():
        b = api.export_timeline(copy.deepcopy(cfg), cache_dir=str(cache))
        ids_a, ids_b = [i["id"] for i in ex["a"]["items"]], [i["id"] for i in b["items"]]
        return ids_a == ids_b and len(set(ids_a)) == len(ids_a), f"{len(ids_a)} ids"
    chk("P10-TIMELINE-04", t_ids)

    def t_caps():
        cg = ex["a"]["caption_groups"]
        gs = cg[0]["groups"] if cg else []
        ok = bool(gs) and all(0 <= g["start"] < g["end"] <= 2.0 and g["words"] and g["text"] for g in gs)
        ok = ok and abs(gs[0]["start"] - 0.1) < 0.05
        return ok, f"streams={len(cg)} groups={len(gs)}"
    chk("P10-TIMELINE-05", t_caps)

    def t_plate():
        a = ex["a"]
        ok = tl._valid_png(a["background_png"]) and (a["foreground_png"] is None or tl._valid_png(a["foreground_png"]))
        return ok, f"fg={a['foreground_png']}"
    chk("P10-PLATE-01", t_plate)

    st = {}

    def t_still1():
        st["p"] = api.render_still(cfg, 0.5, root / "o1.png", cache_dir=str(cache))
        c = tl.cached_still(cfg, 0.5, str(cache))
        st["c"] = c
        return tl._valid_png(st["p"]) and tl._valid_png(c) and Path(c).parent == cache / "stills", c
    chk("P10-STILL-01", t_still1)

    def t_still2():
        c2 = tl.cached_still(copy.deepcopy(cfg), 0.5, str(cache))
        return c2 == st["c"], c2
    chk("P10-STILL-02", t_still2)

    def t_still3():
        c = tl.cached_still(cfg, 1.0, str(cache))
        return c != st["c"] and tl._valid_png(c), c
    chk("P10-STILL-03", t_still3)

    def t_still4():
        c = tl.cached_still(_cfg(root, vid, text="Other"), 0.5, str(cache))
        return c != st["c"] and tl._valid_png(c), c
    chk("P10-STILL-04", t_still4)

    def t_still5():
        old = tl.ENGINE_VERSION
        try:
            tl.ENGINE_VERSION = old + "-x"
            c = tl.cached_still(cfg, 0.5, str(cache))
        finally:
            tl.ENGINE_VERSION = old
        return c != st["c"] and tl._still_key(cfg, 0.5, "a") != tl._still_key(cfg, 0.5, "b"), c
    chk("P10-STILL-05", t_still5)

    pv = {}

    def t_prev1():
        pv["r"] = api.render_preview(cfg, 0.0, 1.0, 0.5, cache_dir=str(cache))
        p = Path(pv["r"]["path"])
        info = common.probe(str(p))
        pv["info"] = info
        return p.is_file() and p.stat().st_size > 0 and info["duration"] > 0, str(p)
    chk("P10-PREVIEW-01", t_prev1)

    def t_prev2():
        d = float(pv["info"]["duration"])
        return abs(d - 1.0) <= 0.15 and abs(pv["r"]["duration"] - 1.0) < 1e-9, f"duration={d}"
    chk("P10-PREVIEW-02", t_prev2)

    def t_prev3():
        i = pv["info"]
        return (i["w"], i["h"]) == (160, 120) == (pv["r"]["w"], pv["r"]["h"]), f"{i['w']}x{i['h']}"
    chk("P10-PREVIEW-03", t_prev3)

    def t_empty():
        e = api.export_timeline(_cfg(root, vid, plain=True), cache_dir=str(cache))
        ok = isinstance(e["items"], list) and e["caption_groups"] == [] and e["canvas"]["w"] == 320 and tl._valid_png(e["background_png"])
        return ok, f"items={len(e['items'])}"
    chk("P10-EDGE-01", t_empty)

    def t_invalid():
        bad = []
        for a in ((1.0, 1.0, 0.5), (2.0, 1.0, 0.5), (-1.0, 1.0, 0.5), (0.0, 1.0, 0), (0.0, 1.0, 1.5),
                  (0.0, 1.0, float("nan")), (0.0, float("inf"), 0.5), (0.0, 5.0, 0.5)):
            try:
                api.render_preview(cfg, *a, cache_dir=str(cache))
                bad.append(a)
            except api.EngineError as e:
                if e.code not in ("INVALID_ARGUMENT", "PREVIEW_RANGE"):
                    bad.append((a, e.code))
        return not bad, f"accepted/wrong={bad}"
    chk("P10-EDGE-02", t_invalid)

    def t_incomplete():
        c = Path(tl.cached_still(cfg, 0.5, str(cache)))
        good = c.read_bytes()
        c.write_bytes(good[:20])                    # simulated interrupted write
        broken = not tl._valid_png(c)
        again = Path(tl.cached_still(cfg, 0.5, str(cache)))
        return broken and again == c and tl._valid_png(again) and again.read_bytes() == good, "re-rendered"
    chk("P10-CACHE-01", t_incomplete)
