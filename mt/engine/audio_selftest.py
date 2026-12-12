"""mt.engine.audio_selftest - body of the P33 selftest (registered in mt/selftest.py): the graph snapshots, the off switch,
ducking on synthetic audio, loudnorm within tolerance, the presets, and an unchanged render when the chain is off.
`python -m mt.engine.audio_selftest` runs it alone."""
import hashlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def _ffmpeg():
    from mt.common import FFMPEG
    return FFMPEG


def _run(args):
    return subprocess.run([_ffmpeg(), "-v", "error", "-nostdin", "-y", *args],
                          capture_output=True, text=True, encoding="utf-8", errors="replace")


def _rms_db(path, start=0.0, end=None, band=None):
    """RMS level (dBFS) of a window, optionally inside a band-pass, from astats."""
    af = "atrim=%s:%s," % (start, "" if end is None else end)
    if band:
        af += "bandpass=f=%d:width_type=h:w=%d," % (band[0], band[1])
    af += "astats=metadata=1:reset=0"
    r = subprocess.run([_ffmpeg(), "-v", "info", "-nostdin", "-i", str(path), "-af", af, "-f", "null", "-"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.findall(r"RMS level dB:\s*(-?\d+(?:\.\d+)?)", (r.stderr or "") + (r.stdout or ""))
    return float(m[-1]) if m else None


def _lufs(path):
    r = subprocess.run([_ffmpeg(), "-v", "info", "-nostdin", "-i", str(path), "-af", "ebur128=framelog=quiet",
                        "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", (r.stderr or "") + (r.stdout or ""))
    return float(m[-1]) if m else None


def run_p33(rec, A=None, tmp=None):
    from mt import audio_graph as G

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P33-" + cid, bool(ok), detail)

    # ---- snapshots ---------------------------------------------------------------------------------------------------------
    FULL = {"audio": {"on": True, "music": {"path": "m.mp3"}, "denoise": {"on": True},
                      "sfx": {"dir": "sfx", "items": [{"t": 0.5, "file": "w.wav"}]}, "voice": {"preset": "podcast"}}}

    def snapshot_full():
        g = G.build_audio_graph(FULL, {"duration": 2.0}, voice="1:a:0", first_index=3, duration=2.0)
        want = ("[1:a:0],afftdn=nr=12,highpass=f=90,equalizer=f=200:t=q:w=1:g=-3,equalizer=f=2500:t=q:w=1:g=3,"
                "acompressor=threshold=0.089:ratio=3:attack=20:release=250[voice];"
                "[3:a]aresample=48000,volume=-18dB[bed0];"
                "[bed0][voice]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400[bed1];"
                "[4:a]aresample=48000,adelay=500|500,volume=-6dB[sfx0];"
                "[bed1][sfx0]amix=inputs=2:duration=first:dropout_transition=0[bedx];"
                "[voice][bedx]amix=inputs=2:duration=first:dropout_transition=0[mix];"
                "[mix]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]")
        return (g["filter"] == want and g["inputs"] == ["m.mp3", "sfx/w.wav"] and g["label"] == "[aout]",
                "filter snapshot %s" % ("matches" if g["filter"] == want else "CHANGED: " + g["filter"]))

    def snapshot_edl_voice():
        g = G.build_audio_graph({"audio": {"on": True}}, {"duration": 2.0}, voice="[ea]", duration=2.0)
        return (g["filter"] == "[ea]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]" and g["inputs"] == [],
                g["filter"])

    def snapshot_no_voice():
        g = G.build_audio_graph({"audio": {"on": True, "loudnorm": {"on": False}}}, {"duration": 2.0}, voice=None,
                                duration=2.0)
        return (g["filter"].startswith("anullsrc=r=48000:cl=stereo,atrim=0:2.000[voice];")
                and g["filter"].endswith("[aout]") and "loudnorm" not in g["filter"], g["filter"])

    # ---- off ---------------------------------------------------------------------------------------------------------------
    def off_is_none():
        cases = [None, {}, {"audio": None}, {"audio": {}}, {"audio": {"on": False}},
                 {"audio": {"on": "nope", "music": {"path": "m.mp3"}}}]
        return (all(G.build_audio_graph(c, {"duration": 2.0}) is None for c in cases), "%d cases" % len(cases))

    def cfg_normalises_junk():
        ac = G.audio_cfg({"on": True, "loudnorm": {"target_lufs": "junk", "lra": 999},
                          "music": {"gain_db": -1000, "ducking": {"ratio": 99}},
                          "voice": {"preset": "nonsense"}, "automation": [{"t": "x"}, {"t": 1, "gain_db": -3}]})
        return (ac["loudnorm"]["target_lufs"] == -14.0 and ac["loudnorm"]["lra"] == 50.0
                and ac["music"]["gain_db"] == -60.0 and ac["music"]["ducking"]["ratio"] == 20.0
                and ac["voice"]["preset"] == "off" and len(ac["automation"]) == 1,
                "target %s lra %s gain %s ratio %s preset %s auto %d"
                % (ac["loudnorm"]["target_lufs"], ac["loudnorm"]["lra"], ac["music"]["gain_db"],
                   ac["music"]["ducking"]["ratio"], ac["voice"]["preset"], len(ac["automation"])))

    # ---- ducking on synthetic audio ----------------------------------------------------------------------------------------
    def ducking_lowers_music():
        d = Path(tempfile.mkdtemp(prefix="p33_"))
        voice, music, out = d / "voice.wav", d / "music.wav", d / "ducked.wav"
        # voice: 300 Hz for the first second, then silence; music: a steady 1 kHz tone
        if _run(["-f", "lavfi", "-i", "sine=frequency=300:duration=2",
                 "-af", "volume=volume='if(lt(t,1),-6dB,-80dB)':eval=frame", str(voice)]).returncode != 0:
            return (False, "could not build the voice file")
        if _run(["-f", "lavfi", "-i", "sine=frequency=1000:duration=2", "-af", "volume=-12dB", str(music)]).returncode != 0:
            return (False, "could not build the music file")
        g = G.build_audio_graph({"audio": {"on": True, "loudnorm": {"on": False},
                                           "music": {"path": str(music), "gain_db": 0.0,
                                                     "ducking": {"on": True, "threshold": 0.02, "ratio": 8,
                                                                 "attack": 20, "release": 50}}}},
                                {"duration": 2.0}, voice="0:a:0", first_index=1, duration=2.0)
        r = _run(["-i", str(voice), "-i", str(music), "-filter_complex", g["filter"], "-map", g["label"], str(out)])
        if r.returncode != 0:
            return (False, "ffmpeg rejected the graph: " + (r.stderr or "")[-200:])
        under_voice = _rms_db(out, 0.2, 0.9, band=(1000, 200))
        music_only = _rms_db(out, 1.2, 1.9, band=(1000, 200))
        if under_voice is None or music_only is None:
            return (False, "could not measure the output")
        drop = music_only - under_voice
        return (drop >= 6.0, "1 kHz bed %.1f dB under the voice vs %.1f dB alone (drop %.1f dB)"
                % (under_voice, music_only, drop))

    def no_ducking_keeps_the_music():
        d = Path(tempfile.mkdtemp(prefix="p33b_"))
        voice, music, out = d / "voice.wav", d / "music.wav", d / "noduck.wav"
        _run(["-f", "lavfi", "-i", "sine=frequency=300:duration=2",
              "-af", "volume=volume='if(lt(t,1),-6dB,-80dB)':eval=frame", str(voice)])
        _run(["-f", "lavfi", "-i", "sine=frequency=1000:duration=2", "-af", "volume=-12dB", str(music)])
        g = G.build_audio_graph({"audio": {"on": True, "loudnorm": {"on": False},
                                           "music": {"path": str(music), "gain_db": 0.0,
                                                     "ducking": {"on": False}}}},
                                {"duration": 2.0}, voice="0:a:0", first_index=1, duration=2.0)
        r = _run(["-i", str(voice), "-i", str(music), "-filter_complex", g["filter"], "-map", g["label"], str(out)])
        if r.returncode != 0:
            return (False, "ffmpeg rejected the graph: " + (r.stderr or "")[-200:])
        a, b = _rms_db(out, 0.2, 0.9, band=(1000, 200)), _rms_db(out, 1.2, 1.9, band=(1000, 200))
        return (abs(a - b) <= 1.5, "bed %.1f dB under the voice vs %.1f dB alone (no ducking)" % (a, b))

    # ---- loudness ----------------------------------------------------------------------------------------------------------
    def loudnorm_tolerance():
        d = Path(tempfile.mkdtemp(prefix="p33c_"))
        quiet, out = d / "quiet.wav", d / "loud.wav"
        if _run(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-af", "volume=-30dB", str(quiet)]).returncode:
            return (False, "could not build the tone")
        g = G.build_audio_graph({"audio": {"on": True}}, {"duration": 3.0}, voice="0:a:0", duration=3.0)
        r = _run(["-i", str(quiet), "-filter_complex", g["filter"], "-map", g["label"], str(out)])
        if r.returncode != 0:
            return (False, "ffmpeg rejected loudnorm: " + (r.stderr or "")[-200:])
        got = _lufs(out)
        return (got is not None and abs(got - (-14.0)) <= 2.0, "integrated %.1f LUFS (target -14)" % (got or 0.0))

    def automation_expression():
        ac = G.audio_cfg({"on": True, "automation": [{"t": 0.0, "gain_db": 0.0}, {"t": 2.0, "gain_db": -6.0}]})
        expr = G.volume_expr(ac["automation"])
        return (expr is not None and expr.startswith("if(lt(t,2)") and "-6" in expr, str(expr))

    # ---- the render command is unchanged when the chain is off -------------------------------------------------------------
    def render_unchanged_when_off():
        from mt import selftest as S
        if A is None or tmp is None:
            return (True, "skipped (no assets)")
        outs = []
        for name, audio in (("off", {"audio": {"on": False}}), ("absent", None)):
            out = tmp / ("p33_%s.mp4" % name)
            cfg = S._st_job(A, 1, out)
            if audio is not None:
                cfg["audio"] = audio
            S.render(cfg)
            outs.append(hashlib.md5(out.read_bytes()).hexdigest() if out.is_file() else "missing")
        return (outs[0] == outs[1] and outs[0] != "missing", "md5 %s vs %s" % (outs[0][:12], outs[1][:12]))

    chk("SNAPSHOT-FULL", snapshot_full)
    chk("SNAPSHOT-EDL", snapshot_edl_voice)
    chk("SNAPSHOT-NO-VOICE", snapshot_no_voice)
    chk("OFF-NONE", off_is_none)
    chk("CFG-JUNK", cfg_normalises_junk)
    chk("DUCKING", ducking_lowers_music)
    chk("NO-DUCKING", no_ducking_keeps_the_music)
    chk("LOUDNORM", loudnorm_tolerance)
    chk("AUTOMATION", automation_expression)
    chk("RENDER-OFF", render_unchanged_when_off)


if __name__ == "__main__":
    rows = []
    run_p33(lambda name, ok, detail="": rows.append((name, ok, detail)))
    bad = 0
    for name, ok, detail in rows:
        print(("PASS " if ok else "FAIL ") + name + "  " + str(detail)[:220])
        bad += 0 if ok else 1
    sys.exit(1 if bad else 0)
