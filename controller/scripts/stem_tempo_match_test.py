"""The New Style Stem Blend's tempo match on rendered audio
(`transitions.newStyleTempoMatch`, broadcast/stem-tempo-match.ts).

What is pinned:
  * two tracks 2% apart drift into a flam without the match (the defect), and
    stay together through the last bar with it, by the clip verifier's reading;
  * the clip opens with the outgoing audio untouched for the seam overlap, so
    the mixer's crossfade into it never combs;
  * a map that does not fit its windows is refused, never rendered.

Needs soundfile and the rubberband binary, which the analyzer images carry;
the audio cases skip without them, and the map case without soundfile.
"""
import importlib.util
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

SR = 44100
STEMS = ("drums", "bass", "other", "vocals")
BARS = 8
HAVE_SOUNDFILE = importlib.util.find_spec("soundfile") is not None
HAVE_AUDIO = HAVE_SOUNDFILE and shutil.which("rubberband") is not None


def stems(bpm, frames, root_hz):
    hit = np.arange(int(.15 * SR)) / SR
    kick = .5 * np.sin(2 * np.pi * 55 * hit) * np.exp(-hit / .04)
    drums = np.zeros(frames)
    for beat in range(BARS * 4):
        at = round(beat * 60 / bpm * SR)
        n = min(len(kick), frames - at)
        if n > 0:
            drums[at:at + n] += kick[:n]
    t = np.arange(frames) / SR
    parts = {"drums": drums, "bass": .08 * np.sin(2 * np.pi * root_hz * t),
             "other": .03 * np.sin(2 * np.pi * 440 * t), "vocals": np.zeros(frames)}
    return {name: np.stack([x, x], axis=1).astype(np.float32) for name, x in parts.items()}


def request(root, out_bpm, in_bpm, stretch):
    import soundfile as sf

    out_frames = round(BARS * 240 / out_bpm * SR)
    in_frames = round(BARS * 240 / in_bpm * SR)
    head_frames = in_frames if stretch else max(in_frames, out_frames)
    (root / ".subwave-stembeats").touch()
    sides = {"tail": stems(out_bpm, out_frames, 82.4), "head": stems(in_bpm, head_frames, 98)}
    for side, parts in sides.items():
        (root / side).mkdir()
        for name, data in parts.items():
            sf.write(root / side / f"{side}-{name}.flac", data, SR, subtype="PCM_24")
    req = {
        "regular_style": "drums-late",
        "outgoing": {"directory": str(root / "tail"), "startSample": 0, "endSample": out_frames},
        "incoming": {"directory": str(root / "head"), "startSample": 0, "endSample": head_frames},
        "incoming_grid": {"bars_sec": [k * 240 / in_bpm for k in range(BARS + 1)], "beats_per_bar": 4},
        "output": str(root / "audition.wav"),
        "answer_within_ms": 60_000,
    }
    if stretch:
        native = round(.35 * SR)
        req["stretch"] = [[native, native], [round(out_frames / BARS), round(in_frames / BARS)], [out_frames, in_frames]]
    return req, sides["tail"]


@unittest.skipUnless(HAVE_AUDIO, "needs soundfile and rubberband (the analyzer image has both)")
class TempoMatchRenderTests(unittest.TestCase):
    def render(self, out_bpm, in_bpm, stretch):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            req, tail = request(Path(folder), out_bpm, in_bpm, stretch)
            result = render(req)
            audio, _ = sf.read(result["path"], dtype="float32")
        return result, audio, tail

    def test_kicks_stay_together_only_with_the_match(self):
        unmatched, _, _ = self.render(122.4, 120, False)
        self.assertGreater(unmatched["qa"]["kick_drift_unmatched_segments"], 8, unmatched["qa"])
        self.assertGreater(abs(unmatched["qa"]["kick_drift_ms"]), 60)
        for out_bpm in (122.4, 117.6):
            result, audio, _ = self.render(out_bpm, 120, True)
            self.assertEqual(result["clip_sec"], 16)
            self.assertEqual(len(audio), 16 * SR)
            qa = result["qa"]
            self.assertEqual(qa["kick_drift_unmatched_segments"], 0, qa)
            self.assertLessEqual(abs(qa["kick_drift_median_ms"]), 3, qa)
            self.assertLess(abs(qa["kick_drift_ms"]), 20, qa)

    def test_the_opening_is_the_outgoing_track_itself(self):
        _, audio, tail = self.render(122.4, 120, True)
        # The drums arrive at half way here and the incoming parts swell from
        # nothing, so over the first 50 ms past the edge ramp the clip is the
        # outgoing track, to within what has faded in.
        span = slice(round(.01 * SR), round(.06 * SR))
        source = sum(tail[name] for name in STEMS)[span]
        self.assertLess(float(np.max(np.abs(audio[span] - source))), .003)


@unittest.skipUnless(HAVE_SOUNDFILE, "needs soundfile (stem_beats_audition imports it)")
class TempoMapTests(unittest.TestCase):
    def test_a_map_that_does_not_fit_is_refused(self):
        from stem_beats_audition import _stretch_points

        native, out, clip = round(.35 * SR), 16 * SR, round(16.3 * SR)
        good = [[native, native], [out // 8, clip // 8], [out, clip]]
        self.assertIsNone(_stretch_points({}, out, clip))
        self.assertEqual(_stretch_points({"stretch": good}, out, clip), good)
        for bad in (
            [], "x", [[native, native]],
            [[native, native + 1], *good[1:]],          # not native speed at the seam
            [[100, 100], *good[1:]],                    # shorter than the overlap
            good[:-1] + [[out, clip - 5]],              # another clip's length
            [good[0], [out // 8, clip // 16], good[2]],  # a lurch
            [good[0], [out // 8, float(clip // 8)], good[2]],
            [good[1], good[0], good[2]],
        ):
            with self.assertRaises(ValueError, msg=bad):
                _stretch_points({"stretch": bad}, out, clip)


if __name__ == "__main__":
    unittest.main()
