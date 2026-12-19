"""The clip verifier wired into the three stem renders, log only (#2636 step 1,
#2640 step 5): the legacy `render_transition`, New Style Stem Blend and Stem
Beats.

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


@unittest.skipUnless(HAVE_SOUNDFILE, NEEDS_SOUNDFILE)
class LegacyRenderTests(unittest.TestCase):
    """analyze_worker.render_transition, the beat carry."""

    def setUp(self):
        import soundfile as sf
        import analyze_worker as worker

        self.worker = worker
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.out_dir, self.in_dir = root / "out", root / "in"
        self.out_dir.mkdir()
        self.in_dir.mkdir()
        self.dur = 120.0
        self.tail_start = self.dur - worker.OUTRO_SECONDS
        for name, data in stems_for(worker.OUTRO_SECONDS).items():
            sf.write(self.out_dir / f"tail-{name}.flac", data, SR)
        (self.out_dir / "tail-meta.json").write_text(json.dumps(
            {"tail_start_sec": self.tail_start, "duration_sec": self.dur}))
        self.sf = sf

    def tearDown(self):
        self.tmp.cleanup()

    def write_head(self, kick_offset=0.0):
        for name, data in stems_for(20.0, kick_offset, vocal=False).items():
            self.sf.write(self.in_dir / f"head-{name}.flac", data, SR)

    def request(self, clip_name, beats_per_bar=4, answer_within_ms=60_000):
        out_bars = [int(round((self.tail_start + k * BAR) * 1000)) for k in range(11)]
        incoming = {"stems_dir": str(self.in_dir), "bars": [int(k * BAR * 1000) for k in range(10)], "gain_db": -2.0}
        if beats_per_bar is not None:
            incoming["beats_per_bar"] = beats_per_bar
        return {
            "out": {"stems_dir": str(self.out_dir), "duration_s": self.dur, "gain_db": -1.0,
                    "outro": {"start_ms": int((self.dur - 4.0) * 1000), "bars": out_bars}},
            "in": incoming,
            "out_dir": str(Path(self.tmp.name) / "clips"),
            "clip_name": clip_name,
            "answer_within_ms": answer_within_ms,
        }

    def test_qa_beside_the_render_fields(self):
        self.write_head()
        result = self.worker.render_transition(self.request("a.wav"))
        self.assertTrue(result["ok"], result)
        qa = result["qa"]
        for key in ("peak_dbfs", "samples_over_full_scale", "loop_duck_db", "limit_db", "measure_ms",
                    "kick_drift_ms", "kick_drift_median_ms", "kick_drift_grid_ms",
                    "vocal_overlap_sec", "bass_overlap_sec", "energy_dip_db", "level_step_out_db",
                    "out_vocal_at_blend_start"):
            self.assertIn(key, qa, sorted(qa))
        # The loop is retriggered on the incoming grid and the incoming kicks
        # sit on it: no drift. The legacy mix ducks nothing here and scales
        # nothing, so both read 0 dB, measured.
        self.assertLessEqual(abs(qa["kick_drift_median_ms"]), 2.0, qa)
        self.assertEqual(qa["loop_duck_db"], 0.0)
        self.assertEqual(qa["limit_db"], 0.0)
        # The outgoing vocal is a steady tone through the cut.
        self.assertIs(qa["out_vocal_at_blend_start"], True)
        # 3.5 s of each neighbour is there (the head window runs past the
        # hand-off), so both level steps are read.
        self.assertIn("level_step_in_db", qa)
        json.dumps(qa, allow_nan=False)
        # Every field the render answered before is still there.
        for key in ("path", "blend_start_sec", "in_cue_sec", "clip_sec", "gains_db",
                    "incoming_drums_at_sec", "outgoing_drum_loop_start_sec"):
            self.assertIn(key, result)

    def test_sign_is_incoming_minus_outgoing(self):
        # Incoming kicks 30 ms behind their own bar grid, the loop on it: the
        # incoming is late, so B - A is positive.
        self.write_head(kick_offset=0.030)
        qa = self.worker.render_transition(self.request("late.wav"))["qa"]
        self.assertAlmostEqual(qa["kick_drift_median_ms"], 30.0, delta=3.0)

    def test_no_metre_no_kick_readings(self):
        self.write_head()
        qa = self.worker.render_transition(self.request("n.wav", beats_per_bar=None))["qa"]
        self.assertFalse([k for k in qa if k.startswith("kick_drift")], sorted(qa))
        self.assertIn("peak_dbfs", qa)

    def test_bytes_identical_and_failures_answer_without_qa(self):
        self.write_head()
        measured = self.worker.render_transition(self.request("m.wav"))
        with without_verifier():
            missing = self.worker.render_transition(self.request("x.wav"))
        with verifier_raises():
            raised = self.worker.render_transition(self.request("r.wav"))
        # An older controller sends no deadline: nothing is measured, so its
        # renders answer when they always did. One whose time is nearly spent
        # is not measured either.
        older = self.worker.render_transition(self.request("o.wav", answer_within_ms=None))
        rushed = self.worker.render_transition(self.request("h.wav", answer_within_ms=1000))
        self.assertIn("qa", measured)
        for result in (missing, raised, older, rushed):
            self.assertTrue(result["ok"], result)
            self.assertNotIn("qa", result)
            self.assertEqual(md5(result["path"]), md5(measured["path"]))
            self.assertEqual({k: v for k, v in result.items() if k != "path"},
                             {k: v for k, v in measured.items() if k not in ("path", "qa")})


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

    def render(self, root, name, grid=True, offset=0.0, gains_db=(-1.0, -2.0)):
        from stem_beats_audition import render

        out = root / name
        out.mkdir()
        edges = {"tail": tone(0.55, 220.0, 0.05), "head": tone(4.0, 220.0, 0.05)}
        # The outgoing window starts on a downbeat 2 s before the incoming
        # enters (entry 2 s), so both grids land on the clip's 2 s bars.
        workspace_with(out, stems_for(6.0), stems_for(8.0, kick_offset=offset), edges)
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
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            measured = self.render(root, "m", gains_db=self.LOUD)
            self.assertLess(measured["qa"]["limit_db"], -0.5, measured["qa"])
            with without_verifier():
                missing = self.render(root, "x", gains_db=self.LOUD)
            with verifier_raises():
                raised = self.render(root, "r", gains_db=self.LOUD)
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
            measured = self.render(root, "m")
            with without_verifier():
                missing = self.render(root, "x")
            with verifier_raises():
                raised = self.render(root, "r")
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
