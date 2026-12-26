"""The Stem Blend handover on rendered audio (stem_handover.py).

What is pinned:
  * the outgoing singer finishes, sixteen beats pass without a voice, and the
    incoming singer and bass arrive together on the bar line;
  * the clip opens on the outgoing recording and ends on the incoming one,
    sample for sample, so neither seam into it can comb, and its two parts meet
    where the incoming song enters;
  * a song that stops with its singer repeats its last two bars, and an incoming
    song with only two full bars gets eight beats;
  * at half or double time sixteen of the faster beats pass, and a song that
    stops under its last word gets its music back there, never a repeated stop;
  * a pair that does not say clearly where its singers are, whose kicks do not
    meet, or whose handover fails, gets the plain blend, the same bytes it would
    have had from its own windows.

Needs soundfile and the rubberband binary, like stem_tempo_match_test.py.
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stem_tempo_match_test import HAVE_AUDIO, SR, STEMS, kicks, sung  # noqa: E402

OUT_BPM, IN_BPM = 122.4, 120
OUT_BAR, IN_BAR = 240 / OUT_BPM, 240 / IN_BPM
OUT_BARS, IN_BARS = 14, 14
PLAIN_OUT, PLAIN_IN = 5, 0  # the first bar of each planned eight
OUT_VOICE, IN_VOICE, OUT_BASS, IN_BASS = 300, 500, 82.4, 98


def side(bpm, count, voice_bars, voice_hz, bass_hz, late=0.0, music_bars=None):
    bar = 240 / bpm
    frames = round(count * bar * SR)
    t = np.arange(frames) / SR
    parts = {"drums": kicks(bpm, frames, late, range(count * 4)), "bass": .08 * np.sin(2 * np.pi * bass_hz * t),
             "other": .03 * np.sin(2 * np.pi * 440 * t), "vocals": sung([(a * bar, b * bar) for a, b in voice_bars], frames, voice_hz)}
    if music_bars is not None:
        a, b = (round(x * bar * SR) for x in music_bars)
        for name in ("drums", "bass", "other"):
            parts[name][:a] = 0
            parts[name][b:] = 0
    return {name: np.stack([x, x], axis=1).astype(np.float32) for name, x in parts.items()}


def lines(bpm, count):
    bar = 240 / bpm * SR
    return [{"at": round(k * bar), "beat": bar / 4} for k in range(count + 1)]


def request(root, out, inn, wide=True, goes_on=False, doubled=False, out_lines=None):
    """A request over both whole sides; `wide=False` is the plain blend's own.
    `doubled` says the bars are the faster song's, two to the slower one's."""
    import soundfile as sf

    out_plain = [round(b * OUT_BAR * SR) for b in (PLAIN_OUT, PLAIN_OUT + 8)]
    in_plain = [round(b * IN_BAR * SR) for b in (PLAIN_IN, PLAIN_IN + 8)]
    (root / ".subwave-stembeats").touch()
    spans = {}
    for name, parts, plain in (("tail", out, out_plain), ("head", inn, in_plain)):
        (root / name).mkdir()
        spans[name] = [0, len(parts["drums"])] if wide else plain
        for stem in STEMS:
            sf.write(root / name / f"{name}-{stem}.flac", parts[stem][slice(*spans[name])], SR, subtype="PCM_24")

    def window(name):
        return {"directory": str(root / name), "startSample": spans[name][0], "endSample": spans[name][1]}

    native, out_frames, in_frames = round(.35 * SR), out_plain[1] - out_plain[0], in_plain[1] - in_plain[0]
    req = {
        "regular_style": "drums-late", "outgoing": window("tail"), "incoming": window("head"),
        "incoming_grid": {"bars_sec": [k * IN_BAR for k in range(9)], "beats_per_bar": 4},
        "output": str(root / "audition.wav"), "answer_within_ms": 60_000,
        "stretch": [[native, native], [round(out_frames / 8), round(in_frames / 8)], [out_frames, in_frames]],
    }
    if wide:
        req["blend"] = {side: {"startSample": a, "endSample": b}
                        for side, (a, b) in (("outgoing", out_plain), ("incoming", in_plain))}
        req["handover"] = {"outgoingLines": out_lines or lines(OUT_BPM, OUT_BARS), "incomingLines": lines(IN_BPM, IN_BARS),
                           "outgoingGoesOn": goes_on, **({"doubled": True} if doubled else {})}
    return req


def level(audio, hz, start, end):
    part = audio[round(start * SR):round(end * SR)].mean(axis=1)
    return abs(np.mean(part * np.exp(-2j * np.pi * hz * np.arange(len(part)) / SR))) * 2


@unittest.skipUnless(HAVE_AUDIO, "needs soundfile and rubberband (the analyzer image has both)")
class HandoverTests(unittest.TestCase):
    def out(self, voice=((0, 9),), count=OUT_BARS, **more):
        return side(OUT_BPM, count, voice, OUT_VOICE, OUT_BASS, **more)

    def inn(self, voice=((2, IN_BARS),), **more):
        return side(IN_BPM, IN_BARS, voice, IN_VOICE, IN_BASS, **more)

    def render(self, out, inn, **more):
        import soundfile as sf
        from stem_beats_audition import render

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            result = render(request(root, out, inn, **more))
            audio = sf.read(result["path"], dtype="float32", always_2d=True)[0]
            parts = [sf.read(root / name, dtype="float32", always_2d=True)[0]
                     for name in ("lead.wav", "entry.wav") if (root / name).exists()]
        return result, audio, parts

    def test_the_next_singer_and_bass_arrive_sixteen_beats_after_the_last_line(self):
        result, audio, _ = self.render(self.out(), self.inn())
        made = result["handover"]
        self.assertEqual(made["beats"], 16)
        self.assertAlmostEqual(made["line_ends_sec"], 4 * IN_BAR, places=3)
        self.assertAlmostEqual(made["arrives_sec"], 8 * IN_BAR, places=3)
        self.assertAlmostEqual(made["outgoing_start_sample"] / SR, 5 * OUT_BAR, places=2)
        self.assertAlmostEqual(made["incoming_end_sample"] / SR, 3 * IN_BAR, places=2)
        ends, arrives = made["line_ends_sec"], made["arrives_sec"]
        self.assertGreater(level(audio, OUT_VOICE, 1, ends - .2), .08)
        self.assertLess(level(audio, OUT_VOICE, ends + .4, arrives), .002)
        self.assertLess(level(audio, IN_VOICE, 0, made["voice_in_sec"] - .1), .002)
        self.assertGreater(level(audio, IN_VOICE, arrives, arrives + 1.5), .08)
        self.assertGreater(level(audio, OUT_BASS, arrives - 1.2, arrives - .2), .04)
        self.assertLess(level(audio, IN_BASS, ends, arrives - .3), .01)
        self.assertGreater(level(audio, IN_BASS, arrives, arrives + 1.5), .06)

    def test_the_clip_opens_and_ends_on_the_recordings_themselves(self):
        out, inn = self.out(), self.inn()
        result, audio, parts = self.render(out, inn)
        made, edge, seam = result["handover"], round(.01 * SR), round(.3 * SR)
        first, end = made["outgoing_start_sample"], made["incoming_end_sample"]
        before = sum(out[name] for name in STEMS)[first:first + seam]
        after = sum(inn[name] for name in STEMS)[end - seam:end]
        for clip, source in ((audio[edge:seam], before[edge:]), (audio[-seam:-edge], after[:-edge])):
            gain = float(np.sum(clip * source) / np.sum(source * source))
            self.assertLess(np.max(np.abs(clip - gain * source)), .003)
        entry = round(made["line_ends_sec"] * SR)
        self.assertEqual([len(part) for part in parts], [entry + seam, len(audio) - entry])
        np.testing.assert_allclose(parts[0][-seam:], parts[1][:seam])

    def test_a_song_that_stops_with_its_singer_repeats_its_last_two_bars(self):
        result, audio, _ = self.render(self.out(((0, 9),), music_bars=(0, 9)), self.inn())
        made = result["handover"]
        self.assertEqual(made["beats"], 16)
        bars = [round(source / OUT_BAR, 1) for _, source in made["outgoing_from"]]
        self.assertEqual(bars, [5, 7, 8, 7, 8])
        self.assertGreater(level(audio, OUT_BASS, made["line_ends_sec"] + .2, made["line_ends_sec"] + 1.5), .05)

    def test_eight_beats_when_the_incoming_song_has_no_sixteen_to_give(self):
        # Every fourth bar drops to the voice alone, so no four in a row are full.
        inn = self.inn(voice=((3, IN_BARS),))
        for name in ("drums", "bass", "other"):
            for bar in range(2, IN_BARS, 4):
                inn[name][round(bar * IN_BAR * SR) + 2205:round((bar + 1) * IN_BAR * SR)] *= .02
        self.assertEqual(self.render(self.out(), inn)[0]["handover"]["beats"], 8)

    def stopping(self, bars):
        """Sung to the end, with no music under the last `bars` of it."""
        out = self.out(((0, OUT_BARS),))
        for name in ("drums", "bass", "other"):
            out[name][round((OUT_BARS - bars) * OUT_BAR * SR):] *= .02
        return out

    def test_a_song_that_stops_under_its_last_word_gets_its_music_back_at_half_or_double_time(self):
        # A whole bar of a chord ringing out, and a dead stop on the last beat.
        for bars in (1, .25):
            result, audio, _ = self.render(self.stopping(bars), self.inn(), doubled=True)
            made = result["handover"]
            self.assertEqual(made["beats"], 16)
            self.assertEqual([round(source / OUT_BAR, 1) for _, source in made["outgoing_from"]], [10, 11, 12, 11, 12, 11])
            self.assertAlmostEqual(made["outgoing_from"][1][0], 3 * IN_BAR, places=3)
            ends = made["line_ends_sec"]
            self.assertGreater(level(audio, OUT_BASS, ends - .4, ends - .1), .05)
            self.assertGreater(level(audio, OUT_VOICE, ends - 1.5, ends - .1), .08)  # not a word lost
        # Close tempos stay as they were.
        made = self.render(self.stopping(1), self.inn())[0]["handover"]
        self.assertEqual([round(source / OUT_BAR, 1) for _, source in made["outgoing_from"]], [10, 12, 13, 12, 13])

    def test_a_stray_last_beat_does_not_hide_the_last_line_at_half_or_double_time(self):
        stray = lines(OUT_BPM, OUT_BARS)
        stray[-1] = {"at": stray[-1]["at"] - round(.04 * SR), "beat": None}
        sung = self.out(((0, OUT_BARS),))
        made = self.render(sung, self.inn(), doubled=True, out_lines=stray)[0]["handover"]
        self.assertAlmostEqual(made["outgoing_start_sample"] / SR, (OUT_BARS - 4) * OUT_BAR, places=2)
        why = self.render(sung, self.inn(), out_lines=stray)[0]["no_handover"]
        self.assertEqual(why, "no steady beat where the outgoing song's last line ends")

    def test_a_late_beat_is_waited_for_a_bar_of_the_slower_song(self):
        # Two of the faster bars of voice alone, then the beat.
        inn = self.inn(voice=((0, IN_BARS),), music_bars=(2, IN_BARS))
        made = self.render(self.out(), inn, doubled=True)[0]["handover"]
        self.assertAlmostEqual(made["incoming_end_sample"] / SR, 3 * IN_BAR, places=2)
        self.assertAlmostEqual(made["arrives_sec"] - made["voice_in_sec"], IN_BAR, places=2)

    def test_eight_of_the_faster_beats_is_no_gap(self):
        inn = self.inn(voice=((3, IN_BARS),))
        for name in ("drums", "bass", "other"):
            for bar in range(2, IN_BARS, 4):
                inn[name][round(bar * IN_BAR * SR) + 2205:round((bar + 1) * IN_BAR * SR)] *= .02
        self.assert_plain("the incoming song has too little steady music for an intro", self.out(), inn, doubled=True)

    def assert_plain(self, why, out, inn, **more):
        result, audio, parts = self.render(out, inn, **more)
        self.assertNotIn("handover", result)
        self.assertEqual(result["no_handover"], why)
        self.assertEqual(parts, [])
        plain, plain_audio, _ = self.render(out, inn, wide=False)
        self.assertNotIn("no_handover", plain)
        self.assertEqual(result["clip_sec"], plain["clip_sec"])
        np.testing.assert_array_equal(audio, plain_audio)

    def test_an_unclear_pair_gets_the_same_plain_blend_as_from_its_own_windows(self):
        self.assert_plain("no clear singer near the start of the incoming song", self.out(), self.inn(voice=()))
        self.assert_plain("no clear singer near the end of the outgoing song", self.out(voice=()), self.inn())
        self.assert_plain("the outgoing song is still being sung where the search ends",
                          self.out(voice=((0, OUT_BARS),)), self.inn(), goes_on=True)

    def test_kicks_that_do_not_meet_get_the_plain_blend(self):
        self.assert_plain("the kicks do not meet at the handover", self.out(), self.inn(late=.055))

    def test_a_handover_that_fails_gets_the_plain_blend(self):
        with patch("stem_handover.choose", side_effect=RuntimeError("boom")):
            self.assert_plain("the handover could not be made", self.out(), self.inn())


if __name__ == "__main__":
    unittest.main()
