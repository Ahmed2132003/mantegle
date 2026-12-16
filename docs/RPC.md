# Mantegle RPC sidecar - protocol_version 1

`python montage.py --serve` starts a persistent process. One JSON object per line (UTF-8, `\n`) on stdin; stdout carries
protocol lines only (everything else goes to stderr). EOF on stdin = shutdown: queued jobs are cancelled, the active job is
cancelled and awaited, exit code 0.

## Messages
- Request: `{"id": 1, "method": "hello", "params": {}}` (`id` = string or integer, required; `params` optional object).
- Success: `{"id": 1, "result": ...}`. Failure: `{"id": 1, "error": {"code", "message", "details"}}`.
- Event (async, never has `id`): `{"event": "progress|log|warning|error|done|state", "jobId": "j1", ...}`. Progress/log/warning/
  error/done carry the engine fields (`mt.engine.events`: pct, t_out, fps, eta, message, code, output, ts). `state` is
  `{"state": "running|done|error|cancelled"}` and is always the LAST event of a job.
- Media progress event (additive, protocol_version stays 1): while `make_proxy`, `thumbnails` or `waveform` run, the sidecar emits
  `{"event": "progress", "requestId": 7, "method": "make_proxy", "pct": 41.2, "progressId": "pg3"}` (no `jobId`). `requestId` is the
  `id` of the request, `pct` is 0..100, and `progressId` echoes the optional string param `progressId` (omitted when none was sent),
  so a client that does not choose request ids can match events to its calls. The response is unchanged and always follows the
  last progress event; a cached result produces no events.
- Protocol errors: `PARSE_ERROR` (id null), `INVALID_REQUEST`, `INVALID_PARAMS`, `METHOD_NOT_FOUND`, `DUPLICATE_ID` (same id still
  in flight), `INVALID_ARGUMENT`, `INTERNAL` (details.traceback is a string inside the JSON). Engine errors keep their `EngineError.code`.

## Methods
| method | params | result |
|---|---|---|
| hello | - | `{name, version, protocol_version, capabilities, methods, ffmpeg}` |
| probe_stabilisation | none | `{available, reason}`; reason is `filters_missing`, `ffmpeg_missing`, or `null` when supported |
| list_templates | `include_saved?` | `{templates: [...]}` |
| get_manifest | `template_id` | manifest dict |
| get_schema | `template_id?` (int, `"job"`, `"saved_template"`) | `{template_id, schema}` |
| validate | `job` (object or path) | `{valid, issues: [...]}` |
| migrate_job | `job` (object) | `{job, from_version, to_version, migrated}` |
| probe | `path`, `cache_dir?` | `{w,h,fps,fps_num,fps_den,duration,audio}` |
| make_proxy | `src`, `height=540`, `cache_dir?`, `progressId?` | media service result |
| thumbnails | `src`, `n`, `height=90`, `cache_dir?`, `progressId?` | media service result |
| waveform | `src`, `buckets=800`, `cache_dir?`, `progressId?` | media service result |
| export_timeline | `job`, `cache_dir?` | timeline dict |
| render_still | `job`, `t`, `out_path`, `cache_dir?` | `{path}` |
| render_timeline_proxy | `job`, `previewId`, `progressId?`, `cache_dir?` | `{path,w,h,fps,duration,cached}` |
| render_preview | `job`, `t0`, `t1`, `scale`, `cache_dir?` | preview dict |
| render | `job` | `{jobId, state: "queued", position}` (answered before any event of that job) |
| cancel | `jobId` | `{jobId, state, cancelled}`; unknown job = `JOB_NOT_FOUND`; also accepts `req-<id>` of a running transcribe/download_model |
| suggest_cuts | `path`, `words?`, `params?`, `fillers?`, `cache_dir?` | cut suggestions dict |
| track_reframe | `path`, `sample_fps?`, `smooth?` | face-track dict (keyframes) |
| suggest_zoom | `words?`, `media?`, `strength?`, `audio?`, `duration?` | zoom suggestions (moments + keyframes) |
| suggest_broll | `words?`/`srt?`, `provider?`, `per_cue?` | b-roll suggestions per cue |
| download_broll | `candidate`, `cache_dir?` | `{file, record}` (downloads + attribution) |
| list_models | `cache_dir?` | `{models: [{name, size_mb, installed, path\|null}], models_dir, ai_installed}` |
| download_model | `model` (tiny\|base\|small\|medium), `cache_dir?` | `{model, path, size_mb, installed, already_installed}` |
| transcribe | `media`, `language=auto\|ar\|en`, `model=base`, `device=auto\|cpu\|cuda`, `word_timestamps=true`, `initial_prompt?`, `out_dir?`, `cache_dir?` | `{words_path, srt_path, language, duration, model, n_words}` |
| get_saved_template | `path` | `{template, manifest, issues}` |
| save_template | `name`, `template`, `overwrite?` | `{path, status, issues}` |
| list_fonts | - | `{fonts: [{name, file, path}]}` |
| list_presets | - | `{presets: [...], encoders, default_encoder}` (P21) |
| brand_read | `path` | `{brand, path}` (P52) |
| apply_brand | `job`, `brand` (object or path), `template_id?` | `{job, applied: [{token, path, value, scope}], skipped: [token], brand_path}` (P52) |
| packs_list | `dir` | `{dir, packs: [{folder, name, version, license, notes, styles: [{name, path}], fonts, images, error}]}` (P52) |
| packs_install | `path`, `into` | `{path, into, name, version, license, notes, styles, files}` (P52) |
| packs_export | `path`, `name`, `styles`, `license`, `version?`, `notes?`, `fonts?`, `images?` | `{path, document}` (P52) |
| packs_save_style | `pack_dir`, `style`, `name?`, `overwrite?` | `{path, status, issues}` (P52) |
| probe_encoders | `refresh?` | `{ffmpeg, platform, encoders: [...], usable, best, error}` (P21) |


