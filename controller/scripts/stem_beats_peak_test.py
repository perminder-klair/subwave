"""Verify the gain envelope and the actual float WAVs used for playback."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

try:
    import soundfile as sf
except ImportError:
    sf = None
else:
    import stem_beats_audition as beats

SR = 44100
ENTRY, END, SIZE = 3 * SR, 9 * SR, 12 * SR
TIMING = dict(sampleRate=SR, clipFrames=SIZE, incomingEntryFrame=ENTRY,
              outgoingEndFrame=END, handoverFrame=8 * SR, incomingRate=1.,
              incomingResumeSample=SIZE - ENTRY, releaseStartFrame=END,
              releaseEndFrame=10 * SR, tempoPeriodSeconds=.5)


@unittest.skipIf(sf is None, "soundfile unavailable")
class StemBeatsPeakTests(unittest.TestCase):
    def test_source_peaks_do_not_change_the_mix(self):
        audio = np.full((2, SIZE), .4, dtype=np.float32)
        audio[0, 10] = 1.
        audio[1, round(.32 * SR)] = -1.005
        audio[0, -10] = 1.
        np.testing.assert_array_equal(beats._fit_beats_peak(audio, TIMING), audio)

    def test_local_stereo_gain_and_tempo(self):
        audio = np.full((2, SIZE), .4, dtype=np.float32)
        audio[1] = -.2
        audio[0, ENTRY] = 1.45
        audio[1, END - 1] = -1.2
        for period in (.4, .5, .65):
            fitted = beats._fit_beats_peak(audio, dict(TIMING, tempoPeriodSeconds=period))
            gain = fitted / audio
            np.testing.assert_allclose(gain[0], gain[1], atol=2e-7)
            span = round(2 * period * SR)
            np.testing.assert_array_equal(gain[:, :ENTRY - span], 1.)
            np.testing.assert_array_equal(gain[:, END + span:], 1.)
            self.assertLess(gain[0, ENTRY - span // 2], .99)
            self.assertLess(gain[0, END + span // 2], .99)
            self.assertEqual(gain[0, SIZE // 2], 1.)
            self.assertLess(np.abs(np.diff(gain)).max(), .0001)
            self.assertLessEqual(np.abs(fitted[:, ENTRY:END]).max(), 10 ** (-1 / 20))

    def test_nonfinite_audio_is_refused(self):
        for value in (np.nan, np.inf):
            audio = np.zeros((2, SIZE), dtype=np.float32)
            audio[0, 1] = value
            with self.assertRaisesRegex(ValueError, "non-finite"):
                beats._fit_beats_peak(audio, TIMING)

    def test_render_slices_the_fitted_mix(self):
        def stems(folder, side, frames):
            return {key: np.full((2, frames), .7 if key == "other" else 0., dtype=np.float32)
                    for key in beats.STEMS}

        def edge(spec, frames):
            return np.full((2, frames), .97, dtype=np.float32)

        with tempfile.TemporaryDirectory() as tmp, patch.object(beats, "_read", stems), \
                patch.object(beats, "_read_edge", edge):
            root = Path(tmp)
            (root / ".subwave-stembeats").touch()
            beats.render(dict(output=str(root / "audition.wav"), timing=TIMING,
                              outgoing=dict(directory=str(root / "out"), startSample=0, endSample=END),
                              incoming=dict(directory=str(root / "in")), mix_style="long-blend"))
            mix, lead, entry = [sf.read(root / name, dtype="float32")[0]
                                for name in ("audition.wav", "lead.wav", "entry.wav")]
            guard = round(.3 * SR)
            np.testing.assert_array_equal(lead, mix[:ENTRY + guard])
            np.testing.assert_array_equal(entry, mix[ENTRY:])
            np.testing.assert_array_equal(lead[-guard:], entry[:guard])
            np.testing.assert_array_equal(mix[:guard], np.float32(.97))
            np.testing.assert_array_equal(mix[-guard:], np.float32(.97))
            self.assertAlmostEqual(float(mix[SR, 0]), .7)
            self.assertAlmostEqual(float(mix[11 * SR, 0]), .97)
            self.assertAlmostEqual(float(mix[ENTRY:END].max()), 10 ** (-1.01 / 20), places=6)


if __name__ == "__main__":
    unittest.main()
