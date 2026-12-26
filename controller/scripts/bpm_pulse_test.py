import base64
import unittest
import zlib

import numpy as np
from bpm_pulse import MAX_FRAMES, exit_pulse, model_score, pack_bands, score_pulse, unpack_bands


class PulseRefinementTests(unittest.TestCase):
    def test_round_trip_and_score(self):
        bands = np.abs(np.random.default_rng(3).normal(size=(3, 1500))).astype("float32")
        encoded = pack_bands(bands, 22050)
        np.testing.assert_array_equal(unpack_bands(encoded), bands)
        result = score_pulse(encoded, dict(base=120, stored=118, head=120, tail=120, vanilla=120,
                                          support=.9, headAccent=.2, tailAccent=.2))
        self.assertEqual(result["version"], "librosa-pulse-v1")
        self.assertTrue(30 <= result["bpm"] <= 300)

    def test_exit_pulse(self):
        samples = np.zeros(40 * 22050, dtype=np.float32)
        self.assertIsNone(exit_pulse(samples, 22050))
        samples[::11025] = 1
        self.assertAlmostEqual(exit_pulse(samples, 22050)["fit"], 120, delta=1)

    def test_reject_invalid_evidence(self):
        oversized = base64.b64encode(zlib.compress(bytes(3 * MAX_FRAMES * 4 + 12))).decode()
        for value in ("invalid!", oversized, ""):
            with self.assertRaises((ValueError, TypeError)):
                unpack_bands(value)
        self.assertIsNone(pack_bands(np.zeros((3, 100)), 44100))

    def test_tree_evaluation(self):
        model = dict(features=1, baseline=0, trees=[[
            [0, 0, 2, 1, 2, False, False],
            [-1, 0, 0, 0, 0, True, False],
            [1, 0, 0, 0, 0, True, False],
        ]])
        self.assertLess(model_score([1], model), .5)
        self.assertGreater(model_score([3], model), .5)


if __name__ == "__main__":
    unittest.main()
