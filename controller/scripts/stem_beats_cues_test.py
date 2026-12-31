"""Exercise the worker facet on a source-matched whole-track grid."""
import importlib.util
import os
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

import analyze_worker as worker
import beat_this_grid as grid_module
from beat_this_grid import BT_SR, PREPROCESSING_VERSION, SMALL0_SHA256
from synthetic_band import band_track


# Every case decodes, separates or renders audio through librosa or
# soundfile, which the analyzer images carry and a bare host may not: there
# each case skips (npm test's analyzer-python shim installs only NumPy).
HAVE_AUDIO_STACK = all(importlib.util.find_spec(m) is not None for m in ("librosa", "soundfile"))
NEEDS_AUDIO_STACK = "needs librosa and soundfile (the analyzer image has both)"


@unittest.skipUnless(HAVE_AUDIO_STACK, NEEDS_AUDIO_STACK)
class StemBeatsCueTests(unittest.TestCase):
    def test_opening_percussion_matches_librosa(self):
        import librosa
        from stem_beats_cues import _opening_percussive_audio

        rng = np.random.default_rng(42)
        audio = rng.normal(0, .1, BT_SR).astype(np.float32)
        audio[:BT_SR // 3] = 0
        for samples in (audio, np.zeros(2048, dtype=np.float32)):
            with self.subTest(length=len(samples)):
                expected = librosa.effects.percussive(samples, margin=3, hop_length=256)
                actual = _opening_percussive_audio(samples, 256, librosa)
                np.testing.assert_array_equal(actual, expected)

    def test_cue_fitting_reuses_grid_and_rejects_a_different_source(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "steady.wav"
            pcm = np.zeros(64 * BT_SR, dtype="<i2")
            attack = np.arange(round(.15 * BT_SR)) / BT_SR
            pulse = (16000 * np.sin(2 * np.pi * 60 * attack)).astype("<i2")
            for at in range(0, 64000, 500):
                start = round(at * BT_SR / 1000)
                pcm[start:start + len(pulse)] = pulse
            with wave.open(str(path), "wb") as handle:
                handle.setparams((1, 2, BT_SR, len(pcm), "NONE", "not compressed"))
                handle.writeframes(pcm.tobytes())

            source = worker.source_fingerprint(str(path), True)
            grid = {
                "version": 1, "backend": "beat-this-onnx", "model": "small0",
                "modelSha256": SMALL0_SHA256, "preprocessingVersion": PREPROCESSING_VERSION,
                "source": source, "durationMs": 64000,
                "beatsMs": list(range(0, 64000, 500)),
                "downbeatsMs": list(range(0, 64000, 2000)),
            }
            request = dict(path=str(path), complete=True, whole_beat_grid_opt_in=True,
                           facets=["stem_beats_cues"], stem_beats_grid=grid)

            def analyze():
                return worker.analyze_facet_request(None, request)["facets"]["stem_beats_cues"]

            with patch.object(worker, "get_downbeat_tracker", side_effect=AssertionError("unexpected inference")):
                ready = analyze()
                self.assertEqual(ready["status"], "ok", ready)
                self.assertTrue(ready["data"]["stem_beats_cues"]["incoming"])
                self.assertTrue(ready["data"]["stem_beats_cues"]["outgoing"])
                self.assertIn("outgoingEvidence", ready["data"]["stem_beats_cues"])
                grid["source"] = dict(source, sha256="0" * 64)
                self.assertEqual(analyze()["status"], "failed")
                grid["source"] = source
                grid["beatsMs"] = [0]
                grid["downbeatsMs"] = [0]
                self.assertEqual(analyze()["data"]["stem_beats_cues"], {"incoming": [], "outgoing": []})


    def test_extraction_separates_only_the_verified_window(self):
        import librosa
        import soundfile as sf
        from types import SimpleNamespace

        with tempfile.TemporaryDirectory() as folder:
            workspace = Path(folder)
            path = workspace / "complete.wav"
            with wave.open(str(path), "wb") as handle:
                handle.setparams((1, 2, worker.DEMUCS_SR, 44100, "NONE", "not compressed"))
                handle.writeframes(np.zeros(44100, dtype="<i2").tobytes())
            source = worker.source_fingerprint(str(path), True)
            (workspace / ".subwave-stembeats").touch()
            destination = workspace / "tail"
            destination.mkdir()
            window = dict(side="tail", startSample=1000, endSample=20348, source=source,
                          destination=str(destination), originalEdgeSamples=600)
            request = dict(path=str(path), complete=True, facets=["stem_beats_window"], stem_beats_window=window)

            def separate(audio):
                self.assertEqual(audio.shape, (2, 19348))
                return dict.fromkeys(("bass", "other", "drums", "vocals"), audio)

            def extract():
                return worker.analyze_facet_request(librosa, request)["facets"]["stem_beats_window"]

            with patch.object(worker, "get_vocal_detector", return_value=SimpleNamespace(separate=separate)) as model:
                window["source"] = dict(source, sha256="0" * 64)
                self.assertEqual(extract()["status"], "failed")
                model.assert_not_called()
                window["source"] = source
                window["endSample"] = 44101
                self.assertEqual(extract()["status"], "failed")
                model.assert_not_called()
                self.assertEqual(list(destination.iterdir()), [])
                window["endSample"] = 20348
                result = extract()
                self.assertEqual(result["status"], "ok", result)
                self.assertEqual(result["data"]["stem_beats_window"]["source"], source)
                evidence = result["data"]["stem_beats_window"]
                self.assertGreaterEqual(evidence["sourceMs"], 0)
                self.assertGreaterEqual(evidence["extractionMs"], 0)
                edge = sf.info(destination / "original-edge.flac")
                self.assertEqual((edge.frames, edge.channels, edge.samplerate), (600, 2, worker.DEMUCS_SR))
                self.assertEqual(len(list(destination.glob("tail-*.flac"))), 4)


    def test_regular_blend_renders_each_style_at_native_window_length(self):
        import soundfile as sf
        from stem_beats_audition import render

        sr = worker.DEMUCS_SR
        with tempfile.TemporaryDirectory() as folder:
            workspace = Path(folder)
            (workspace / ".subwave-stembeats").touch()
            for side in ("tail", "head"):
                directory = workspace / side
                directory.mkdir()
                for index, name in enumerate(("drums", "bass", "other", "vocals")):
                    level = .01 if side == "tail" else .01 * (index + 1)
                    sf.write(directory / f"{side}-{name}.flac", np.full((3 * sr, 2), level), sr)
            renders = []
            for style in ("drums-late", "rhythm-late", "vocals-late"):
                output = workspace / "audition.wav"
                result = render({
                    "regular_style": style,
                    "outgoing": dict(directory=str(workspace / "tail"), startSample=0, endSample=3 * sr),
                    "incoming": dict(directory=str(workspace / "head"), startSample=0, endSample=3 * sr),
                    "output": str(output),
                })
                self.assertEqual(result["clip_sec"], 3)
                audio, rate = sf.read(output)
                self.assertEqual((audio.shape, rate), ((3 * sr, 2), sr))
                renders.append(audio)
                output.unlink()
            for index, audio in enumerate(renders):
                for other in renders[index + 1:]:
                    self.assertGreater(float(np.max(np.abs(audio - other))), 0.0001)

    def test_render_accepts_handover_at_outgoing_end(self):
        import soundfile as sf
        from stem_beats_audition import render

        sr = worker.DEMUCS_SR
        with tempfile.TemporaryDirectory() as folder:
            workspace = Path(folder)
            (workspace / ".subwave-stembeats").touch()
            for side, count, edge in (("tail", 3 * sr, round(.55 * sr)), ("head", 4 * sr, 2 * sr)):
                directory = workspace / side
                directory.mkdir()
                for name in ("drums", "bass", "other", "vocals"):
                    sf.write(directory / f"{side}-{name}.flac", np.full((count, 2), .05), sr)
                sf.write(directory / "original-edge.flac", np.full((edge, 2), .125), sr)
            result = render({
                "timing": dict(sampleRate=sr, clipFrames=5 * sr, incomingEntryFrame=sr,
                               handoverFrame=3 * sr, outgoingEndFrame=3 * sr,
                               releaseStartFrame=3 * sr, releaseEndFrame=3 * sr,
                               incomingRate=1, incomingResumeSample=4 * sr, tempoPeriodSeconds=.5),
                "outgoing": dict(directory=str(workspace / "tail"), startSample=0, endSample=3 * sr),
                "incoming": dict(directory=str(workspace / "head"), startSample=0, endSample=4 * sr),
                "output": str(workspace / "audition.wav"),
                "mix_style": "short-exchange",
            })
            self.assertEqual(sf.info(result["path"]).frames, 5 * sr)


class WholeGridRegisterTest(unittest.TestCase):
    """Stem Beats reads a stored grid by the model register's read rule: any
    registered model file and preprocessing version that is not revoked."""

    def grid(self, **changes):
        # One beat: past the register check, too few markers to fit a cue, so
        # an accepted grid answers no cues without any audio analysis.
        return dict({
            "version": 1, "backend": "beat-this-onnx", "model": "small0",
            "modelSha256": grid_module.SMALL0_SHA256, "preprocessingVersion": PREPROCESSING_VERSION,
            "source": {"sha256": "a" * 64, "bytes": 1, "complete": True}, "durationMs": 64000,
            "beatsMs": [0], "downbeatsMs": [0],
        }, **changes)

    def cues(self, grid):
        from stem_beats_cues import cues_from_whole_grid

        return cues_from_whole_grid(grid, grid["source"], np.zeros(64 * BT_SR, dtype=np.float32), BT_SR)

    def test_every_registered_model_reads(self):
        for model, sha, _state in grid_module.MODEL_REGISTER:
            with self.subTest(sha=sha):
                self.assertEqual(self.cues(self.grid(model=model, modelSha256=sha)), {"incoming": [], "outgoing": []})

    def test_unregistered_or_mismatched_files_are_refused(self):
        for changes in ({"modelSha256": "0" * 64}, {"model": "final0"}, {"preprocessingVersion": 99},
                        {"preprocessingVersion": True}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.cues(self.grid(**changes))

    def test_an_upgrade_keeps_older_grids_and_drops_revoked_ones(self):
        upgraded = (("small0", grid_module.SMALL0_SHA256, "older"),
                    ("final0", grid_module.FINAL0_SHA256, "revoked"),
                    ("final0", grid_module.FINAL0_RELEASE_SHA256, "current"))
        with patch.object(grid_module, "MODEL_REGISTER", upgraded), \
                patch.object(grid_module, "PREPROCESSING_REGISTER", ((1, "older"), (2, "current"))):
            self.assertEqual(self.cues(self.grid()), {"incoming": [], "outgoing": []})
            with self.assertRaises(ValueError):
                self.cues(self.grid(model="final0", modelSha256=grid_module.FINAL0_SHA256))
        with patch.object(grid_module, "PREPROCESSING_REGISTER", ((1, "revoked"), (2, "current"))), \
                self.assertRaises(ValueError):
            self.cues(self.grid())


# The real-model cue check needs both Beat This files: the baked small0, and a
# registered final0 export mounted through BEAT_THIS_MODEL (docs/tts-heavy.md).
SMALL0_MODEL = "/opt/analyzer/models/beat_this-small0.onnx"
FINAL0_MODEL = os.environ.get("BEAT_THIS_MODEL", "").strip()
HAVE_BOTH_MODELS = (HAVE_AUDIO_STACK and importlib.util.find_spec("onnxruntime") is not None
                    and os.path.isfile(SMALL0_MODEL) and os.path.isfile(FINAL0_MODEL))
NEEDS_BOTH_MODELS = ("needs onnxruntime, the baked small0 and BEAT_THIS_MODEL naming a registered "
                     "final0 file")


@unittest.skipUnless(HAVE_BOTH_MODELS, NEEDS_BOTH_MODELS)
class Final0CueQualityTest(unittest.TestCase):
    """Stem Beats fits the same cues from a grid final0 measured as from the
    true grid, on a 96 s band whose bar lines are known (synthetic_band.py),
    and small0, the model the cue fitting was written against, does too.
    Synthetic audio only: it shows a final0 grid feeds the fitting as a small0
    one does, not how either model's cues sound on real masters."""

    def test_cues_from_a_final0_grid_match_the_true_grid(self):
        import librosa

        audio, downbeats = band_track(seconds=96.0)
        duration = len(audio) / BT_SR
        source = {"sha256": "a" * 64, "bytes": 1, "complete": True}

        def cues(model, sha256, beats, bars):
            from stem_beats_cues import cues_from_whole_grid

            def ms(times):
                return [round(float(t) * 1000) for t in times if t <= duration]
            return cues_from_whole_grid({
                "version": 1, "backend": "beat-this-onnx", "model": model, "modelSha256": sha256,
                "preprocessingVersion": PREPROCESSING_VERSION, "source": source,
                "durationMs": round(duration * 1000), "beatsMs": ms(beats), "downbeatsMs": ms(bars),
            }, source, audio, BT_SR)

        truth = cues("small0", SMALL0_SHA256, np.arange(192) * .5, downbeats)
        self.assertEqual(len(truth["incoming"]), 2, truth)
        self.assertEqual(len(truth["outgoing"]), 3, truth)
        for path, expected in ((SMALL0_MODEL, "small0"), (FINAL0_MODEL, "final0")):
            tracker = grid_module.DownbeatTracker(path, 2)
            tracker.load()
            model = grid_module.model_name_for_sha256(tracker.model_sha256)
            if model != expected:
                self.skipTest(f"{path} is not a registered {expected} file")
            with self.subTest(model=model):
                got = cues(model, tracker.model_sha256, *tracker.track(audio, BT_SR, librosa))
                for side in ("incoming", "outgoing"):
                    self.assertEqual([c["reason"] for c in got[side]], [c["reason"] for c in truth[side]], side)
                    for cue, true in zip(got[side], truth[side]):
                        # Within 30 ms of the true grid's cue: under the 45 ms
                        # p95 fit error a stable window may carry.
                        self.assertLess(abs(cue["sourceSeconds"] - true["sourceSeconds"]), .03, (side, cue, true))
                        self.assertLess(abs(cue["bpm"] - true["bpm"]), .5, (side, cue, true))
                        if side == "outgoing":
                            self.assertEqual(cue["phraseEndSeconds"], true["phraseEndSeconds"], (cue, true))


if __name__ == "__main__":
    unittest.main()
