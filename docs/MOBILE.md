# The mobile app (P47)

`mobile/` is a Flutter app: sign in, see your projects, create one. Uploading and editing come in later parts; nothing here
talks to the engine directly, it all goes through the render server's API.

## Running it

The server has to be running (`cd server && python manage.py runserver 0.0.0.0:8000`), and the app needs to know where it is:

```bash
cd mobile
flutter pub get
# Android emulator: 10.0.2.2 is the host machine as the emulator sees it
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8000
# A real phone on the same Wi-Fi: the machine's LAN address, and the server must listen on 0.0.0.0
flutter run --dart-define=API_BASE_URL=http://192.168.1.20:8000
```

`API_BASE_URL` is read in `lib/core/api.dart` (`AppEnv`), so there is no host name baked into the code and no rebuild to point
the app somewhere else. The default is the emulator address.

Checks that must pass:

```bash
flutter analyze     # no issues
flutter test        # widget tests, no server needed
```

## Folder structure

```
lib/
  main.dart                     the app widget, the router, and runApp
  core/
    api.dart                    AppEnv, ApiException, ApiClient (dio), TokenStore
    strings.dart                Arabic and English strings + the localizations delegate
    theme.dart                  the dark theme
  features/
    auth/
      auth_controller.dart      the token lives here: login, register, sign out, expiry
      login_screen.dart         one form, two modes (sign in / sign up)
    projects/
      projects_screen.dart      the list, the empty state, the error state, "new project"
test/
  app_test.dart                 auth, project list, and both cold-start routes, against a fake client
```

The rule the structure follows: a screen never builds a URL, reads a token, or parses a response. It watches a provider and
calls a method on `ApiClient`; everything about the wire lives in `core/`.

## How the pieces fit

- **State**: Riverpod. `authControllerProvider` owns the token, `projectsProvider` is a `FutureProvider` that reloads on
  `ref.invalidate`. No `setState` for anything that outlives one screen.
- **Routing**: `go_router` with a `redirect` that reads the auth state, and a `refreshListenable` bridged from the provider, so
  a sign-out or an expired token moves the user to `/login` without any screen pushing a route.
- **The token**: kept in `shared_preferences` (`PrefsTokenStore`) and put on the client at cold start. A 401 from any call
  signs the user out with the server's message rather than showing a retry button that cannot work.
- **Errors**: `apiErrorFrom` turns a Dio failure into one readable sentence, including DRF's field errors
  (`{"size": ["a positive integer byte count is required"]}` becomes "… (size)").
- **Arabic and RTL**: the app opens in Arabic (`locale: Locale('ar')`), `supportedLocales` are ar and en, and the widget tree
  flips to RTL by itself. Strings live in `AppStrings` as two maps; that is deliberate for a handful of screens, and the point
  to move to `gen_l10n` is when the list outgrows a page.

## The typed client

`ApiClient` has one method per endpoint the app uses, taken from the server's OpenAPI document (`/api/schema/`):

| method | endpoint |
|---|---|
| `register(username, password, email)` | `POST /api/auth/register/` |
| `login(username, password)` | `POST /api/auth/login/` |
| `me()` | `GET /api/auth/me/` |
| `projects()` | `GET /api/projects/` |
| `createProject(name)` | `POST /api/projects/` |

Models (`Account`, `Project`) parse the fields the app uses and nothing else. Upload, jobs and assets are P48 and later; when
they land they add methods here, not a second client.

## What this part does not do

No upload, no editing, no offline cache, no push notifications. The project list is a plain read with pull-to-refresh, and
"new project" sends only a name (the job dict is the server's default until the editing parts arrive).

## Templates (P48B)

`lib/features/templates/` is everything that knows what a template asks for:

- `templates_service.dart` - the catalogue (`TemplateInfo`), the manifest model (`TemplateManifest`, `ManifestGroup`,
  `ManifestField`, `VisibleIf`), the check result (`CfgCheck`), the client (`HttpTemplateApi`), and the path helpers.
  `toCfg` turns form values into the cfg the server takes; `canvas` and `video` are passed in by the screen, because no
  manifest declares them.
- `manifest_form.dart` - `ManifestForm`, built from the manifest at runtime: one widget per field type, a group's gate
  switch, each field's `visibleIf`, and local validation. A `GlobalKey<ManifestFormState>` exposes `values` and
  `validate()`.
- `template_picker.dart` - `TemplatePicker`, the catalogue with coming-soon templates disabled.

The server checks the same cfg at `POST /api/templates/<id>/check/` and again on submit, so a field the form showed is a
field the server checks, and an error comes back with the field's own path.

## Preview and captions (P49B)

- `lib/features/preview/preview_service.dart` - `PreviewController` debounces a scrub, caches stills by (quarter second,
  cfg hash) in a bounded `StillCache`, shares one request between identical asks and drops a late answer that lost the race.
- `lib/features/preview/preview_screen.dart` - the scrubber, the frame, and a Play button for the proxy;
  `proxy_player.dart` plays it with `video_player`.
- `lib/features/captions/captions_service.dart` - `CaptionCue`, `HttpCaptionsApi`, and `CaptionJobPoller`: follow a
  transcription job, retry a poll that failed, stop on done/failed/canceled, `stop()`, and `maxPolls` as a backstop.
- `lib/features/captions/captions_screen.dart` - the cue list with editable lines, save, auto-captions with progress, and
  the style selector.

The app never invents template defaults: it sends the cfg it built from the manifest and shows the server's answer, which
is why a still that the engine refuses reads as the engine's own reason on screen.

## Render, queue and history (P50A)

- `lib/features/render/render_service.dart` - submit with a client key, follow to done, cancel, download.
- `lib/features/render/render_queue.dart` - the offline queue: saved before the network, drained on start, one job per
  client key, and a submitted item is reconciled with the server rather than resubmitted.
- `lib/features/history/` - the job list with state, progress, cancel and "run again" (which fetches the job's cfg and
  submits it under a fresh key).

The client key is the contract that makes all of it safe: the server answers a repeated key with the job it already has.

## Download, gallery, share, notification (P50B)

- `lib/features/render/download_service.dart` - `ResumableDownload` over a `DownloadTransport` (Range requests) and a
  `DownloadFile` (the partial file on disk): resumes from the file's length, retries, verifies the total.
- `lib/features/render/share_service.dart` - `ShareService` with the three plugin calls (gal, share_plus,
  flutter_local_notifications) behind an interface. **Unverified here: they need a real device.**
- `lib/features/render/render_result.dart` - the finished-render screen: download again, save to gallery, share.
