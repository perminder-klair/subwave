"""The clip verifier wired into the two stem renders, log only (#2636 step 1,
#2640 step 5): Stem Blend and Stem Beats.

What is pinned:
  * each render returns a `qa` object beside its own fields, with the kick
    readings when the caller sends the metre and without them when it does not;
  * the kick drift reads B - A (incoming minus outgoing) end to end, the sign
    #2633's Hot Mix offset prints;
  * a verifier that is missing, raises or overruns leaves the render answering
    as before, without `qa`;
  * the clip bytes are identical with and without the verifier.

Each case renders through soundfile, which the analyzer images carry and a
bare host may not: there every case skips, never fails (npm test's
analyzer-python shim installs only NumPy).
"""
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

HAVE_SOUNDFILE = importlib.util.find_spec("soundfile") is not None
NEEDS_SOUNDFILE = "needs soundfile (the analyzer image has it)"

SR = 44100
BEAT = 0.5
BAR = 2.0
STEMS = ("drums", "bass", "other", "vocals")


def kicks(seconds, offset=0.0, level=0.5):
    """A 55 Hz kick on every beat, `offset` seconds late, as (n, 2)."""
    n = int(round(seconds * SR))
    out = np.zeros(n)
    hit = np.arange(int(0.12 * SR)) / SR
    shape = np.sin(2 * np.pi * 55.0 * hit) * np.exp(-hit / 0.04) * level
    t = offset
    while t < seconds:
        i = int(round(t * SR))
        if i >= 0:
            m = min(len(shape), n - i)
            out[i:i + m] += shape[:m]
        t += BEAT
    return np.stack([out, out], axis=1)


def tone(seconds, hz, level):
    t = np.arange(int(round(seconds * SR))) / SR
    x = np.sin(2 * np.pi * hz * t) * level
    return np.stack([x, x], axis=1)


def stems_for(seconds, kick_offset=0.0, vocal=True):
    return {
        "drums": kicks(seconds, kick_offset),
        "bass": tone(seconds, 82.4, 0.08),
        "other": tone(seconds, 440.0, 0.03),
        "vocals": tone(seconds, 880.0, 0.05) if vocal else np.zeros((int(round(seconds * SR)), 2)),
    }


def md5(path):
    """The file's md5 with a float WAV's PEAK timestamp zeroed: libsndfile
    stamps the write time there (version, then a 4-byte timestamp), so two
    identical renders a second apart differ in those four bytes and only
    there. Every other byte, header and samples, is compared."""
    data = bytearray(Path(path).read_bytes())
    peak = data.find(b"PEAK")
    if peak >= 0:
        data[peak + 12:peak + 16] = b"\0\0\0\0"
    return hashlib.md5(bytes(data)).hexdigest()


def without_verifier():
    """The verifier module unimportable, as on an image that predates it."""
    return patch.dict(sys.modules, {"clip_qa": None})


def verifier_raises():
    import clip_qa
    return patch.object(clip_qa, "measure_clip", side_effect=RuntimeError("boom"))


def workspace_with(root, out_stems, in_stems, edges=None):
    import soundfile as sf

    (root / ".subwave-stembeats").touch()
    for side, stems in (("tail", out_stems), ("head", in_stems)):
        directory = root / side
        directory.mkdir()
        for name, data in stems.items():
            sf.write(directory / f"{side}-{name}.flac", data.astype(np.float32), SR)
        if edges and side in edges:
            sf.write(directory / "original-edge.flac", edges[side].astype(np.float32), SR)