`cache_dir` defaults to a temp folder created once per server and removed at shutdown. `render_still` without `cache_dir` is
uncached (old behaviour). `job` is a job object or a path to a `*_job.json`.

## Saved styles and fonts (added in P16, protocol_version stays 1)
Saved styles are the `templates/*.json` files that `mt.ask.maybe_save_template` writes and `list_templates(include_saved)` lists.
- `get_saved_template {path}`: `path` is the `path` of a saved `list_templates` entry. It must be an absolute `*.json` file directly
  inside the templates folder; anything else (other folders, `..`, symlinks that leave the folder, relative paths) is
  `INVALID_ARGUMENT`. Result `{template, manifest, issues}`: the parsed dict, `derive_saved_manifest(template)` and the
  `validate_saved_template` issues (all warnings). Errors: `TEMPLATE_NOT_FOUND`, `TEMPLATE_UNREADABLE` (I/O error, bad JSON, not an object).
- `save_template {name, template, overwrite?}`: writes `templates/<safe name>.json`. `safe name` is `name` with every character that is
  not a letter, digit, underscore, hyphen or space removed and the rest trimmed, or `template` when nothing is left (the rule of
  `maybe_save_template`). `name` must be a non-empty string and `template` an object (else `INVALID_ARGUMENT`). An existing file is
  refused with `TEMPLATE_EXISTS` (details `{path, name}`) unless `overwrite` is `true`. Schema findings never block the save: result
  `{path, status: "ok" | "warning" | "invalid", issues}`. I/O failures are `TEMPLATE_WRITE_FAILED`.
- `list_fonts`: `{fonts: [{name, file, path}]}` for the font files in the `fonts` folder (`mt.fonts.list_local_fonts`, same order);
  `name` is the file stem. System fonts are not listed; a font field also accepts a font name or a path.

