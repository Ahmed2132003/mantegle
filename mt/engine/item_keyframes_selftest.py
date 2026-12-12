"""P44J: engine wiring checks for image layers and active-template cards."""
from fractions import Fraction
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

from PIL import Image
from mt import render as R
from mt import keyframes as K
from mt.common import FFMPEG
from mt.engine.schema import validate_job
from mt.engine.timeline import _item_record
from mt.fonts import default_font
from mt.templates.t1_tech import t1_build_items
from mt.templates.t2_lime import t2_card_items, t2_prepare_card_layers
from mt.templates.t3.dynamic import t3_card_items, t3_prepare_card_layers
from mt.templates.t4.cards import t4_cards_items
from mt.templates.t4.cards_video import t4_prepare_card_layers

TRACKS = [{"prop": "x", "points": [{"t": 0, "v": -100}, {"t": 1, "v": 0}]}]


class ItemKeyframesTests(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = work.name
        self.image = str(Path(self.work) / "purple.png")
        Image.new("RGB", (160, 100), (255, 0, 255)).save(self.image)
        self.base = {"canvas": [480, 720], "template_id": 4, "output": str(Path(self.work) / "out.mp4"),
                     "captions": [], "background": {"type": "color", "value": "#000000"},
                     "video_box": {"x": 0, "y": 0, "w": 480, "h": 720, "mode": "fill"}}

    @staticmethod
    def centroid(im):
        pixels = im.load()
        xs = [x for y in range(0, im.height, 2) for x in range(im.width)
              if pixels[x, y][0] > 210 and pixels[x, y][1] < 50 and pixels[x, y][2] > 210]
        return sum(xs) / len(xs)

    def test_image_layer_moves_in_still(self):
        cfg = dict(self.base, layers=[{"path": self.image, "pos": "center", "anim": "none", "keyframes": TRACKS}])
        centers = []
        for t in (0, 1):
            out = R.render_still(cfg, str(Path(self.work) / f"{t}.png"), t)
            with Image.open(out) as frame:
                centers.append(self.centroid(frame))
        self.assertAlmostEqual(centers[1] - centers[0], 100, delta=1.0)

    def test_split_hud_card_uses_original_clock_in_preview_record(self):
        cfg = dict(self.base, cards=[{"start": 0, "hold": 4, "slot": 2, "l1": "HUD", "font": default_font(), "keyframes": TRACKS}])
        items = t1_build_items(cfg, 5, [(1.5, 3)], None, None)
        self.assertGreater(len(items), 1)
        it = items[-1]
        self.assertGreater(it.start, 1)
        self.assertEqual(K.state_with_tracks(it, it.start, (1, 0, 0, 1, 0, None))[1], 0)
        self.assertEqual(_item_record(0, it, self.work)["keyframe_start"], 0)

    def card_cfg(self, kind, path):
        card = {"start": 0, "hold": 2, "anim": "none", "media": path, "keyframes": TRACKS}
        return dict(self.base, **{kind: {"cards": {"on": True, "cards": [card]} if kind == "t4" else [card]}})

    def test_image_card_tracks_survive_normalisation(self):
        for kind, build in (("t2", t2_card_items), ("t3", t3_card_items), ("t4", t4_cards_items)):
            with self.subTest(kind=kind):
                cfg = self.card_cfg(kind, self.image)
                self.assertEqual(validate_job(cfg), [])
                it = build(cfg, 2)[-1]
                self.assertEqual(_item_record(0, it, self.work)["keyframes"], K.clean_tracks(TRACKS))
                self.assertEqual(K.state_with_tracks(it, 0.5, (1, 0, 0, 1, 0, None))[1], -50)

    @unittest.skipUnless(FFMPEG and shutil.which(FFMPEG), "FFmpeg unavailable")
    def test_video_card_bakes_include_transform(self):
        video = str(Path(self.work) / "sample.mp4")
        subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-loop", "1", "-i", self.image, "-t", "2", "-r", "10",
                        "-pix_fmt", "yuv420p", video], check=True)
        info = {"duration": 2.0, "fps": Fraction(10)}
        for kind, prepare in (("t2", t2_prepare_card_layers), ("t3", t3_prepare_card_layers), ("t4", t4_prepare_card_layers)):
            with self.subTest(kind=kind):
                cfg = self.card_cfg(kind, video)
                layer, = prepare(cfg, info, self.work)
                self.assertEqual(layer["_xy"], [0, 0])
                centers = []
                for t in (0.5, 1.0):
                    png = str(Path(self.work) / f"{kind}-{t}.png")
                    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-ss", str(t), "-i", layer["path"],
                                    "-frames:v", "1", png], check=True)
                    with Image.open(png) as frame:
                        centers.append(self.centroid(frame))
                self.assertGreater(centers[1] - centers[0], 32)


    @unittest.skipUnless(FFMPEG and shutil.which(FFMPEG), "FFmpeg unavailable")
    def test_keyed_video_layer_moves_in_still_and_final_export(self):
        from mt.engine.timeline import export_timeline
        base = str(Path(self.work) / "main.mp4")
        video = str(Path(self.work) / "overlay.mp4")
        for color, size, path in (("red", "480x720", base), ("magenta", "160x100", video)):
            subprocess.run([FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", f"color={color}:s={size}:r=10:d=3",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", path], check=True)
        keyframes = [*TRACKS, {"prop": "scale", "points": [{"t": 0, "v": 0.3}]},
                     {"prop": "opacity", "points": [{"t": 0, "v": 0.9}]},
                     {"prop": "rotation", "points": [{"t": 0, "v": 20}]}]
        cfg = dict(self.base, video=base, video_layers=[{"path": video, "start": 0.5, "end": 2,
                   "area": "canvas", "mode": "fit", "fade": 0, "keyframes": keyframes}])
        self.assertEqual(validate_job(cfg), [])
        manifest = export_timeline(cfg, self.work)
        record, = manifest["video_overlays"]
        self.assertEqual(record["keyframe_start"], 0.5)
        self.assertEqual(record["keyframes"], K.clean_tracks(keyframes))
        R.render(cfg)
        centers = []
        for t in (0.6, 1.5):
            snap = str(Path(self.work) / f"overlay-{t}.png")
            R.render_still(cfg, snap, t)
            with Image.open(snap) as image:
                still_center = self.centroid(image)
            movie_center = self.centroid(R._frame_at(cfg["output"], t))
            self.assertAlmostEqual(still_center, movie_center, delta=2)
            centers.append(movie_center)
        self.assertAlmostEqual(centers[1] - centers[0], 90, delta=2)


    @unittest.skipUnless(FFMPEG and shutil.which(FFMPEG), "FFmpeg unavailable")
    def test_t3_side_video_layer_has_keyframes_in_bake_and_still_item(self):
        from mt.templates.t3.layout import t3_side_video_items, t3_side_video_prepare
        video = str(Path(self.work) / "side.mp4")
        subprocess.run([FFMPEG, "-y", "-v", "error", "-loop", "1", "-i", self.image, "-t", "1",
                        "-r", "10", "-pix_fmt", "yuv420p", video], check=True)
        layer = {"path": video, "start": 0.25, "end": 1.25, "place": "side", "anim": "none", "keyframes": TRACKS}
        cfg = dict(self.base, template_id=3, canvas=[1080, 1920], video_box={"x": 24, "y": 210, "w": 700, "h": 1000},
                   video_layers=[layer], _t3_side_vl=[layer])
        item, = t3_side_video_items(cfg, 2.0)
        self.assertEqual(item.tracks, K.clean_tracks(TRACKS))
        proxy, = t3_side_video_prepare(cfg, {"duration": 2, "fps": Fraction(10)}, self.work)
        self.assertEqual(proxy["_xy"], [0, 0])
        centers = [self.centroid(R._frame_at(proxy["path"], t)) for t in (0.1, 0.7)]
        self.assertAlmostEqual(centers[1] - centers[0], 60, delta=2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
