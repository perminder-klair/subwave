"""Peak protection for the Stem Beats audition."""
import importlib.util
import unittest

import numpy as np

if importlib.util.find_spec("soundfile"):
    from stem_beats_audition import SR, _fit_beats_peak
else:
    SR = 44100


@unittest.skipUnless(importlib.util.find_spec("soundfile"), "soundfile is unavailable")
class StemBeatsPeakTests(unittest.TestCase):
    def test_quiet_mix_is_unchanged(self):
        audio = np.full((2, 3 * SR), .4, dtype=np.float32)
        np.testing.assert_array_equal(_fit_beats_peak(audio), audio)

    def test_overlap_is_reduced_without_changing_the_guards(self):
        audio = np.full((2, 3 * SR), .4, dtype=np.float32)
        audio[0, SR:2 * SR] = 1.45
        fitted = _fit_beats_peak(audio)
        self.assertLessEqual(float(np.max(np.abs(fitted))), 10 ** (-1 / 20))
        guard = round(.3 * SR)
        np.testing.assert_array_equal(fitted[:, :guard], audio[:, :guard])
        np.testing.assert_array_equal(fitted[:, -guard:], audio[:, -guard:])
        # Both channels share the same envelope.
        np.testing.assert_allclose(fitted[0, :guard], fitted[1, :guard])
        self.assertLess(float(np.max(np.abs(np.diff(fitted[1])))), .001)

    def test_loud_source_guards_stay_at_unity(self):
        audio = np.full((2, 3 * SR), .4, dtype=np.float32)
        guard = round(.3 * SR)
        audio[:, :guard] = .97
        audio[:, -guard:] = -.97
        audio[0, SR:2 * SR] = 1.45
        fitted = _fit_beats_peak(audio)
        np.testing.assert_array_equal(fitted[:, :guard], audio[:, :guard])
        np.testing.assert_array_equal(fitted[:, -guard:], audio[:, -guard:])
        self.assertLessEqual(float(np.max(np.abs(fitted[:, SR:2 * SR]))), 10 ** (-1 / 20))

    def test_source_below_full_scale_in_guard_needs_no_reduction(self):
        audio = np.full((2, 3 * SR), .4, dtype=np.float32)
        audio[0, 10] = .98
        np.testing.assert_array_equal(_fit_beats_peak(audio), audio)

    def test_unsafe_guard_refuses_the_render(self):
        audio = np.zeros((2, 3 * SR), dtype=np.float32)
        audio[0, 10] = 1.1
        with self.assertRaisesRegex(ValueError, "seam exceeds"):
            _fit_beats_peak(audio)

    def test_nonfinite_audio_is_refused(self):
        audio = np.zeros((2, 3 * SR), dtype=np.float32)
        audio[0, SR] = np.nan
        with self.assertRaisesRegex(ValueError, "non-finite"):
            _fit_beats_peak(audio)


if __name__ == "__main__":
    unittest.main()