## Brand kits and template packs (added in P52, protocol_version stays 1)
A brand kit is one JSON file (`format: "mtbrand"`, `format_version: 1`, `name`, `role`, `tagline`, `colours`, `fonts`, `logo`);
a pack is a zip with `pack.json` plus `styles/`, `fonts/` and `images/` (see `mt/engine/packs.py`). The desktop panels go
through these five methods; they never read the files themselves.
- `brand_read {path}`: `load_brand_kit(path)` -> `{brand, path}`. Errors carry the kit's own code: `BRAND_MISSING`,
  `BRAND_UNREADABLE`, `BRAND_WRONG_FORMAT`, `BRAND_VERSION`, `BRAND_NO_NAME`, `BRAND_BAD_COLOURS`, `BRAND_BAD_COLOUR`,
  `BRAND_BAD_FONTS`.
- `apply_brand {job, brand, template_id?}`: `brand` is a brand kit object or the path of one; `template_id` defaults to the job's
  own `template`. The manifest is the template's, so a token the template has no field for comes back in `skipped` instead of being
  written somewhere plausible. Result `{job, applied, skipped, brand_path}`; the caller's job is never edited. A job whose template has
  no manifest is `BRAND_NO_TEMPLATE` (`mt.engine.api.apply_brand`).
- `packs_list {dir}`: reads `<dir>/<pack>/pack.json` for every sub-folder and returns name, version, licence, notes and the names of
  its styles, fonts and images. A folder without `pack.json` is skipped; an unreadable one comes back with `error` set and is not
  dropped. Nothing is extracted.
- `packs_install {path, into}`: validates the pack (format, version, licence, every member under `styles/`, `fonts/`, `images/`, every
  promised file present) and only then writes the whole pack into `into` - including `pack.json`, so the installed folder reads back
  through `packs_list`. A refused pack writes nothing. Errors: `PACK_MISSING`, `PACK_UNREADABLE`, `PACK_NO_DOCUMENT`,
  `PACK_BAD_DOCUMENT`, `PACK_WRONG_FORMAT`, `PACK_VERSION`, `PACK_NO_LICENSE`, `PACK_BAD_PATH`, `PACK_MISSING_FILE`.
- `packs_save_style {pack_dir, style, name?, overwrite?}`: copies one installed style into the gallery as
  `templates/<name>.json`, through the same write `save_template` uses (`TEMPLATE_EXISTS` unless `overwrite`). `style` is the
  `path` that `packs_list` returned and must resolve to a `*.json` file directly inside `<pack_dir>/styles`; anything else is
  `INVALID_ARGUMENT`, a missing file `PACK_MISSING_FILE`.
- `packs_export {path, name, styles, license, version?, notes?, fonts?, images?}`: `styles` are the `path`s of saved-style files
  (the same `INVALID_ARGUMENT` rule as `get_saved_template`); `license` must be a non-empty string and at least one style is required
  (`PACK_NO_LICENSE`, `PACK_NO_STYLES`). Returns `{path, document}` with the manifest that was written.

## B-roll suggestions (added in P35, protocol_version stays 1)
`suggest_broll {words?|srt?, provider?, per_cue?}` turns the transcript into cues (a pause or a sentence end closes a cue),
extracts scored keywords per cue (Arabic and English stopword lists, unigrams and adjacent bigrams, deterministic) and asks a
provider for candidates: `{version, cues, suggestions: [{start, end, query, candidates}]}`.
- `provider` is `{kind: "local", root, tags?}` (file names plus an optional tags.json, no network) or
  `{kind: "pexels", key_file?, min_interval?}`. The Pexels key is NEVER in the repo: `key_file` points outside it, or set
  PEXELS_API_KEY. Responses are cached under `<cache_dir>/broll_cache/` for a day and calls are spaced by `min_interval`.
- A candidate is `{id, thumb, preview_url, license, duration, source, credit}`; the license and the credit are required and
  travel with it everywhere. A candidate without a license is refused (`NO_LICENSE`).
- `download_broll {candidate, cache_dir?}` saves the file under `<cache_dir>/broll/` and appends `{file, id, source, license,
  credit, url, downloaded_at}` to `<cache_dir>/broll/attribution.json`, keyed by id so a repeat download does not duplicate
  the record. That file is the attribution record a published clip needs.

