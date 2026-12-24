"""Exercise the worker's retained-window lookup without loading Demucs."""
import hashlib
import json
import tempfile
from contextlib import nullcontext
from types import SimpleNamespace
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import analyze_worker as worker


class PickWindowCacheTest(unittest.TestCase):
    def test_lookup_requires_matching_model_source_and_complete_window(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            tail = root / "stembeats" / "pick-time" / ".pick-test" / "tail"
            tail.mkdir(parents=True)
            source = {"sha256": "a" * 64, "bytes": 123}
            key = dict(feature="stem-beats", trackId="track", revision="revision",
                       **source, side="tail", startSample=10, endSample=100, edgeSamples=5)
            digest = hashlib.sha256(json.dumps(key, separators=(",", ":")).encode()).hexdigest()
            model = hashlib.sha256(worker.DEMUCS_MODEL.encode()).hexdigest()
            entry = root / f".pick-window-v1-{digest}-{model}"
            entry.mkdir()
            (entry / "window.json").write_text(json.dumps(dict(key, model=worker.DEMUCS_MODEL)), encoding="utf-8")
            names = [f"tail-{name}.flac" for name in ("bass", "drums", "other", "vocals")] + ["original-edge.flac"]
            for name in names:
                (entry / name).write_bytes(b"fixture")

            def restore(verified_source=source):
                return worker.restore_pick_window(str(tail), {"cacheKey": digest}, "tail",
                                                  10, 100, verified_source, 5)

            with patch.object(worker, "DEMUCS_MODEL", "other-model"):
                self.assertFalse(restore())
            self.assertFalse(restore(dict(source, bytes=124)))
            self.assertFalse(worker.restore_pick_window(str(tail), {"cacheKey": digest}, "head",
                                                        10, 100, source, 5))
            self.assertFalse(worker.restore_pick_window(str(tail), {"cacheKey": digest}, "tail",
                                                        11, 100, source, 5))
            self.assertFalse(worker.restore_pick_window(str(tail), {"cacheKey": digest}, "tail",
                                                        10, 100, source, 4))
            self.assertTrue(restore())
            self.assertTrue(all((tail / name).read_bytes() == b"fixture" for name in names))
            (entry / "window.json").write_text(json.dumps(dict(key, revision="changed", model=worker.DEMUCS_MODEL)),
                                               encoding="utf-8")
            self.assertFalse(restore())
            (entry / "window.json").write_text(json.dumps(dict(key, model=worker.DEMUCS_MODEL)), encoding="utf-8")
            (entry / "original-edge.flac").unlink()
            self.assertFalse(restore())


    def test_cpu_extraction_bypasses_the_analyzer_cuda_device(self):
        detector = worker.VocalActivityDetector()
        detector.model = MagicMock()
        detector.sources = ["drums"]
        wave = MagicMock(ndim=2, shape=(2, 8))
        torch = SimpleNamespace(from_numpy=lambda _: wave, no_grad=nullcontext)
        numpy = SimpleNamespace(ascontiguousarray=lambda value, dtype: value, float32="float32")
        apply_model = MagicMock()
        demucs_apply = SimpleNamespace(apply_model=apply_model)
        with patch.dict("sys.modules", {"numpy": numpy, "torch": torch, "demucs.apply": demucs_apply}), \
                patch.object(worker, "resolve_device", return_value="cuda") as resolve:
            detector.separate(object(), device="cpu")
            resolve.assert_not_called()
            detector.model.cpu.assert_called_once()
            self.assertEqual(apply_model.call_args.kwargs["device"], "cpu")
            detector.separate(object())
            resolve.assert_called_once()
            self.assertEqual(apply_model.call_args.kwargs["device"], "cuda")


if __name__ == "__main__":
    unittest.main()
