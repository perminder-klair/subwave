#!/usr/bin/env python3
# The kicks on a whole-track grid's line (analyze_worker.py beat_kicks, and the
# `half_bar_drop` facet asked with `half_bar_drop_kicks`).
# Run: `npm test -- analyzer-python` (one of the shim's SUITES), or
# `python3 scripts/analyzer_kick_beats_test.py` (exit 0 = pass).
#
# Why this is pinned:
#
#   * A grid whose bars are held only for their downbeat phase (the half-bar
#     case without a clear drop, or downbeats that agree on no phase) can have
#     its bar line read from where the kick comes back after a break: the
#     controller regroups the per-beat kicks into bars of every phase and
#     scores them (src/music/bar-phase-policy.ts). This measure is what it
#     reads: one "1"/"0" per beat of the grid line the controller sends.
#   * A beat carries a kick when the < 150 Hz envelope's rise near it reaches
#     0.3 of the line's 90th-percentile rise: relative, so a quieter master
#     reads the same; a hi-hat or a bass note between the kicks does not count.
#   * Blocks give the whole-signal answer; a beat whose window runs past the
#     audio reads no kick.
#   * The facet returns the kicks only when asked (an older controller's
#     request gets the drop alone), measured on the same decode as the drop,
#     with no inference.
#
# The measure needs scipy (the analyzer image has it, through librosa), and the
# facet also ffmpeg: those checks skip without them (the host's python).

import os
import shutil
import sys
import tempfile
import wave
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    import numpy as np
except ImportError:  # pragma: no cover — the shim installs numpy
    print("skip: numpy not installed")
    sys.exit(0)

import analyze_worker as aw  # noqa: E402

FAILED = []


def check(name, cond, detail: object = ""):
    if cond:
        print(f"  ✓ {name}")
    else:
        print(f"  ✗ {name} {detail}")
        FAILED.append(name)


SR = aw.BT_SR
PERIOD = 0.5  # 120 BPM
NBEATS = 256  # 128 s
exact = PERIOD * np.arange(NBEATS)

print("the thresholds")
check("150 Hz, 2 ms envelope, ±50 ms, 0.3 of the 90th percentile",
      (aw.KICK_LOWPASS_HZ, aw.KICK_ENVELOPE_S, aw.KICK_WINDOW_S, aw.KICK_HIT_SHARE, aw.KICK_REF_PERCENTILE)
      == (150.0, 0.002, 0.05, 0.3, 90))

try:
    import scipy.signal  # noqa: F401
    HAVE_SCIPY = True
except ImportError:
    HAVE_SCIPY = False

if not HAVE_SCIPY:
    print("  - skip: beat_kicks and the facet need scipy (the analyzer image has it)")