@unittest.skipUnless(HAVE_SOUNDFILE, NEEDS_SOUNDFILE)
class NewStyleRenderTests(unittest.TestCase):
    """stem_beats_audition._render_regular, New Style Stem Blend."""

    def render(self, root, name, grid=True, offset=0.0):
        from stem_beats_audition import render

        out = root / name
        out.mkdir()
        workspace_with(out, stems_for(8.0), stems_for(8.0, kick_offset=offset))
        req = {
            "regular_style": "drums-late",
            "outgoing": {"directory": str(out / "tail"), "startSample": 50 * SR, "endSample": 58 * SR},
            "incoming": {"directory": str(out / "head"), "startSample": 10 * SR, "endSample": 18 * SR},
            "output": str(out / "audition.wav"),
            "out_gain_db": -1.0, "in_gain_db": -2.0,
            "answer_within_ms": 60_000,
        }
        if grid:
            # Absolute in the incoming recording: the window starts at 10 s.
            req["incoming_grid"] = {"bars_sec": [10.0 + k * BAR for k in range(5)], "beats_per_bar": 4}
        return render(req)

    def test_qa_and_sign(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            result = self.render(root, "on")
            qa = result["qa"]
            for key in ("peak_dbfs", "limit_db", "kick_drift_median_ms", "vocal_overlap_sec",
                        "bass_overlap_sec", "energy_dip_db", "out_vocal_at_blend_start", "measure_ms"):
                self.assertIn(key, qa, sorted(qa))
            self.assertLessEqual(abs(qa["kick_drift_median_ms"]), 2.0, qa)
            # No audio outside the window: no level step, never a zero one.
            self.assertFalse([k for k in qa if k.startswith("level_step")], sorted(qa))
            self.assertNotIn("loop_duck_db", qa)
            late = self.render(root, "late", offset=0.030)["qa"]
            self.assertAlmostEqual(late["kick_drift_median_ms"], 30.0, delta=3.0)
            bare = self.render(root, "bare", grid=False)["qa"]
            self.assertFalse([k for k in bare if k.startswith("kick_drift")], sorted(bare))

    def test_bytes_identical_and_failures_answer_without_qa(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            measured = self.render(root, "m")
            with without_verifier():
                missing = self.render(root, "x")
            with verifier_raises():
                raised = self.render(root, "r")
            for result in (missing, raised):
                self.assertNotIn("qa", result)
                self.assertEqual(result["clip_sec"], measured["clip_sec"])
                self.assertEqual(md5(result["path"]), md5(measured["path"]))


@unittest.skipUnless(HAVE_SOUNDFILE, NEEDS_SOUNDFILE)
class StemBeatsRenderTests(unittest.TestCase):
    """stem_beats_audition.render, Stem Beats at native tempo (no Rubber Band)."""

    TIMING = dict(sampleRate=SR, clipFrames=10 * SR, incomingEntryFrame=2 * SR,
                  handoverFrame=6 * SR, outgoingEndFrame=6 * SR,
                  releaseStartFrame=6 * SR, releaseEndFrame=6 * SR,
                  incomingRate=1, incomingResumeSample=8 * SR, tempoPeriodSeconds=BEAT)

    def render(self, root, name, grid=True, offset=0.0, gains_db=(-1.0, -2.0), singers=2):
        from stem_beats_audition import render

        out = root / name
        out.mkdir()
        edges = {"tail": tone(0.55, 220.0, 0.05), "head": tone(4.0, 220.0, 0.05)}
        # The outgoing window starts on a downbeat 2 s before the incoming
        # enters (entry 2 s), so both grids land on the clip's 2 s bars.
        workspace_with(out, stems_for(6.0), stems_for(8.0, kick_offset=offset, vocal=singers == 2), edges)
        req = {
            "timing": dict(self.TIMING),
            "outgoing": {"directory": str(out / "tail"), "startSample": 0, "endSample": 6 * SR},
            "incoming": {"directory": str(out / "head"), "startSample": 0, "endSample": 8 * SR},
            "output": str(out / "audition.wav"),
            "mix_style": "long-blend",
            "out_gain_db": gains_db[0], "in_gain_db": gains_db[1],
            "answer_within_ms": 60_000,
        }
        if grid:
            req["incoming_grid"] = {"bars_sec": [k * BAR for k in range(5)], "beats_per_bar": 4}
        return render(req)

    def vocal_level(self, result, start, end):
        """How loud the 880 Hz both test singers hold is, over part of the clip."""
        import soundfile as sf

        audio = sf.read(result["path"], dtype="float64")[0].mean(axis=1)[round(start * SR):round(end * SR)]
        return float(np.abs(np.dot(audio, np.exp(-2j * np.pi * 880 * np.arange(len(audio)) / SR))) / len(audio) * 2)

    def test_two_singers_swap_once_and_never_overlap(self):
        # Both sing through the whole overlap, 2 to 6 s.
        with tempfile.TemporaryDirectory() as folder:
            result = self.render(Path(folder), "swap", gains_db=(0.0, 0.0))
            at = result["vocal_swap_sec"]
            self.assertTrue(2 < at < 6, at)
            self.assertLessEqual(result["qa"]["vocal_overlap_sec"], 0.1)
            for start, end in ((2.1, at - 0.35), (at + 0.15, 5.9)):
                if end - start > 0.2:
                    self.assertAlmostEqual(self.vocal_level(result, start, end), 0.05, delta=0.01)

    def test_a_lone_singer_or_a_failed_swap_leaves_the_mix_as_it_was(self):
        import stem_beats_audition as audition

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            lone = self.render(root, "lone", singers=1)
            with patch.object(audition, "_swap_for_clash", return_value=None):
                plain = self.render(root, "plain", singers=1)
            self.assertNotIn("vocal_swap_sec", lone)
            self.assertEqual(md5(lone["path"]), md5(plain["path"]))
            with patch.object(audition, "_swap_for_clash", side_effect=RuntimeError("x")):
                failed = self.render(root, "failed")
            self.assertNotIn("vocal_swap_sec", failed)
            self.assertGreater(failed["qa"]["vocal_overlap_sec"], 3)

    def handover(self, stops_at, resumes_at=None, entry=2.0, last_hit=False):
        """The handover of a song whose music stops, in an overlap to 26 s at half a second a beat."""
        from stem_beats_audition import _handover

        sound = tone(26.0, 220.0, 0.1).T.astype(np.float32)
        at = np.arange(sound.shape[1]) / SR
        gap = (at >= stops_at) & (at < (26.0 if resumes_at is None else resumes_at))
        if last_hit:
            gap &= ~((at >= 24.0) & (at < 24.3))
        sound = np.where(gap, sound * 0.02, sound)
        parts = {"bass": sound, "drums": sound * 0.5, "other": sound * 0.5, "vocals": sound * 0}
        timing = dict(handoverFrame=26 * SR, incomingEntryFrame=round(entry * SR), outgoingEndFrame=26 * SR,
                      tempoPeriodSeconds=0.5)
        return _handover(parts, timing)

    def test_the_handover_moves_to_the_bar_line_where_the_music_stops(self):
        self.assertEqual(self.handover(26.0), 26.0)   # it never stops
        self.assertEqual(self.handover(24.1), 26.0)   # a one-bar break is left alone
        self.assertEqual(self.handover(22.1), 22.0)
        self.assertEqual(self.handover(20.1), 20.0)
        self.assertEqual(self.handover(19.6), 20.0)   # the nearer line, not the one before
        self.assertEqual(self.handover(20.1, last_hit=True), 20.0)
        # A break the song comes back from is not its end.
        self.assertEqual(self.handover(12.0, resumes_at=15.0), 26.0)
        # Never before the incoming song has had four beats to come in over.
        self.assertEqual(self.handover(10.0, entry=15.0), 18.0)
        self.assertEqual(self.handover(10.0, entry=25.0), 26.0)

    def test_an_early_handover_is_answered_and_a_failed_one_keeps_the_plan(self):
        import stem_beats_audition as audition

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            plain = self.render(root, "plain")
            self.assertNotIn("handover_sec", plain)
            with patch.object(audition, "_handover", return_value=4.0):
                moved = self.render(root, "moved")
            self.assertEqual(moved["handover_sec"], 4.0)
            self.assertNotEqual(md5(moved["path"]), md5(plain["path"]))
            with patch.object(audition, "_handover", side_effect=RuntimeError("x")):
                failed = self.render(root, "failed")
            self.assertNotIn("handover_sec", failed)
            self.assertEqual(md5(failed["path"]), md5(plain["path"]))

    # Loud enough that the overlap goes over the -1.01 dBFS ceiling, so the
    # overlap fit cuts it.
    LOUD = (8.0, 8.0)

    def test_limit_db_is_the_deepest_overlap_cut(self):
        import soundfile as sf
        import stem_beats_audition

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            qa = self.render(root, "cut", gains_db=self.LOUD)["qa"]
            with patch.object(stem_beats_audition, "_fit_beats_peak", lambda audio, timing: audio):
                self.render(root, "unfit", gains_db=self.LOUD)
            fitted = sf.read(root / "cut" / "audition.wav", dtype="float64")[0]
            unfitted = sf.read(root / "unfit" / "audition.wav", dtype="float64")[0]
            entry, end = self.TIMING["incomingEntryFrame"], self.TIMING["outgoingEndFrame"]
            ceiling = 10 ** (-1.01 / 20)
            self.assertGreater(np.abs(unfitted[entry:end]).max(), ceiling)
            self.assertLessEqual(np.abs(fitted[entry:end]).max(), ceiling + 1e-6)
            before = np.abs(unfitted).max(axis=1)
            audible = before > 1e-4
            deepest = (np.abs(fitted).max(axis=1)[audible] / before[audible]).min()
            self.assertLess(qa["limit_db"], -0.5, qa)
            self.assertAlmostEqual(qa["limit_db"], 20 * np.log10(deepest), delta=0.011)
            # Only the overlap and its two-beat ramps were cut.
            span = round(2 * BEAT * SR)
            np.testing.assert_array_equal(fitted[:entry - span], unfitted[:entry - span])
            np.testing.assert_array_equal(fitted[end + span:], unfitted[end + span:])

    def test_cut_clip_bytes_identical_without_the_verifier(self):
        # One singer: the singer swap reads the verifier's own gate, so a pair
        # with two is not swapped at all on an image without the module.
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            measured = self.render(root, "m", gains_db=self.LOUD, singers=1)
            self.assertLess(measured["qa"]["limit_db"], -0.5, measured["qa"])
            with without_verifier():
                missing = self.render(root, "x", gains_db=self.LOUD, singers=1)
            with verifier_raises():
                raised = self.render(root, "r", gains_db=self.LOUD, singers=1)
            for result in (missing, raised):
                self.assertNotIn("qa", result)
                for clip in ("audition.wav", "lead.wav", "entry.wav"):
                    self.assertEqual(md5(Path(result["path"]).with_name(clip)),
                                     md5(Path(measured["path"]).with_name(clip)), clip)

    def test_qa_and_sign(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            qa = self.render(root, "on")["qa"]
            for key in ("peak_dbfs", "samples_over_full_scale", "limit_db", "kick_drift_median_ms",
                        "vocal_overlap_sec", "bass_overlap_sec", "energy_dip_db", "measure_ms"):
                self.assertIn(key, qa, sorted(qa))
            self.assertEqual(qa["limit_db"], 0.0)  # the overlap is under the ceiling: no cut
            self.assertLessEqual(abs(qa["kick_drift_median_ms"]), 2.0, qa)
            late = self.render(root, "late", offset=0.030)["qa"]
            self.assertAlmostEqual(late["kick_drift_median_ms"], 30.0, delta=3.0)
            bare = self.render(root, "bare", grid=False)["qa"]
            self.assertFalse([k for k in bare if k.startswith("kick_drift")], sorted(bare))

    def test_bytes_identical_and_failures_answer_without_qa(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            measured = self.render(root, "m", singers=1)
            with without_verifier():
                missing = self.render(root, "x", singers=1)
            with verifier_raises():
                raised = self.render(root, "r", singers=1)
            for result in (missing, raised):
                self.assertNotIn("qa", result)
                for clip in ("audition.wav", "lead.wav", "entry.wav"):
                    self.assertEqual(md5(Path(result["path"]).with_name(clip)),
                                     md5(Path(measured["path"]).with_name(clip)), clip)


class IncomingClipTimeTests(unittest.TestCase):
    """stem_beats_audition.incoming_clip_seconds: numpy only, runs everywhere."""

    def setUp(self):
        try:
            import soundfile  # noqa: F401 - stem_beats_audition imports it at the top
        except ImportError:
            self.skipTest(NEEDS_SOUNDFILE)
        from stem_beats_audition import incoming_clip_seconds
        self.f = incoming_clip_seconds

    def test_native_rate_is_a_shift(self):
        timing = dict(StemBeatsRenderTests.TIMING)
        self.assertEqual([round(t, 6) for t in self.f(timing, [0.0, 2.0, 4.0, 100.0])], [2.0, 4.0, 6.0])

    def test_stretched_then_released(self):
        # 0.95x to the release, linear back to 1 over 2 s, native after.
        rate, entry, rs, re = 0.95, 1 * SR, 3 * SR, 5 * SR
        timing = dict(sampleRate=SR, clipFrames=9 * SR, incomingEntryFrame=entry,
                      releaseStartFrame=rs, releaseEndFrame=re, incomingRate=rate)
        # Before the release a source second takes 1 / rate clip seconds.
        got = self.f(timing, [0.0, 0.95, 1.9])
        for g, want in zip(got, (1.0, 2.0, 3.0)):
            self.assertAlmostEqual(g, want, delta=1e-4)
        # Past the release, one source second is one clip second.
        span = (re - rs) / SR
        src_at_re = rate * 2.0 + rate * span + (1 - rate) * span / 2
        a, b = self.f(timing, [src_at_re, src_at_re + 1.0])
        self.assertAlmostEqual(a, 5.0, delta=1e-4)
        self.assertAlmostEqual(b - a, 1.0, delta=1e-4)


if __name__ == "__main__":
    unittest.main()
