#!/usr/bin/env python3
"""Create selftest_golden_t4/ (3 frames per canvas at t = 0.5 / 1.5 / 2.5 + job json + assets) from the CURRENT code.
Usage: mt_make_golden_t4.py <project folder (with montage.py)> [out_dir] [--arabic-mode reshape|raqm]
Frames come from a real `montage.py --job` render (3 s preview) of 1080x1920 (reels) and 1920x1080 (youtube).
Default engine = 'reshape' (works everywhere); the selftest renders the golden job with the engine stored in meta.json."""
import sys, json, subprocess, shutil
from pathlib import Path

args = [a for a in sys.argv[1:] if not a.startswith("--")]
mode = "reshape"
if "--arabic-mode" in sys.argv:
    mode = sys.argv[sys.argv.index("--arabic-mode") + 1]
    args = [a for a in args if a != mode]
root = Path(args[0]).resolve()
out = Path(args[1]).resolve() if len(args) > 1 else root / "selftest_golden_t4"
sys.path.insert(0, str(root)); sys.argv = ["montage.py", "--help"]
import mt.common, mt.fonts, mt.selftest, mt.templates          # noqa: E402,F401
mt.fonts.setup_arabic_mode(mode)
S = mt.selftest
font_src = next((p for p in (root / "selftest_golden" / "selftest_font.ttf", root / "selftest_golden_t2" / "selftest_font.ttf", out / "selftest_font.ttf") if p.is_file()), None)
if font_src is None:
    sys.exit("selftest_font.ttf (DejaVu Sans Bold) not found in selftest_golden/ or selftest_golden_t2/")
out.mkdir(parents=True, exist_ok=True)
A = out / "assets"
S._t4_golden_assets(A)
if font_src != out / "selftest_font.ttf":
    shutil.copy(font_src, out / "selftest_font.ttf")
font = (out / "selftest_font.ttf").as_posix()
for cv in ("reels", "youtube"):
    mp4 = out / f"t4_{cv}_golden.mp4"
    cfg = S._t4_golden_job(A, cv, mp4, font)
    jp = out / f"t4_{cv}_job.json"
    jp.write_text(json.dumps(cfg, ensure_ascii=False, indent=1), encoding="utf-8")
    r = subprocess.run([sys.executable, str(root / "montage.py"), "--job", str(jp), "--arabic-mode", mode], capture_output=True, text=True, encoding="utf-8", errors="replace")
    print(cv, (r.stdout[-300:] + r.stderr[-300:]).strip(), "rc", r.returncode)
    if r.returncode != 0 or not mp4.is_file():
        sys.exit(f"render of the {cv} golden job failed")
    for t in S.GOLDEN_TIMES:
        subprocess.check_call([mt.common.FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-ss", t, "-i", str(mp4), "-frames:v", "1", str(out / f"t4_{cv}_{t}.png")])
    # portable copy of the job: paths relative to the golden folder ({GOLDEN}/ is replaced by the selftest at run time)
    txt = json.dumps(cfg, ensure_ascii=False).replace(out.as_posix() + "/", "{GOLDEN}/")
    (out / f"t4_{cv}_job_portable.json").write_text(json.dumps(json.loads(txt), ensure_ascii=False, indent=1), encoding="utf-8")
(out / "meta.json").write_text(json.dumps({
    "arabic_mode": mt.fonts.ARABIC_MODE, "font": "selftest_font.ttf (DejaVu Sans Bold) for every text module",
    "note": "frames of a real --job render (3 s preview) of the Template 4 code: 1080x1920 + 1920x1080; 0.5 s = tech_overview scene + pill caption + HUD frame; "
            "1.5 s = name tag + logo tiles + image card + split screen + caption + frame; 2.5 s = b-roll takeover + tag + caption + frame",
    "times": [float(t) for t in S.GOLDEN_TIMES], "canvases": {"reels": [1080, 1920], "youtube": [1920, 1080]}}, indent=1), encoding="utf-8")
print("ok", sorted(p.name for p in out.iterdir()))