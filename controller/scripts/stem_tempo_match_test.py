"""The New Style Stem Blend's tempo match on rendered audio
(`transitions.newStyleTempoMatch`, broadcast/stem-tempo-match.ts).

What is pinned:
  * two tracks 2% apart drift into a flam without the match (the defect), and
    stay together through the last bar with it, by the clip verifier's reading;
  * the clip opens with the outgoing audio untouched for the seam overlap, so
    the mixer's crossfade into it never combs;
  * kicks that sit a steady amount off their beat grid are brought together, and
    kicks that say nothing clear move nothing;
  * the drums are stretched on their own, in the short window that keeps their
    attacks in place;
  * two singers who would clash are swapped at a breath, and singers who barely
    meet keep the plain crossfade;
  * the blend neither sags in the middle nor steps at its ends, however loud the
    two tracks are;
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
from unittest.mock import patch

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

SR = 44100
STEMS = ("drums", "bass", "other", "vocals")
BARS = 8
HAVE_SOUNDFILE = importlib.util.find_spec("soundfile") is not None
HAVE_AUDIO = HAVE_SOUNDFILE and shutil.which("rubberband") is not None


def kicks(bpm, frames, late=0.0, beats=range(BARS * 4)):
    """A kick on each of `beats`, `late` seconds after the beat, as mono."""
    hit = np.arange(int(.15 * SR)) / SR
    kick = .5 * np.sin(2 * np.pi * 55 * hit) * np.exp(-hit / .04)
    drums = np.zeros(frames)
    for beat in beats:
        at = round((beat * 60 / bpm + late) * SR)
        n = min(len(kick), frames - at)
        if at >= 0 and n > 0:
            drums[at:at + n] += kick[:n]
    return drums


def stems(bpm, frames, root_hz, late=0.0):
    drums = kicks(bpm, frames, late)
    t = np.arange(frames) / SR
    parts = {"drums": drums, "bass": .08 * np.sin(2 * np.pi * root_hz * t),
             "other": .03 * np.sin(2 * np.pi * 440 * t), "vocals": np.zeros(frames)}
    return {name: np.stack([x, x], axis=1).astype(np.float32) for name, x in parts.items()}


def request(root, out_bpm, in_bpm, stretch, late=0.0):
    import soundfile as sf

    out_frames = round(BARS * 240 / out_bpm * SR)
    in_frames = round(BARS * 240 / in_bpm * SR)
    head_frames = in_frames if stretch else max(in_frames, out_frames)
    (root / ".subwave-stembeats").touch()
    sides = {"tail": stems(out_bpm, out_frames, 82.4), "head": stems(in_bpm, head_frames, 98, late)}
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
    def render(self, out_bpm, in_bpm, stretch, late=0.0):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            req, tail = request(Path(folder), out_bpm, in_bpm, stretch, late)
            result = render(req)
            audio, _ = sf.read(result["path"], dtype="float32")
        return result, audio, tail

    def test_kicks_stay_together_only_with_the_match(self):
        unmatched, _, _ = self.render(122.4, 120, False)
        self.assertGreater(unmatched["qa"]["kick_drift_unmatched_segments"], 8, unmatched["qa"])
        self.assertGreater(abs(unmatched["qa"]["kick_drift_ms"]), 60)
        # 2% either way, then the widest the controller sends (6%).
        for out_bpm in (122.4, 117.6, 127.2, 113.3):
            result, audio, _ = self.render(out_bpm, 120, True)
            self.assertEqual(result["clip_sec"], 16)
            self.assertEqual(len(audio), 16 * SR)
            qa = result["qa"]
            self.assertEqual(qa["kick_drift_unmatched_segments"], 0, qa)
            self.assertLessEqual(abs(qa["kick_drift_median_ms"]), 3, qa)
            # The worst beat is the first after the native-speed opening, which
            # is off by the gap over those 0.35 s.
            self.assertLess(abs(qa["kick_drift_ms"]), max(20, 350 * abs(out_bpm / 120 - 1) + 4), qa)

    def test_kicks_off_their_grid_are_brought_together(self):
        for late in (.025, -.025):
            result, audio, _ = self.render(122.4, 120, True, late)
            self.assertAlmostEqual(result["kick_shift_ms"], late * 1000, delta=3)
            self.assertLessEqual(abs(result["qa"]["kick_drift_median_ms"]), 3, result["qa"])
            self.assertEqual(len(audio), 16 * SR)

    def test_drums_are_stretched_alone_in_the_short_window(self):
        import stem_beats_audition as audition

        seen = []
        real = audition._stretch

        def spy(parts, *args, short_window=False):
            seen.append((sorted(parts), short_window))
            return real(parts, *args, short_window=short_window)

        with patch.object(audition, "_stretch", spy):
            self.render(122.4, 120, True)
        self.assertEqual(seen, [(["drums"], True), (["bass", "other", "vocals"], False)])

    def test_the_opening_is_the_outgoing_track_itself(self):
        # With a shift too: only what follows the opening may move.
        _, audio, tail = self.render(122.4, 120, True, .025)
        # The drums arrive at half way here and the incoming parts swell from
        # nothing, so over the first 50 ms past the edge ramp the clip is the
        # outgoing track, to within what has faded in.
        span = slice(round(.01 * SR), round(.06 * SR))
        source = sum(tail[name] for name in STEMS)[span]
        self.assertLess(float(np.max(np.abs(audio[span] - source))), .003)


@unittest.skipUnless(HAVE_SOUNDFILE, "needs soundfile (stem_beats_audition imports it)")
class KickShiftTests(unittest.TestCase):
    """_kick_shift: which kicks are clear enough to act on."""

    def shift(self, late=.02, beats=range(BARS * 4), incoming=None, bars=True, metre=4):
        from stem_beats_audition import _kick_shift

        out, clip = round(BARS * 240 / 122.4 * SR), 16 * SR
        native = round(.35 * SR)
        points = [[native, native], [round(out / BARS), clip // BARS], [out, clip]]
        head = kicks(120, clip, late, beats) if incoming is None else incoming
        pair = [np.stack([x, x]).astype(np.float32) for x in (kicks(122.4, out), head)]
        return _kick_shift(*pair, points, clip, [k * 2 for k in range(BARS + 1)] if bars else None, metre) / SR * 1000

    def test_a_steady_gap_is_measured_with_its_sign(self):
        for ms in (-30, -12, 12, 30):
            self.assertAlmostEqual(self.shift(ms / 1000), ms, delta=2)

    def test_unclear_kicks_move_nothing(self):
        clip = 16 * SR
        self.assertEqual(self.shift(beats=(8, 12, 16)), 0, "too few kicks met")
        self.assertEqual(self.shift(.06), 0, "further than a grid's own error")
        scattered = sum(kicks(120, clip, ms / 1000, [beat])
                        for beat, ms in zip(range(4, 32), [-35, 30, 5, -20, 38, -8, 22] * 4))
        self.assertEqual(self.shift(incoming=scattered), 0, "kicks that disagree")
        self.assertEqual(self.shift(incoming=np.zeros(clip)), 0, "no kicks")
        self.assertEqual(self.shift(bars=False), 0, "no grid")
        self.assertEqual(self.shift(metre=None), 0, "no metre")


@unittest.skipUnless(HAVE_SOUNDFILE, "needs soundfile (stem_beats_audition imports it)")
class HeldLevelTests(unittest.TestCase):
    def loudness(self, audio, at):
        part = audio[:, round((at - 1.5) * SR):round((at + 1.5) * SR)]
        return 10 * np.log10(np.mean(part ** 2))

    def noise(self, shape, level=.1, seconds=20):
        t = np.arange(seconds * SR) / SR
        x = np.random.default_rng(1).uniform(-1, 1, (2, len(t))) * level * shape(t)
        return x.astype(np.float32)

    def test_a_sag_is_lifted_and_the_ends_are_left_alone(self):
        from stem_beats_audition import _held_level

        # 5 dB down for the middle six seconds.
        mix = self.noise(lambda t: np.where((t > 7) & (t < 13), .56, 1))
        gain = _held_level(mix)
        held = mix * gain
        self.assertGreater(self.loudness(held, 10), self.loudness(mix, 2) - 1.6)
        self.assertLess(self.loudness(held, 10), self.loudness(mix, 2) + .1)
        self.assertEqual((float(gain[0]), float(gain[-1])), (1, 1))
        # A slow ride: never more than half a dB in 50 ms.
        steps = 20 * np.log10(gain[::round(.05 * SR)])
        self.assertLess(float(np.max(np.abs(np.diff(steps)))), .5)

    def test_a_steady_clip_or_a_steady_change_is_left_alone(self):
        from stem_beats_audition import _held_level

        for shape in (np.ones_like, lambda t: 10 ** (-t / 20 * 6 / 20)):
            self.assertLess(float(np.max(np.abs(20 * np.log10(_held_level(self.noise(shape)))))), .3)

    def test_a_loud_middle_is_turned_down_there_and_not_at_the_seams(self):
        from stem_beats_audition import _held_level

        mix = self.noise(lambda t: np.where((t > 7) & (t < 13), 1.6, 1), level=.8)
        gain = _held_level(mix)
        self.assertLessEqual(float(np.max(np.abs(mix * gain))), 10 ** (-1 / 20))
        self.assertEqual((float(gain[0]), float(gain[-1])), (1, 1))

    def test_a_lift_never_passes_the_ceiling(self):
        from stem_beats_audition import _held_level

        mix = self.noise(lambda t: np.where((t > 7) & (t < 13), .5, 1))
        mix[:, 10 * SR] = .85  # one sharp hit in the quiet part
        self.assertLessEqual(float(np.max(np.abs(mix * _held_level(mix)))), 10 ** (-1 / 20))


def sung(spans, frames, hz=300):
    """A voice over `spans` (start, end seconds), silent elsewhere, as mono."""
    voice = np.zeros(frames)
    for start, end in spans:
        a, b = round(start * SR), min(frames, round(end * SR))
        voice[a:b] = .1 * np.sin(2 * np.pi * hz * np.arange(b - a) / SR)
    return voice


@unittest.skipUnless(HAVE_AUDIO, "needs soundfile and rubberband (the analyzer image has both)")
class VocalSwapTests(unittest.TestCase):
    def render(self, out_spans, in_spans, style="drums-late", stretch=True):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            req, _ = request(root, 122.4 if stretch else 120, 120, stretch)
            req["regular_style"] = style
            for side, spans, spec in (("tail", out_spans, "outgoing"), ("head", in_spans, "incoming")):
                voice = sung(spans, req[spec]["endSample"], 300 if side == "tail" else 500)
                sf.write(root / side / f"{side}-vocals.flac", np.stack([voice, voice], axis=1), SR, subtype="PCM_24")
            result = render(req)
            audio, _ = sf.read(result["path"], dtype="float32")
        return result, audio.mean(axis=1)

    def level(self, audio, hz, start, end):
        part = audio[round(start * SR):round(end * SR)]
        t = np.arange(len(part)) / SR
        return abs(np.mean(part * np.exp(-2j * np.pi * hz * t))) * 2

    def test_a_clash_becomes_one_singer_at_a_time_swapped_at_a_breath(self):
        # Outgoing sings throughout bar a breath at 7.5-8.2 s (its own time, 2%
        # faster); incoming sings throughout with a breath at 7.9-8.3 s.
        for style in ("drums-late", "vocals-late"):
            result, audio = self.render([(0, 7.36), (8.05, 15.6)], [(0, 7.9), (8.3, 16)], style)
            self.assertTrue(7.4 < result["vocal_swap_sec"] < 8.4, result)
            self.assertLessEqual(result["qa"]["vocal_overlap_sec"], .1)
            self.assertGreater(self.level(audio, 300, 4, 6), 10 * self.level(audio, 500, 4, 6))
            self.assertGreater(self.level(audio, 500, 10, 12), 10 * self.level(audio, 300, 10, 12))
            self.assertGreater(self.level(audio, 500, 15, 15.9), .08, "the incoming singer closes the clip")

    def test_singers_who_barely_meet_keep_the_crossfade(self):
        for spans in (([(0, 6)], [(7, 16)]), ([(0, 16)], []), ([(0, 6.7)], [(6, 16)])):
            self.assertNotIn("vocal_swap_sec", self.render(*spans)[0], spans)

    def test_without_the_tempo_match_nothing_is_swapped(self):
        result, _ = self.render([(0, 16)], [(0, 16)], stretch=False)
        self.assertNotIn("vocal_swap_sec", result)
        self.assertGreater(result["qa"]["vocal_overlap_sec"], 5)

    def test_a_swap_that_fails_leaves_the_crossfade(self):
        import stem_beats_audition as audition

        with patch.object(audition, "_vocal_swap", side_effect=RuntimeError("x")):
            result, _ = self.render([(0, 16)], [(0, 16)])
        self.assertNotIn("vocal_swap_sec", result)
        self.assertEqual(result["clip_sec"], 16)


@unittest.skipUnless(HAVE_AUDIO, "needs soundfile and rubberband (the analyzer image has both)")
class BassSwapTests(unittest.TestCase):
    """120 BPM, so bar lines fall every 2 s and the middle one is at 8 s."""

    def render(self, out_spans, in_spans, style="drums-late", stretch=True, grid=True, in_level=1.0):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            req, _ = request(root, 122.4 if stretch else 120, 120, stretch)
            req["regular_style"] = style
            if not grid:
                del req["incoming_grid"]
            for side, spans, spec in (("tail", out_spans, "outgoing"), ("head", in_spans, "incoming")):
                line = sung(spans, req[spec]["endSample"], 80 if side == "tail" else 100)
                line = line * (in_level if side == "head" else 1)
                sf.write(root / side / f"{side}-bass.flac", np.stack([line, line], axis=1), SR, subtype="PCM_24")
            result = render(req)
            audio, _ = sf.read(result["path"], dtype="float32")
        return result, audio.mean(axis=1)

    level = VocalSwapTests.level

    def test_two_basslines_change_hands_on_the_middle_bar_line(self):
        for style in ("drums-late", "rhythm-late", "vocals-late"):
            result, audio = self.render([(0, 16)], [(0, 16)], style)
            self.assertEqual(result["bass_swap_sec"], 8, style)
            self.assertLessEqual(result["qa"]["bass_overlap_sec"], .2)
            self.assertGreater(self.level(audio, 80, 6, 7.8), 10 * self.level(audio, 100, 6, 7.8))
            # The incoming bass is whole on the first beat, not still fading in.
            self.assertGreater(self.level(audio, 100, 8, 8.2), .8 * self.level(audio, 100, 10, 12))
            self.assertGreater(self.level(audio, 100, 8.2, 10), 10 * self.level(audio, 80, 8.2, 10))

    def test_the_swap_waits_for_a_bassline_that_starts_late(self):
        # From 9.8 s, so the line at 10 s leaves no bar without a bass; 12 s
        # is the last one near the middle.
        self.assertEqual(self.render([(0, 16)], [(9.8, 16)])[0]["bass_swap_sec"], 10)
        self.assertEqual(self.render([(0, 16)], [(11.8, 16)])[0]["bass_swap_sec"], 12)
        # An outgoing bass that stops at 5.9 s (6 s in the clip) hands over there.
        self.assertEqual(self.render([(0, 5.9)], [(0, 16)])[0]["bass_swap_sec"], 6)

    def test_a_faint_incoming_bass_takes_over_late_or_not_at_all(self):
        both = ([(0, 16)], [(0, 16)])
        self.assertEqual(self.render(*both, in_level=.25)[0]["bass_swap_sec"], 12)
        self.assertNotIn("bass_swap_sec", self.render(*both, in_level=.02)[0])

    def test_basslines_that_barely_meet_keep_the_crossfade(self):
        for spans in (([(0, 6)], [(7, 16)]), ([(0, 16)], []), ([], [(0, 16)])):
            self.assertNotIn("bass_swap_sec", self.render(*spans)[0], spans)

    def test_no_match_no_grid_or_a_failure_keeps_the_crossfade(self):
        import stem_beats_audition as audition

        both = ([(0, 16)], [(0, 16)])
        for result in (self.render(*both, stretch=False)[0], self.render(*both, grid=False)[0]):
            self.assertNotIn("bass_swap_sec", result)
        with patch.object(audition, "_bass_swap", side_effect=RuntimeError("x")):
            result, _ = self.render(*both)
        self.assertNotIn("bass_swap_sec", result)
        self.assertEqual(result["clip_sec"], 16)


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
            [good[0], [round(out / 8 * 1.12), clip // 8], good[2]],  # bends too far
            good[:-1] + [[out, clip - 5]],              # another clip's length
            [good[0], [out // 8, clip // 16], good[2]],  # a lurch
            [good[0], [out // 8, float(clip // 8)], good[2]],
            [good[1], good[0], good[2]],
        ):
            with self.assertRaises(ValueError, msg=bad):
                _stretch_points({"stretch": bad}, out, clip)


if __name__ == "__main__":
    unittest.main()
