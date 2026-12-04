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
- Protocol errors: `PARSE_ERROR` (id null), `INVALID_REQUEST`, `INVALID_PARAMS`, `METHOD_NOT_FOUND`, `DUPLICATE_ID` (same id still
  in flight), `INVALID_ARGUMENT`, `INTERNAL` (details.traceback is a string inside the JSON). Engine errors keep their `EngineError.code`.

## Methods
| method | params | result |
|---|---|---|
| hello | - | `{name, version, protocol_version, capabilities, methods, ffmpeg}` |
| list_templates | `include_saved?` | `{templates: [...]}` |
| get_manifest | `template_id` | manifest dict |
| get_schema | `template_id?` (int, `"job"`, `"saved_template"`) | `{template_id, schema}` |
| validate | `job` (object or path) | `{valid, issues: [...]}` |
| probe | `path`, `cache_dir?` | `{w,h,fps,fps_num,fps_den,duration,audio}` |
| make_proxy | `src`, `height=540`, `cache_dir?` | media service result |
| thumbnails | `src`, `n`, `height=90`, `cache_dir?` | media service result |
| waveform | `src`, `buckets=800`, `cache_dir?` | media service result |
| export_timeline | `job`, `cache_dir?` | timeline dict |
| render_still | `job`, `t`, `out_path`, `cache_dir?` | `{path}` |
| render_preview | `job`, `t0`, `t1`, `scale`, `cache_dir?` | preview dict |
| render | `job` | `{jobId, state: "queued", position}` (answered before any event of that job) |
| cancel | `jobId` | `{jobId, state, cancelled}`; unknown job = `JOB_NOT_FOUND`; also accepts `req-<id>` of a running transcribe/download_model |
| list_models | `cache_dir?` | `{models: [{name, size_mb, installed, path\|null}], models_dir, ai_installed}` |
| download_model | `model` (tiny\|base\|small\|medium), `cache_dir?` | `{model, path, size_mb, installed, already_installed}` |
| transcribe | `media`, `language=auto\|ar\|en`, `model=base`, `device=auto\|cpu\|cuda`, `word_timestamps=true`, `initial_prompt?`, `out_dir?`, `cache_dir?` | `{words_path, srt_path, language, duration, model, n_words}` |

`cache_dir` defaults to a temp folder created once per server and removed at shutdown. `render_still` without `cache_dir` is
uncached (old behaviour). `job` is a job object or a path to a `*_job.json`.

## Lifecycle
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
