# AI tools

Everything here runs on this machine. There is no service to sign into, and nothing leaves the computer.

## Models

Transcription and captions need a Whisper model. **Settings > Models folder** says where they live; the default is the app's own
folder. `list_models` reports what is installed, and `download_model` fetches one - that is the only download in this area, and it
happens because someone asked for it.

Sizes: tiny, base, small, medium. `base` is the sensible default for a laptop; `small` is noticeably better on Arabic and about
twice as slow.

## Transcript and captions

- `transcribe` reads a media file and writes `words.json` plus an `.srt`, with word timestamps.
- The transcript panel turns that into caption cues; the caption editor lets you fix a line and re-render.
- Silence and filler detection (`suggest_cuts`) proposes cuts; nothing is cut until you accept them.

## What each tool needs

| tool | needs | without it |
|------|-------|-----------|
| transcribe | a model, ffmpeg | `MODEL_NOT_INSTALLED`, and the panel says so |
| suggest_cuts | a transcript, ffmpeg for the audio peaks | works from the transcript alone, with less detail |
| suggest_broll | a transcript | nothing to suggest from |
| track_reframe | OpenCV (optional) | the face track is unavailable; the reframe controls stay manual |
| suggest_zoom | a transcript; audio peaks optional | works, with fewer emphasis moments |

## Arabic

Shaping is decided at startup (`mt.fonts.setup_arabic_mode`): with raqm the text is shaped properly, without it the engine falls
back to a basic layout and the first-run wizard says which one you got. Captions in Arabic are safer with `small` or better.