## Punch-in zoom suggestions (added in P32, protocol_version stays 1)
`suggest_zoom {words?, media?, strength?, audio?, duration?}` returns `{version, strength, preset, moments, keyframes}`.
`words` is a words.json object or its path (the P24 transcript), `media` enables the audio signal, `strength` is `subtle`
(1.08), `normal` (1.15) or `punchy` (1.25), `audio` (default true) runs one ffmpeg astats pass, and `duration` clips the
ramps to the clip.
- Emphasis moments come from three signals: keyword hits in the transcript (`mt.ai.zoom.DEFAULT_KEYWORDS`, Arabic and
  English, replaceable through the module or by passing `keywords` to `emphasis_moments`), audio RMS peaks, and sentence
  starts (the first word, a word after . ! ? ؟ ، or a pause of 0.6 s). They are kept `min_gap` seconds apart (3.0 / 2.5 /
  2.0 by preset) in time order.
- `keyframes` is `[{t, zoom}]` with zoom >= 1.0: each moment ramps 1.0 -> preset zoom over `attack`, holds, then releases
  back to 1.0. Times are strictly increasing and rounded to 3 decimals, and a ramp that would overlap the previous one is
  skipped.
- Deterministic: no randomness anywhere, the sort is stable, so the same words and preset give byte-identical keyframes.
- To render it, merge the keyframes into a P31 reframe path: `mt.ai.zoom.merge_path_zoom(path, keyframes)` returns
  `[{t, cx, cy, scale, zoom}]`, which is `t4.reframe.path`; `mt/templates/t4/reframe.py` turns the zoom into one more
  piecewise-linear ffmpeg expression, so the punch-in needs no extra render pass.

## Auto-reframe track (added in P31, protocol_version stays 1)
`track_reframe {path, sample_fps?, smooth?}` samples the clip with one ffmpeg pass (`fps=sample_fps`, 480 px wide, at most
900 frames), detects a face per sample and returns `{version, media, w, h, duration, sample_fps, detector, samples, hits,
keyframes: [{t, cx, cy, scale}]}`. `cx` / `cy` are the face centre in 0..1 of the frame, `scale` its width as a fraction of
the frame width, `t` is SOURCE seconds. The path is smoothed with an EMA, a deadzone and a speed cap, and a miss holds the
last value.
- OpenCV is OPTIONAL: `detector` is `"opencv-haar"` when cv2 is installed, `"none"` otherwise, and with no detector every
  sample is a miss so the path stays at the centre (a static centre crop). `pip install opencv-python` enables tracking.
- `smooth` accepts `{ema, deadzone, max_speed, min_gap}`; junk values fall back to the defaults.
- The result drops straight into the job as `t4.reframe.path` (`{keyframes: [...]}`), which `mt/templates/t4/reframe.py`
  turns into one piecewise-linear ffmpeg expression per axis, decimated until it fits `max_expr_len` (4000 characters by
  default). With an EDL in the job the keyframe times are remapped to OUTPUT time first, so a cut clip keeps following the
  face.
- `mt.ai.reframe_track.aspect_crop(w, h, cx, cy, target=(9, 16))` is the 16:9 -> 9:16 helper: the largest crop of the target
  aspect centred on the tracked point and clamped inside the frame (1920x1080 -> 608x1080).

## Cut suggestions (added in P29, protocol_version stays 1)
- `suggest_cuts {path, words?, params?, fillers?, cache_dir?}`: one ffmpeg `silencedetect` pass over `path` (video or audio; nothing
  is written) plus, when `words` is given, filler-word matching on the P24 transcript. `words` is a words.json object or its path;
  `params` is a subset of `{silence_db: -35, min_silence: 0.45, pad: 0.08, min_keep: 0.30}`; `fillers` is a filler-list object or
  its path (default: the bundled `mt/ai/fillers.json`).
- Result: `{version: 1, media, duration, params, cuts: [{start, end, reason, confidence, detail}], silence: [...], filler: [...],
  summary: {cuts, removed, silence, filler, fillers}}`. Times are source seconds, rounded to 3 decimals; `reason` is `silence`,
  `filler` or `mixed`; `confidence` is 0..1. A cut list is a suggestion: the client decides what to accept and sends the accepted
  ranges to `mt.ai.cuts.apply_cuts(edl, accepted)`, which returns the `{"segments": [...]}` EDL with those ranges removed.
