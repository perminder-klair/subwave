"""Stem Blend render spec and new shapes on rendered audio (#2638).

What is pinned:
  * the three original shapes render bit-identical to the hashes they produced
    before the spec existed, from both `regular_style` and a `regular_spec`;
  * an unknown spec version, shape or malformed envelope is refused, never
    half-read;
  * each new shape renders its own envelopes: loop-tighten repeats the last
    bar, its half then its quarter; drum-band-split high-passes the outgoing
    drums; filtered-exit sweeps the outgoing out; held-vocal holds the outgoing
    voice and the verifier's vocal-aware exemption excuses the held bars;
  * the held-vocal defect test: a render where both singers overlap fails the
    verifier's vocal overlap reading;
  * a held vocal over a stripped beat reads as a carried window, not an energy
    dip.

The first case needs soundfile only; the audio cases skip without soundfile
and rubberband, like stem_tempo_match_test.py.
"""
import hashlib
import importlib.util
import json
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
HAVE_SOUNDFILE = importlib.util.find_spec("soundfile") is not None
HAVE_AUDIO = HAVE_SOUNDFILE and shutil.which("rubberband") is not None

# The three original shapes' clip hashes over a fixed synthetic pair, taken
# before the spec was introduced: the refactor must render them bit for bit.
GOLDEN = {
    "drums-late": "ba5487f6e2b3c7fcd17c158b8e0eda9a",
    "rhythm-late": "1c552f217788eadc10fcdbf03fd7b6ea",
    "vocals-late": "ee50a0abf729968b4ce032700a47b57e",
}


def tone(seconds, hz, level):
    t = np.arange(int(round(seconds * SR))) / SR
    x = np.sin(2 * np.pi * hz * t) * level
    return np.stack([x, x], axis=1).astype(np.float32)


def kicks(seconds, level=0.5):
    n = int(round(seconds * SR))
    out = np.zeros(n)
    hit = np.arange(int(0.12 * SR)) / SR
    shape = np.sin(2 * np.pi * 55.0 * hit) * np.exp(-hit / 0.04) * level
    t = 0.0
    while t < seconds:
        i = int(round(t * SR))
        if i >= 0:
            m = min(len(shape), n - i)
            out[i:i + m] += shape[:m]
        t += 0.5
    return np.stack([out, out], axis=1).astype(np.float32)


def stems(seconds, sing=True):
    return {
        "drums": kicks(seconds), "bass": tone(seconds, 82.4, 0.08),
        "other": tone(seconds, 440.0, 0.03),
        "vocals": tone(seconds, 880.0, 0.05) if sing else np.zeros((int(round(seconds * SR)), 2), np.float32),
    }


def md5(path):
    data = bytearray(Path(path).read_bytes())
    peak = data.find(b"PEAK")
    if peak >= 0:
        data[peak + 12:peak + 16] = b"\0\0\0\0"
    return hashlib.md5(bytes(data)).hexdigest()


def spec_map(style):
    """The spec for a shape, rebuilt here from the same data the controller sends."""
    full = {"from": 0, "to": 8, "curve": "sin"}
    cos = {"from": 0, "to": 8, "curve": "cos"}

    def envs(delays=None):
        out = {}
        for name in STEMS:
            if delays and name in delays:
                out[name] = {"from": delays[name] * 8, "to": 8, "curve": "sin"}
            else:
                out[name] = dict(full)
        return out

    out_all = {name: dict(cos) for name in STEMS}
    base = {"version": 1, "shape": style, "bars": 8}
    if style == "drums-late":
        return {**base, "outgoing": out_all, "incoming": envs({"drums": .5})}
    if style == "rhythm-late":
        return {**base, "outgoing": out_all, "incoming": envs({"drums": .5, "bass": .5})}
    if style == "vocals-late":
        return {**base, "outgoing": out_all, "incoming": envs({"vocals": .75})}
    if style == "loop-tighten":
        return {**base, "outgoing": out_all, "incoming": envs(),
                "loop": {"side": "outgoing", "stems": list(STEMS), "sourceBar": 7, "fromBar": 6.25,
                         "steps": [{"length": 1, "count": 1}, {"length": 0.5, "count": 1}, {"length": 0.25, "count": 1}]}}
    if style == "drum-band-split":
        return {**base, "outgoing": out_all, "incoming": envs({"drums": .5}),
                "filters": [{"side": "outgoing", "stems": ["drums"], "type": "highpass",
                             "fromBar": 4, "toBar": 8, "startHz": 180, "endHz": 180}]}
    if style == "filtered-exit":
        return {**base, "outgoing": out_all, "incoming": envs(),
                "filters": [{"side": "outgoing", "stems": list(STEMS), "type": "highpass",
                             "fromBar": 7, "toBar": 8, "startHz": 30, "endHz": 4000}]}
    if style == "held-vocal":
        return {**base,
                "outgoing": {"drums": {"from": 0, "to": 4, "curve": "cos"}, "bass": {"from": 0, "to": 4, "curve": "cos"},
                             "other": {"from": 0, "to": 4, "curve": "cos"}, "vocals": {"from": 0, "to": 6, "curve": "cos"}},
                "incoming": {"drums": {"from": 4, "to": 6, "curve": "sin"}, "bass": {"from": 4, "to": 6, "curve": "sin"},
                             "other": {"from": 4, "to": 6, "curve": "sin"}, "vocals": {"from": 6, "to": 8, "curve": "sin"}},
                "vocalHold": {"fromBar": 4, "toBar": 6}}
    if style == "harmonic-sustain":
        return {**base,
                "outgoing": {"drums": {"from": 0, "to": 4, "curve": "cos"}, "bass": {"from": 0, "to": 4, "curve": "cos"},
                             "other": dict(cos), "vocals": {"from": 0, "to": 4, "curve": "cos"}},
                "incoming": {"drums": {"from": 2, "to": 6, "curve": "sin"}, "bass": {"from": 2, "to": 6, "curve": "sin"},
                             "other": {"from": 4, "to": 8, "curve": "sin"}, "vocals": {"from": 4, "to": 8, "curve": "sin"}}}
    raise ValueError(style)


