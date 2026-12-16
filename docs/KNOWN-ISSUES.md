# Known issues

Current as of this release. Each line says what is wrong, what it costs you, and what to do meanwhile.

## Golden suite

- **One golden check needs the recommended Arabic font.** `10 T2 stress (long/empty/Arabic/accent)` measures text boxes, and
  with a fallback font the Arabic headline's first line crosses the accent bar by more than 4 px. On a machine without
  `Cairo-Bold.ttf` (or `Tajawal-Bold.ttf` / `IBMPlexSansArabic-Bold.ttf`) in `fonts/`, that check fails and the suite reads
  526 ok / 1 failed. The run now prints a banner saying so at the top. It is an environment requirement, not a product bug.

## Desktop

- **The Electron window itself is unverified by the automated suite.** The renderer and main process are covered by 637 tests in
  jsdom and node, but jsdom has no layout engine and there is no display in the build sandbox, so nobody has measured the real
  window's pixels in an automated run. Check the layout on your own screen at 1024, 1280 and 1440 wide.
- **Native dialogs are only exercised by hand.** The folder picker, the media import dialog, the diagnostics save dialog and the
  save/open project dialogs all live in the main process and cannot run headless.
- **The auto-updater has never checked a real feed.** `electron-updater` is installed and wired, but a check needs a published
  feed; with the default empty feed nothing runs, which is the intended state.
- **Cloud sync needs a server and a token.** Without `MANTEGLE_CLOUD_URL` and `MANTEGLE_CLOUD_TOKEN` the panel says so; the
  conflict path (keep mine as a copy / open the server copy) is exercised by tests against a fake server, not a real one.

## Engine

- **Template id 4 is "Custom" and has no manifest.** Anything that needs a manifest - brand kits, for instance - answers
  `MANIFEST_UNKNOWN_TEMPLATE` for it. That is intended, and it is in the E2E matrix so it cannot drift silently.
- **`canvas` and `video` are required by the engine but declared by no manifest**, so a hand-written job must include both.
- **Brand application is best-effort by design.** A template with no field matching a token reports it as skipped rather than
  inventing a home for it. T4, for example, has no accent field, so a brand's accent does not reach it.
- **Arabic shaping depends on Pillow's raqm.** Without it the fallback layout is correct but the joins are not typographic; the
  first-run wizard reports which one is active.

## Mobile

- **96 tests pass and 10 are skipped** (`flutter test`). The skips are the platform-channel tests that need a device.
- **Gallery, share sheet and notification delivery are unverified here**: they need a device or emulator. Do not read a mocked
  channel in a test as evidence that the real one works.

## Server

- **The API is exercised by 114 tests and a smoke matrix**, not by a load test. Quotas, retries and the upload path were proven
  against the real server during development, but not under concurrency.
- **`DJANGO_ALLOWED_HOSTS` defaults to `127.0.0.1,localhost`.** A deployment that answers another host name must set it, and the
  API will otherwise answer 400 - which is what the E2E matrix tripped over before it was set.
