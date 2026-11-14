# T4_FINAL_NOTES.md - Template 4 "Overlay Studio" (registry id 5): closing notes

## What T4 is (one paragraph)
User video = base layer (`fill` or `fit` + backdrop) on 1080x1920 or 1920x1080; overlays: HUD frame, 3 caption styles (pill / glow / twoline),
name tags + corner list, logo tiles, image / video cards, scene engine (8 widgets, presets `web_dev`, `tech_overview`), split-screen
(+ reframe) and b-roll takeovers. 13-group interview, Enter-through = plain video. Full reference: `ARCHITECTURE.md` section 15.

## What this last step added (tests + docs only - no rendering code changed)
| Item | Where |
|---|---|
| 16 `T4-1 ...` selftest checks (normaliser, timing, question flow, 30 renders, 11 pixel/geometry checks, golden) | end of `mt/selftest.py` |
| `_st_frame_diffs(video, tmp, tag, golden=None, prefix="t1_")` - optional golden folder + prefix, T1 calls unchanged | `mt/selftest.py` |
| Golden tool | `tools/mt_make_golden_t4.py` |
| Golden data: 3 frames per canvas + job json + portable job + assets + font + meta | `selftest_golden_t4/` |
| Section 15 (modules, `cfg['t4']` keys, hooks, question flow, tests, golden) | `ARCHITECTURE.md` |

### The checks (all start with `T4-1`)
1. config normaliser - junk in -> defaults, idempotent, extras kept, canvas choice, 9 module normalisers x 9 junk inputs never raise
2. timing - 18 `t4_time` cases (start/hold/end/trigger/clamps/junk/NaN/inf, warnings counted) + `t4_stagger`
3. every module renders 1.5 s on both canvases - 15 modules x 2 = 30 renders; size, duration (+-0.3 s), one audio stream
4. pixel / geometry, one check per module: base fill/fit, frame, name tags (tag_a bottom-left, tag_b top-left), corner list, tiles, cards, scenes (safe zone clean), split (media colour on its side only), b-roll (>70 % media colour), 3 caption styles (lower part, centred, >=44 px margin, pill <= 84 % width, three different looks), reframe (ffmpeg expressions + visible rect, off/fit = none)
5. question flow - Enter-through = plain valid video; group 5 "y" -> frame on; both render 1.5 s; headers 1..13 in order; a guard stops a never-ending question loop after 200 prompts
6. golden - renders `t4_{reels,youtube}_job_portable.json` in a subprocess with `--arabic-mode` = the engine stored in `meta.json`, compares frames 0.5 / 1.5 / 2.5 s with `_st_frame_diffs` (< 1.0). SKIP only if the golden is `raqm` and the machine has no raqm.

Golden sanity: result 0.000 on the machine that made it; changing only the frame colour gives ~10.2 (so the check does bite).

## Result of `python montage.py --selftest` (this environment)
`127 ok/skipped, 2 failed`. All 16 T4 checks PASS (golden = 0.000 on all 6 frames).

### Failures (both exist on the untouched zip too - same two before any of my edits)
| Check | Result | Cause |
|---|---|---|
| 26 timing T1 vs T2 (5 s clip) | T1 5.9 s, T2 7.7 s, ratio 1.31x (limit 1.3x); the first baseline run gave 1.34x | Wall-clock ratio on a shared cloud container; it moves between runs and sits on the limit. No code cause found. |
| T3-6 AUTO layout 4 s render | frame height 1535 / **1177** / 1535, expected S0 1536, **S1 1254**, S0 | Pre-existing T3 issue: the strip-only render shrinks the frame to ~1177 (the S2 value 1180 that T3-7 expects), not to the S1 value. T4 does not touch T3. Not investigated further. |

### SKIPs (missing from the minimal zip, not failures)
`selftest_golden/` (T1 golden; also `selftest_font.ttf` for every `_st_font()`), so checks 4, 6, 23, 32, 36, 41 skip their golden half.

## Goldens T1 / T2 / T3 "must stay 0.000" - what could and could not be verified
- Only three existing files differ from the zip: `mt/selftest.py`, `ARCHITECTURE.md`, `mt/__init__.py` (see below). No render / template / caption file was touched, so T1-T3 output is unchanged **by construction**.
- T1 golden: folder not in the zip -> not measurable here. T3 golden: none exists in the zip; `mt_quick.py`, `mt_t3_quick.py`, `mt_t4_quick.py` are not in the zip either. **Run them on your full project and confirm 0.000.**
- T2 golden (`selftest_golden_t2/`): rendered here and compared = 3.54 / 5.01 / 1.65, NOT 0.000. The environment cannot reproduce it: no `fonts/` folder, no `arabic-reshaper` / `python-bidi` (no network, identity stubs used), and the golden job still points at an old absolute font path. Nothing in the selftest compares T2's golden, so it is not a regression of this step. Confirm on your machine with your real tool.

## Problems found in the zip
1. **`mt/__init__.py` is wrong**: it holds a stale copy of `mt/templates/t4/__init__.py` (6354 bytes) and makes `import mt.templates` crash (`mt.templates.t4.captions` -> circular import). I replaced it locally with a one-line docstring to be able to run. Check your real `mt/__init__.py` (it should be empty / a docstring); do NOT upload the one from the zip.
2. The zip uses backslash path separators (unzip warns; paths still extract).
3. `ARCHITECTURE.md` section 2 still says saved templates start at id 5 - T4 owns 5, so they start at 6 (stated in section 15; section 2 not edited).
4. `code_window` (scenes) draws its title-bar file name with `default_font()` and ignores the widget `font`; effect on the golden is ~0.07 mean diff on a machine with another default font (the gate is 1.0). Fix when convenient: pass the widget font.
5. `selftest_golden_t2/t2_job_portable.json` has an absolute font path from an old environment.

## Regenerating the T4 golden
`python tools/mt_make_golden_t4.py .` (from the project root; needs `selftest_golden/selftest_font.ttf` or `selftest_golden_t2/selftest_font.ttf`; add `--arabic-mode raqm` only if you want that engine). Do it only after a deliberate look change.
The tool also writes the two golden mp4s (~13 MB together, like T2); the selftest does not use them, so the delivered zip leaves them out (not needed in git).