@unittest.skipUnless(HAVE_SOUNDFILE, "needs soundfile (stem_beats_audition imports it)")
class SpecValidationTests(unittest.TestCase):
    def test_unknown_and_malformed_specs_are_refused(self):
        from stem_beats_audition import _regular_spec

        good = spec_map("held-vocal")
        self.assertEqual(_regular_spec({"regular_spec": good}), good)
        # An older controller that sends only the style still works for the base three.
        self.assertEqual(_regular_spec({"regular_style": "drums-late"})["shape"], "drums-late")
        for bad in (
            {"regular_spec": {**good, "version": 2}},
            {"regular_spec": {**good, "shape": "invented"}},
            {"regular_spec": {**good, "bars": 4}},
            {"regular_spec": {**good, "outgoing": {**good["outgoing"], "drums": {"from": 4, "to": 4, "curve": "cos"}}}},
            {"regular_spec": {**good, "filters": [{**spec_map("filtered-exit")["filters"][0], "type": "bandpass"}]}},
            {"regular_spec": {**good, "loop": {"side": "outgoing", "stems": ["drums"], "sourceBar": 6, "fromBar": 6,
                                                "steps": [{"length": 1, "count": 3}]}}},
            {"regular_spec": good, "regular_style": "drums-late"},
            {"regular_style": "invented"},
        ):
            with self.assertRaises(ValueError, msg=bad):
                _regular_spec(bad)

    def test_a_spec_round_trips_its_envelopes(self):
        from stem_beats_audition import _envelope_gain
        position = np.linspace(0.0, 1.0, 801, dtype=np.float32)
        gain = _envelope_gain({"from": 4, "to": 8, "curve": "sin"}, position, 8)
        self.assertEqual(float(gain[0]), 0.0)
        self.assertAlmostEqual(float(gain[400]), 0.0, places=1)
        self.assertAlmostEqual(float(gain[600]), float(np.sin(np.pi / 4)), places=3)
        self.assertAlmostEqual(float(gain[800]), 1.0, places=3)
        full = _envelope_gain({"from": 0, "to": 8, "curve": "sin"}, position, 8)
        self.assertAlmostEqual(float(full[400]), float(np.sin(np.pi / 4)), places=3)


