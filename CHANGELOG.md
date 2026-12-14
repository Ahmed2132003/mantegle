# Changelog

All notable changes to Mantegle. The engine, the desktop app, the mobile app and the server version together.

## [0.1.0] - unreleased

First complete pass over the product: the engine, a desktop editor, a mobile app and a server, built part by part with a
selftest for every behaviour change.

### Engine
- Job schema with versioned migration, manifests per template, and a golden selftest for every change (`python montage.py --selftest`).
- Timeline with tracks, transitions, keyframes, speed, proxy rendering and cached stills.
- Media: probe, proxies, thumbnails, waveforms, b-roll downloads with attribution.
- Captions: transcript, cues, SRT round trip, karaoke, Arabic shaping through raqm with a stated fallback.
- Export: presets, encoder probing with a CPU fallback, render queue events, cancellation.
- Brand kits: one JSON file applied through a template's own manifest, with everything it cannot place reported as skipped.
- Template packs: zip with a manifest and a licence, validated before anything is written (zip slip, missing licence, wrong
  format version, missing promised files).

### Desktop
- Project format (`.mtproj`) with recovery snapshots, autosave, media relink, and a recent-projects menu.
- Media bin, inspector with per-template forms, live preview, timeline editor, captions and transcript panels.
- Export dialog and a render queue that survives a restart.
- Cloud sync: push, open, upload as a new project, and a conflict that offers both ways out.
- Brand kit and template packs panels.
- Settings: paths, cache ceiling with measure and clear, language, encoder, telemetry (off), update feed (empty = off).
- First-run wizard: ffmpeg, fonts, raqm, models.
- Diagnostics bundle with a sanitiser that removes paths, the user name and secrets; crash records in `crash.log`.
- Auto-update through electron-updater, loaded only when a check is asked for.

### Mobile
- Gallery, project list, editor and share path for iOS and Android.
- An offline queue that survives being killed mid-queue, refuses the same render twice, and reconciles a server that changed
  while offline.

### Server
- Django API: accounts, projects with optimistic versions, assets, jobs with quotas, previews, catalog, health and readiness.
- Multipart import and export, package upload, and a schema published through drf-spectacular.

### Tooling
- `tools/e2e_matrix.py`: templates x canvases, brand application, pack round trip, server smoke, desktop suite, mobile suite.
- `tools/bench_render.py`: render speed against real time per preset.
- `tools/release.py`: the checks in `docs/RELEASE.md` that can be automated.

### Documentation
- `docs/QUICKSTART.en.md`, `docs/QUICKSTART.ar.md`, `docs/TEMPLATES.md`, `docs/AI-TOOLS.md`.
- `docs/PERFORMANCE.md`, `docs/RELEASE.md`, `docs/KNOWN-ISSUES.md`, `docs/BUILD-macos-linux.md`.