- Errors: `MEDIA_NOT_FOUND`, `FFMPEG_MISSING`, `SILENCE_FAILED`, `WORDS_NOT_FOUND` / `WORDS_INVALID`, `FILLERS_NOT_FOUND` /
  `FILLERS_INVALID`, and `BAD_ARGUMENT` for an unknown or out-of-range param. This method is slow (one ffmpeg pass).

## Lifecycle
`render_timeline_proxy` renders the whole composition to a low-res playback cache. It never writes the project output, and emits request-scoped `progress`. Cancel with `cancel` and `jobId: "preview-<previewId>"`.

Renders run one at a time on a single worker (FIFO). `render_still`/`render_preview` take the same engine lock, so they wait
for an active render; all other methods stay responsive. Cancelling a queued job emits `error{code:CANCELLED}` + `state cancelled`
and it never runs; cancelling the active job stops ffmpeg and ends with `error{code:CANCELLED}` + `state cancelled`.

## Example
```
-> {"id":1,"method":"hello"}
<- {"id":1,"result":{"protocol_version":1,...}}
-> {"id":2,"method":"render","params":{"job":"clip_job.json"}}
<- {"id":2,"result":{"jobId":"j1","state":"queued","position":0}}
<- {"event":"state","jobId":"j1","state":"running"}
<- {"event":"progress","jobId":"j1","type_":null,"pct":41.2,"t_out":3.1,"fps":24.8,"eta":4.4,"ts":1760000000.1}
<- {"event":"done","jobId":"j1","output":"out.mp4","ts":1760000005.0}
<- {"event":"state","jobId":"j1","state":"done"}
-> {"id":3,"method":"cancel","params":{"jobId":"j1"}}
<- {"id":3,"result":{"jobId":"j1","state":"done","cancelled":false}}
```
Adding a method: `from mt.rpc.server import register; register("name", fn(server, params), slow=False)`.

## Transcription (P24, optional `faster-whisper`)
`transcribe` and `download_model` are slow methods (own thread). They stream `log`/`progress` events with `jobId` = `req-<request id>`
(no `state` event; the result of the request is the end) and can be cancelled with `cancel {jobId: "req-<id>"}`. EOF cancels them.
- Models live in `<cache_dir>/models/<name>`. The default `cache_dir` is a temp folder removed at shutdown, so a client that wants
  to keep models MUST pass a persistent `cache_dir` to `list_models`, `download_model` and `transcribe`.
- `transcribe` never downloads: a missing model = `MODEL_NOT_INSTALLED` (call `download_model` first). No internet during a download
  = `OFFLINE`. Other codes: `AI_NOT_INSTALLED` (faster-whisper / huggingface_hub missing; `details.hint` = `pip install faster-whisper`),
  `BAD_ARGUMENT`, `MEDIA_NOT_FOUND`, `MEDIA_NO_AUDIO`, `MODEL_DOWNLOAD_FAILED`, `CANCELLED`. `list_models` works without faster-whisper.
- Audio is extracted with ffmpeg to 16 kHz mono wav (`<cache_dir>/asr`). `initial_prompt` biases the decoder toward domain terms.
- Outputs go to `out_dir` (default `<cache_dir>/transcripts/<key>`): `words.json` and `transcript.srt` (max 42 chars per line, max 2 lines,
  max 6 s per cue, words never split, text unchanged: Arabic stays in logical order and is shaped only when drawn).

words.json (version 1, consumed by P25):
```
{"version": 1, "language": "en", "duration": 12.48, "model": "base",
 "words": [{"start": 0.0, "end": 0.42, "text": "hello", "prob": 0.93}],
 "segments": [{"start": 0.0, "end": 1.9, "text": "hello world", "words": [0, 1]}]}
```
Times are seconds rounded to 3 decimals; `start` never decreases and `end >= start`; `prob` is a number 0..1 or null; `segments[].words`
are indices into `words` (empty when `word_timestamps` is false). `mt.ai.transcribe.validate_words_doc(doc)` lists schema problems.

