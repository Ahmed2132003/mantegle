# Release checklist

Two kinds of step: the ones a script can do (`tools/release.py`) and the ones only a person can do. A release that nobody walked
is a claim, not a check, so this page keeps them apart.

## A. Automated - `python tools/release.py --check`

1. **Version consistency**: `desktop/package.json`, `mobile/pubspec.yaml` and the newest `CHANGELOG.md` entry agree.
2. **The docs this release promises exist**: quickstart (en + ar), templates, AI tools, performance, known issues, build notes,
   this checklist.
3. **The engine selftest passes**: `python montage.py --selftest`. The release machine must have the recommended
   Arabic font in `fonts/` - without it one golden check (the T2 stress one) fails by design, and the run prints a banner
   saying so.
4. **The E2E matrix passes** (`--with-matrix`): `python tools/e2e_matrix.py` - engine, server, desktop, mobile when Flutter exists.
5. **The working tree is clean** and the branch is a release branch.

`python tools/release.py --tag` then creates an annotated tag `v<version>` **locally**. Pushing the tag is a person's decision.

## B. By hand, on a clean machine

In the order that finds problems earliest.

1. **Fresh install** on a machine that never had Mantegle: no `node_modules`, no repo, no leftover settings folder.
2. **First launch**: the window opens and the **First run** wizard reports ffmpeg, fonts, raqm, models. With no ffmpeg it must
   block, not shrug.
3. **Open a project** made elsewhere: media resolves, or the relink prompt appears.
4. **Add media** through the real dialog, copy and link, and check both survive a restart.
5. **Every template**: fill its form and look at the preview. A field the template does not have must not appear.
6. **Apply a brand kit** to two templates and read the answer: what landed, what the template has no field for.
7. **Install a pack**, add one style to the gallery, export a pack - the export must refuse without a licence.
8. **Render a short export** to each supported preset. Watch the queue: pause, cancel, retry, restart the app mid-render.
9. **Cloud**: push a project, open it back, force a conflict (push from two copies) and take both ways out.
10. **Settings**: point ffmpeg at a copy elsewhere and confirm a render still works (the engine restarts with the new path);
    measure the cache, clear it, see the size go to zero.
11. **Diagnostics**: save a bundle and read it - no path, no user name, no token in it.
12. **Crash**: kill the engine process; `crash.log` gets a line and the app says what happened.
13. **Updates**: with the feed empty no request is made; with a real feed a check reports a version and downloads nothing.
14. **Sign and notarise** (macOS) or sign the packages (Windows), then repeat 1-3 with the signed build.
15. **Tag and publish**: push the tag, attach the installers, put the changelog entry in the release notes.

## C. What this run did and did not do

Ran here: everything in A, plus the engine matrix, the server smoke, the desktop suite, the Flutter suites, the benchmark and the
packaging proof from P51B.

Not run here: everything in B. This sandbox has no display, no clean Windows machine, no signing identity and no published update
feed. B is yours.
