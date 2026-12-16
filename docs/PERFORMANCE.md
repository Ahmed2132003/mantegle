# Render performance

How fast this machine renders, measured rather than claimed. `tools/bench_render.py` renders the same short timeline once per
export preset and reports wall time, the realtime factor (seconds of video produced per second of work) and the output size.

## How to reproduce

```
python tools/bench_render.py --seconds 4
python tools/bench_render.py --seconds 10 --preset youtube_4k
python tools/bench_render.py --clip path\to\your.mp4      # your own media, same job
```

The clip is generated with ffmpeg (testsrc2 1280x720 at 30 fps plus a sine tone) unless `--clip` is given, so the numbers compare
across machines.

## Measured here

Sandbox, CPU only, no hardware encoder, 3 s clip, template 1, one video layer:

| preset | wall | realtime factor | output |
|--------|------|-----------------|--------|
| tiktok_reels_1080x1920 | 2.53 s | x1.19 | 0.64 MB |
| youtube_1080p | 2.53 s | x1.18 | 0.27 MB |
| shorts | 2.66 s | x1.13 | 0.72 MB |

Read that as: a minute of 1080p vertical video takes roughly 50 seconds here. A machine with a GPU encoder (`h264_nvenc`,
`h264_qsv`, `h264_videotoolbox`) will be several times faster; the export dialog picks the best available encoder unless you
choose one.

## What costs what

- **Decode and scale** dominate a single-source job. A 4K source into a 1080p canvas pays for the scale on every frame.
- **Stills and previews are cached** by content hash in the cache folder, so scrubbing the same timeline twice is cheap. The
  cache ceiling in Settings is what keeps that from growing without bound; **Clear cache** empties it.
- **Proxies** (`make_proxy`) trade disk for timeline smoothness: a 540p proxy makes scrubbing responsive on a slow machine and
  costs one decode pass up front.
- **4K export** is roughly four times the pixels of 1080p. Measure it on your machine before promising a delivery time.

## Numbers this page does not have

GPU encodes, 4K exports and long-form timelines were not measured here: this sandbox has no GPU and no display. Run the command
above on the release machine and put its table next to this one.