## Desktop client (P13)
`desktop/src/main/SidecarManager.ts` owns the process (only the Electron main process spawns it); `desktop/src/main/rpc.ts`
is the typed client (types live in `desktop/src/shared/ipc.ts`, one entry per method of the table above).
- Startup: spawn, then `hello` must answer `protocol_version` == 1 before any other request; otherwise startup fails
  (`PROTOCOL_MISMATCH`) and the process is killed without restart.
- Framing: UTF-8 NDJSON, one message per line, any chunk boundaries; invalid lines are logged and skipped.
- Requests use integer ids, a per-request timeout (`TIMEOUT`), and all outstanding requests reject when the process exits.
  Responses with an unknown/late id are logged and ignored. Events (no `id`) go to subscribers filtered by event/jobId.
- Crash recovery: restart with exponential backoff (500 ms, x2, max 15 s), at most 5 restarts (the counter resets after
  10 s of stable uptime); an intentional stop (EOF on stdin, kill after 2 s) never restarts.
- stderr and manager messages go to a bounded log ring (500 entries). The renderer sees only `window.mantegle`
  (`rpc.invoke` over a fixed allowlist, `onEvent`, `onLog`, `getLogs`).

## migrate_job (P14, additive: protocol_version stays 1)
`migrate_job {job}` runs `mt.engine.schema.migrate` on a copy of the job object and answers
`{job, from_version, to_version, migrated}` (`migrated` = the version changed). A job already at the current
`schema_version` comes back as it is; a NEWER `schema_version` is never downgraded and comes back unchanged
(`from_version == to_version`). A non-object `job` is `INVALID_ARGUMENT`.
The desktop main process calls it when it opens an `.mtproj` whose job is older than the supported version. With the sidecar
not running, the project opens unchanged with the warning `JOB_MIGRATION_PENDING:<version>`.

## Export presets and hardware encoders (P21, additive: protocol_version stays 1)
- `list_presets` -> `{presets: [{name, width, height, fps, codec, bitrate, crf, audio_codec, audio_bitrate, audio_rate}], encoders, default_encoder: "cpu"}`.
  Names: `tiktok_reels_1080x1920`, `youtube_1080p`, `youtube_4k`, `shorts`, `custom` (legacy-equivalent defaults).
- `probe_encoders {refresh?}` (slow) -> `{ffmpeg, platform, encoders: [{name, advertised, usable, reason}], usable, best, error}`.
  `advertised` = listed by `ffmpeg -encoders`; `usable` = a real one-frame test encode succeeded. Candidates: `h264_nvenc`,
  `h264_qsv`, `h264_amf` (Windows/Linux), `h264_videotoolbox` (macOS). The result is cached per process; `refresh: true` re-probes.
  A missing ffmpeg or a failing `-encoders` gives `ffmpeg: false` / `error` and an empty `usable`, never an exception.
- `render` accepts optional `preset` (name above), `encoder`, `best_quality` (bool) and `export` (object overriding
  width, height, fps, codec, bitrate, crf, audio_codec, audio_bitrate, audio_rate; unset keys keep the preset / `custom` default).
  The same keys exist in a job as `export_preset`, `encoder`, `best_quality`, `export`. With none of them the ffmpeg command is unchanged.
- `encoder`: omitted or `cpu` = libx264; `auto`/`hardware` = first usable hardware encoder; or one of the four names. If the
  chosen hardware encoder is not usable, or fails while rendering, the render continues on libx264 (the reason is kept in the
  resolved `fallback`). Any other value = `EXPORT_UNSUPPORTED_ENCODER`; unknown preset = `EXPORT_UNKNOWN_PRESET`; bad
  `export` values = `EXPORT_INVALID_CONFIG`.
- CPU encoding keeps `-preset veryfast` (`ultrafast` for previews); `best_quality: true` uses `-preset slow`. A preset whose size
  differs from the canvas letterboxes the finished frame (no stretching); a preset fps is applied with the `fps` filter.
