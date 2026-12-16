# Mantegle quickstart

Mantegle turns a clip into a finished montage: it probes the media, builds a timeline, renders stills and previews, and exports
a video through ffmpeg. This page is the shortest path from nothing to a rendered file.

## 1. What has to be on the machine

- **ffmpeg and ffprobe** on `PATH` (or point at them in Settings).
- **Python 3.10+** for the engine (`mt/`), with `Pillow`.
- **Node 20+** for the desktop app (`desktop/`).
- Optional: **Flutter 3.24+** for the mobile app (`mobile/`), and **Django** for the server (`server/`).

Check the engine in one command:

```
python montage.py --selftest
```

Every line starts with `PASS` or `FAIL` and the last line is a total. A failure there is the first thing to fix.

## 2. Start the app

```
cd desktop
npm install          # once
npm run dev
```

The window opens with the media bin on the left, the preview in the middle, the inspector on the right, the timeline at the
bottom, and the panels underneath: cloud sync, brand kit, template packs, settings.

## 3. First run

The first time it opens, the **First run** wizard checks four things and says which are missing:

- **ffmpeg** - without it nothing renders. This one blocks.
- **Fonts** - Arabic and Latin text needs at least one font. This one blocks.
- **Arabic shaping (raqm)** - with it, Arabic text joins correctly; without it the app falls back and says so.
- **AI models** - needed for captions and transcription, downloadable later.

Press **Done, do not show this again** once you have read it; the settings file remembers.

## 4. Make something

1. **Add media** - drop files on the media bin or use its import button. Copy or link is your choice.
2. **Pick a template** - the gallery lists the built-in looks and any style you saved.
3. **Fill the form** - the inspector shows the fields the template actually has.
4. **Check the preview** - stills are rendered by the engine, so what you see is what ffmpeg will draw.
5. **Export** - the export dialog picks a preset, an encoder and a file name; the queue does the rest and survives a restart.

## 5. Make it yours

- **Brand kit**: name, role, tagline, three colours, two fonts, a logo. **Apply to project** puts them into whatever template is
  open and says exactly what landed: *Placed name on nameplate.name. This template has no field for accent, tagline.* The kit is
  saved with the project.
- **Template packs**: **Install pack...** unpacks a `.mtpack` into the project and lists its styles; **Add to my styles** puts
  one in your gallery; **Export my styles as a pack...** writes one and refuses without a licence.
- **Settings**: cache folder and ceiling (**Measure**, **Clear cache**), language, encoder, models folder, ffmpeg path.

## 6. When something goes wrong

- **Save diagnostics...** writes a text bundle: versions, settings with paths and secrets removed, and the engine log.
- A crash is written to `crash.log` in the app's data folder, with the same sanitiser.
- `docs/KNOWN-ISSUES.md` lists what is known to be rough.