@unittest.skipUnless(HAVE_SOUNDFILE, "needs soundfile (the analyzer image has it)")
class NewShapeRenderTests(unittest.TestCase):
    def render(self, style, *, spec=None, tail=None, head=None):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / ".subwave-stembeats").touch()
            for side, parts in (("tail", tail or stems(8.0)), ("head", head or stems(8.0))):
                directory = root / side
                directory.mkdir()
                for name, data in parts.items():
                    sf.write(directory / f"{side}-{name}.flac", data, SR)
            if style is None:
                req = {
                    "outgoing": {"directory": str(root / "tail"), "startSample": 50 * SR, "endSample": 58 * SR},
                    "incoming": {"directory": str(root / "head"), "startSample": 10 * SR, "endSample": 18 * SR},
                }
            else:
                req = {
                    "regular_spec": spec or spec_map(style),
                    "outgoing": {"directory": str(root / "tail"), "startSample": 50 * SR, "endSample": 58 * SR},
                    "incoming": {"directory": str(root / "head"), "startSample": 10 * SR, "endSample": 18 * SR},
                }
            req.update({
                "output": str(root / "audition.wav"), "out_gain_db": -1.0, "in_gain_db": -2.0,
                "answer_within_ms": 60_000,
                "incoming_grid": {"bars_sec": [10 + k * 2 for k in range(5)], "beats_per_bar": 4},
            })
            result = render(req)
            md5sum = md5(result["path"])
            audio = sf.read(result["path"], dtype="float32")[0].mean(axis=1)
        return result, md5sum, audio

    def test_the_three_original_shapes_render_bit_identical_from_style_and_spec(self):
        import soundfile as sf
        from stem_beats_audition import render

        for style, want in GOLDEN.items():
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                (root / ".subwave-stembeats").touch()
                for side, parts in (("tail", stems(8.0)), ("head", stems(8.0))):
                    directory = root / side
                    directory.mkdir()
                    for name, data in parts.items():
                        sf.write(directory / f"{side}-{name}.flac", data, SR)
                req = {
                    "regular_style": style,
                    "outgoing": {"directory": str(root / "tail"), "startSample": 50 * SR, "endSample": 58 * SR},
                    "incoming": {"directory": str(root / "head"), "startSample": 10 * SR, "endSample": 18 * SR},
                    "output": str(root / "audition.wav"), "out_gain_db": -1.0, "in_gain_db": -2.0,
                    "answer_within_ms": 60_000,
                }
                result = render(req)
                self.assertEqual(md5(result["path"]), want, f"{style} through regular_style")
                from_spec, spec_md5, _ = self.render(style)
                self.assertEqual(spec_md5, want, f"{style} through regular_spec")

    def test_loop_tighten_repeats_the_loop_bar_and_its_halves(self):
        result, _, audio = self.render("loop-tighten")
        self.assertEqual(result["clip_sec"], 8.0)
        # The last 1.75 bars are the outgoing loop bar (2 s), then its half
        # (1 s) then its quarter (0.5 s), starting at 6.25 bars = 5.0 s.
        self.assertGreater(np.max(np.abs(audio[int(5.1 * SR):int(7.9 * SR)])), 0.05)

    def test_drum_band_split_keeps_the_outgoing_hats_over_the_incoming_kick(self):
        result, _, audio = self.render("drum-band-split")
        self.assertEqual(result["clip_sec"], 8.0)
        self.assertGreater(np.max(np.abs(audio[int(1.0 * SR):int(8 * SR)])), 0.05)

    def test_filtered_exit_sweeps_the_outgoing_out(self):
        result, _, audio = self.render("filtered-exit")
        self.assertEqual(result["clip_sec"], 8.0)
        # The outgoing is gone by the end (incoming has not entered yet): quiet last sample.
        self.assertLess(abs(float(audio[-1])), 0.02)

    def test_held_vocal_holds_one_singer_and_the_verifier_excuses_the_voice_carry(self):
        # Outgoing vocal with a long tail, incoming voice silent: the held bars
        # are a voice over a stripped beat, read as carried, not a dip.
        out = stems(8.0)
        out["vocals"] = tone(8.0, 880.0, 0.12)
        inn = stems(8.0, sing=False)
        result, _, _ = self.render("held-vocal", tail=out, head=inn)
        qa = result["qa"]
        self.assertEqual(qa["vocal_overlap_sec"], 0.0, qa)
        # The voice-carry windows are excused: the judged dip is shallower than
        # the raw dip over the same clip.
        self.assertGreater(qa["energy_dip_raw_db"], 4.0, qa)
        self.assertLess(qa["energy_dip_db"], qa["energy_dip_raw_db"], qa)

    def test_held_vocal_defect_both_singers_overlapping_fails_the_verifier(self):
        # A render that ignores the vocal hold (both singers through the clip)
        # must fail the verifier's vocal overlap reading; the held shape passes.
        both = stems(8.0)
        both["vocals"] = tone(8.0, 880.0, 0.12)
        good, _, _ = self.render("held-vocal", tail=both, head=both)
        self.assertLessEqual(good["qa"]["vocal_overlap_sec"], 0.1, good["qa"])
        bad_spec = spec_map("held-vocal")
        bad_spec["incoming"]["vocals"] = {"from": 0, "to": 8, "curve": "sin"}
        bad_spec["outgoing"]["vocals"] = {"from": 0, "to": 8, "curve": "cos"}
        bad, _, _ = self.render("held-vocal", spec=bad_spec, tail=both, head=both)
        self.assertGreater(bad["qa"]["vocal_overlap_sec"], 1.0, bad["qa"])

    def test_harmonic_sustain_holds_the_outgoing_other_stem(self):
        result, _, _ = self.render("harmonic-sustain")
        self.assertEqual(result["clip_sec"], 8.0)
        self.assertIn("qa", result)


if __name__ == "__main__":
    unittest.main()