else:
    L = int(0.12 * SR)
    kick = np.sin(2 * np.pi * 55 * np.arange(L) / SR) * np.exp(-np.arange(L) / (0.04 * SR))
    hat_len = int(0.02 * SR)
    rng = np.random.default_rng(3)
    hat = rng.standard_normal(hat_len) * np.exp(-np.arange(hat_len) / (0.004 * SR))

    def track(kick_beats, gain=1.0, n=None, offset=0.0):
        """A kick (55 Hz, decaying) on each beat in `kick_beats`, a hi-hat on
        every off-beat and a held 80 Hz bass note under the whole track, all
        scaled by `gain`."""
        n = n or int(NBEATS * PERIOD * SR)
        y = 0.05 * np.sin(2 * np.pi * 80 * np.arange(n) / SR)
        for i, t in enumerate(exact + offset):
            a = int(round(t * SR))
            if a >= n:
                break
            if i in kick_beats:
                y[a:a + L] += 0.8 * kick[:max(0, min(L, n - a))]
            h = int(round((t + PERIOD / 2) * SR))
            if h < n:
                y[h:h + hat_len] += 0.3 * hat[:max(0, min(hat_len, n - h))]
        return (gain * y).astype(np.float32)

    # Four on the floor, with a 16-bar break (no kick) from beat 64 and the
    # kick back on beat 128, plus two half-bar breaks (beats 194-195, 210-211).
    kicked = {i for i in range(NBEATS) if not 64 <= i < 128 and i not in (194, 195, 210, 211)}
    want = [i in kicked for i in range(NBEATS)]
    print("beat_kicks")
    got = aw.beat_kicks(track(kicked), SR, exact)
    check("a kick on exactly the kicked beats", got == want,
          [i for i in range(NBEATS) if got[i] != want[i]])
    check("relative to the track: 26 dB quieter, the same beats",
          aw.beat_kicks(track(kicked, gain=0.05), SR, exact) == want)
    check("block filtering reads as the whole signal",
          aw.beat_kicks(track(kicked), SR, exact, block_s=10.0) == got)
    rises = aw.beat_kick_rises(track(kicked), SR, exact)
    check("a beat whose window runs past the audio reads no rise",
          aw.beat_kick_rises(track(kicked), SR, exact + 0.48)[-1] == 0.0
          and rises[-2] > 0, (rises[-2],))
    check("no beat: an empty answer", aw.beat_kicks(track(kicked), SR, []) == [])
    # A line off zero: its own beats.
    off = aw.beat_kicks(track(kicked, offset=0.25), SR, exact[:-1] + 0.25)
    check("a line anchored off zero reads its own beats", off == want[:-1],
          [i for i in range(NBEATS - 1) if off[i] != want[i]])

    print("half_bar_drop with the kicks")
    y = track(kicked)
    plain = aw.half_bar_drop(y, SR, 0.0, PERIOD, NBEATS - 1)
    check("not asked: the drop alone", set(plain) == {"beatMs", "jumpDb"}, plain)
    asked = aw.half_bar_drop(y, SR, 0.0, PERIOD, NBEATS - 1, kicks=True)
    check("asked: the same drop, and one character per beat",
          asked["beatMs"] == plain["beatMs"] and asked["jumpDb"] == plain["jumpDb"]
          and asked["kicks"] == "".join("1" if w else "0" for w in want), asked.get("kicks"))

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("  - skip: the facet decodes with ffmpeg (the analyzer image has it)")
    else:
        print("the half_bar_drop facet, asked for the kicks")
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "kicks.wav")
            pcm = np.clip(np.round(y * 32767), -32768, 32767).astype("<i2")
            with wave.open(path, "wb") as handle:
                handle.setparams((1, 2, SR, len(pcm), "NONE", "not compressed"))
                handle.writeframes(pcm.tobytes())
            source = aw.source_fingerprint(path, True)
            line = {"source": source, "anchorS": 0.0, "periodS": PERIOD, "lastK": NBEATS - 1}
            request = dict(path=path, complete=True, whole_beat_grid_opt_in=True,
                           facets=["half_bar_drop"], half_bar_drop_line=line, half_bar_drop_kicks=True)

            def analyze():
                return aw.analyze_facet_request(None, request)["facets"]["half_bar_drop"]

            with patch.object(aw, "get_downbeat_tracker", side_effect=AssertionError("unexpected inference")), \
                    patch.object(aw, "track_whole_grid", side_effect=AssertionError("unexpected inference")):
                ans = analyze()
                kicks = (ans.get("data", {}).get("half_bar_drop") or {}).get("kicks")
                check("ok, the kicks from the decoded file", ans["status"] == "ok" and kicks == asked["kicks"],
                      (ans.get("status"), kicks))
                request["half_bar_drop_kicks"] = "yes"
                ans = analyze()
                check("only a literal true asks for them", "kicks" not in ans["data"]["half_bar_drop"], ans)

if FAILED:
    print(f"✗ {len(FAILED)} check(s) failed")
    sys.exit(1)
print("✓ analyzer_kick_beats_test.py passed")
