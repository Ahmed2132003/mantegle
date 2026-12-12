"""P44O: whole-timeline playback renders the composition, not the source."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from PIL import Image, ImageDraw
import os

from mt.engine import EngineError
from mt.engine.events import CancelToken
from mt.engine.composed_selftest import _video
from mt.engine.timeline import render_timeline_proxy
from mt.render import _frame_at, probe


class TimelineProxyTest(unittest.TestCase):
    def test_playback_matches_clips_audio_transition_and_video_overlay(self):
        with TemporaryDirectory(prefix="mantegle playback ") as root:
            p = Path(root)
            red, blue, green = (str(p / f"{c}.mp4") for c in ("red", "blue", "lime"))
            for path, colour in ((red, "red"), (blue, "blue"), (green, "lime")):
                self.assertTrue(_video(path, colour, dur=2))
            target = p / "do-not-overwrite.mp4"
            target.write_text("unchanged", encoding="utf-8")
            job = {"canvas": [540, 960], "template_id": 4, "output": str(target),
                   "video_box": {"x": 0, "y": 0, "w": 540, "h": 960, "mode": "fill"},
                   "background": {"type": "color", "value": "#000000"},
                   "timeline": {"version": 1, "tracks": [{"id": "video", "kind": "video", "clips": [
                       {"id": "a", "src": red, "in": 0, "out": 2, "start": 0,
                        "transitions": {"out": {"type": "fade", "duration": 1}}},
                       {"id": "b", "src": blue, "in": 0, "out": 2, "start": 2}]}]},
                   "video_layers": [{"path": green, "start": 3.25, "end": 3.7, "area": "canvas", "fade": 0}]}
            cache = str(p / "cache")
            events = []
            first = render_timeline_proxy(job, cache, on_event=events.append)
            self.assertFalse(first["cached"])
            self.assertTrue(render_timeline_proxy(job, cache)["cached"])
            self.assertTrue(any(e["type"] == "progress" for e in events))
            self.assertEqual(first["duration"], 3)
            self.assertLessEqual(max(first["w"], first["h"]), 640)
            self.assertTrue(probe(first["path"])["audio"])
            frames = [_frame_at(first["path"], t) for t in (.5, 1.5, 2.1, 2.4)]
            proof = os.environ.get("MANTEGLE_PREVIEW_PROOF")
            if proof:
                atlas = Image.new("RGB", (680, 310), "#232323")
                label = ImageDraw.Draw(atlas)
                for i, (frame, text) in enumerate(zip(frames, ("0.50s First clip", "1.50s Crossfade", "2.10s Next clip", "2.40s Video overlay"))):
                    atlas.paste(frame.resize((158, 278)), (i * 170 + 6, 29))
                    label.text((i * 170 + 6, 9), text, fill="white")
                atlas.save(proof)
            pixels = [frame.getpixel((160, 200)) for frame in frames]
            self.assertTrue(pixels[0][0] > 220 and pixels[0][2] < 40, pixels)
            self.assertTrue(80 < pixels[1][0] < 170 and 80 < pixels[1][2] < 170, pixels)
            self.assertTrue(pixels[2][0] < 40 and pixels[2][2] > 220, pixels)
            self.assertTrue(pixels[3][1] > 220, pixels)
            self.assertEqual(target.read_text(encoding="utf-8"), "unchanged")
            tok = CancelToken()
            tok.cancel()
            with self.assertRaises(EngineError) as error:
                render_timeline_proxy(job, cache, cancel=tok)
            self.assertEqual(error.exception.code, "CANCELLED")


if __name__ == "__main__":
    unittest.main(verbosity=2)
