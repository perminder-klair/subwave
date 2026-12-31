"""A synthetic band with known bar lines, shared by the Beat This tests
(analyzer_downbeat_test.py, stem_beats_cues_test.py). Not a test suite itself:
analyzer-python.test.ts lists the suites it runs."""
import math

import numpy as np


def band_track(sr=22050, bpm=120.0, seconds=30.0, lead_beats=1):
    """A small band in 4/4: kick on 1 and 3, snare on 2 and 4, eighth-note
    hats, and a bass note plus chord that change on every downbeat (a crash
    every fourth bar). The first downbeat is `lead_beats` in, so a grid that
    starts at the first beat is out of phase. Returns (samples, downbeats_s).
    A bare accented metronome is not enough: Beat This reads its accents
    poorly (precision 0.12 when this was written), so the downbeats here are
    marked the way music marks them, by harmony and the kick."""
    rng = np.random.default_rng(3)
    y = np.zeros(int(seconds * sr))
    beat_s = 60.0 / bpm
    roots = (110.0, 87.3, 130.8, 98.0)

    def env(n, rate):
        return np.exp(-np.arange(n) / sr * rate)

    def add(at, x):
        x = x[: max(0, len(y) - at)]
        y[at:at + len(x)] += x

    downbeats = []
    for k in range(int(seconds / beat_s)):
        at = int(k * beat_s * sr)
        pos = (k - lead_beats) % 4
        bar = (k - lead_beats) // 4
        n = int(0.35 * sr)
        t = np.arange(n) / sr
        if pos in (0, 2):
            sweep = 60.0 * np.exp(-t * 20.0) + 45.0
            add(at, np.sin(2 * math.pi * np.cumsum(sweep) / sr) * env(n, 12.0))
        else:
            add(at, 0.5 * rng.standard_normal(n) * env(n, 25.0)
                + 0.3 * np.sin(2 * math.pi * 190.0 * t) * env(n, 30.0))
        for half in (0, 1):
            m = int(0.05 * sr)
            add(at + int(half * beat_s / 2 * sr), 0.12 * rng.standard_normal(m) * env(m, 80.0))
        if pos == 0 and k >= lead_beats:
            downbeats.append(k * beat_s)
            length = int(4 * beat_s * sr)
            tb = np.arange(length) / sr
            root = roots[bar % 4]
            add(at, 0.35 * np.sin(2 * math.pi * root * tb) * np.exp(-tb * 1.5)
                + 0.08 * sum(np.sin(2 * math.pi * root * m * tb) for m in (2.0, 2.52, 3.0)) * np.exp(-tb * 0.6))
            if bar % 4 == 0:
                m = sr
                add(at, 0.25 * rng.standard_normal(m) * env(m, 4.0))
    return (y / np.max(np.abs(y)) * 0.8).astype(np.float32), np.array(downbeats)
