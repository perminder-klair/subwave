#!/usr/bin/env python3
# The half-bar drop on a whole-track grid (analyze_worker.py drop_beat,
# half_bar_drop and the `half_bar_drop` facet).
# Run: `npm test -- analyzer-python` (one of the shim's SUITES), or
# `python3 scripts/analyzer_half_bar_drop_test.py` (exit 0 = pass).
#
# Why this is pinned:
#
#   * A whole-track grid whose downbeats split between beat 1 and beat 3 (the
#     half-bar case, decided by the controller's fit, src/music/grid-fit.ts)
#     needs the track's drop, a bass measurement on the audio, to place its
#     bar line. The detector finds the beat where the low end jumps and how
#     far; the controller applies the 15 dB rule (placeHalfBar).
#   * The facet measures ONLY the drop, on the grid line the controller sends:
#     Beat This never runs and no beat comes back, so a stored grid's beats
#     cannot move. It refuses a line for another recording.
#
# The detector needs scipy (the analyzer image has it, through librosa), and
# the facet also ffmpeg: those checks skip without them (the host's python).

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

print("the request's grid line")
check("a line: (anchor, period, last beat index)",
      aw.half_bar_drop_line({"anchorS": 0.25, "periodS": 0.5, "lastK": 255}) == (0.25, 0.5, 255))
check("an anchor a hair before 0 (a fitted line through a beat at 0 ms)",
      aw.half_bar_drop_line({"anchorS": -0.0004, "periodS": 0.5, "lastK": 255}) == (-0.0004, 0.5, 255))
for bad in (None, {}, {"anchorS": 0, "periodS": 0, "lastK": 10}, {"anchorS": float("inf"), "periodS": 0.5, "lastK": 10},
            {"anchorS": 0, "periodS": 0.5, "lastK": 1.5}, {"anchorS": 0, "periodS": 0.5, "lastK": -1},
            {"anchorS": True, "periodS": 0.5, "lastK": 10}, {"anchorS": 0, "periodS": float("nan"), "lastK": 10},
            {"anchorS": 0, "periodS": 0.5, "lastK": aw.HALF_BAR_DROP_MAX_BEATS}):
    try:
        aw.half_bar_drop_line(bad)
        check(f"refused: {bad}", False)
    except ValueError:
        check(f"refused: {bad}", True)

try:
    import scipy.signal  # noqa: F401
    HAVE_SCIPY = True
except ImportError:
    HAVE_SCIPY = False

if not HAVE_SCIPY:
    print("  - skip: drop_beat and the facet need scipy (the analyzer image has it)")
else:
    def low_end(drop_k, low=0.05, high=0.5, n=None, offset=0.0):
        """A 60 Hz decaying burst on every beat (`offset` s after the grid's
        zero), `low` before beat drop_k and `high` from it (None: `low`
        throughout)."""
        n = n or int(NBEATS * PERIOD * SR)
        y = np.zeros(n, dtype=np.float64)
        L = int(0.1 * SR)
        burst = np.sin(2 * np.pi * 60 * np.arange(L) / SR) * np.exp(-np.arange(L) / (0.03 * SR))
        for i, t in enumerate(exact + offset):
            a = int(round(t * SR))
            if a >= n:
                break
            amp = high if drop_k is not None and i >= drop_k else low
            y[a:a + L] += amp * burst[:max(0, min(L, n - a))]
        return y.astype(np.float32)

    print("drop_beat")
    for k in (128, 127, 129):
        k_hat, jump = aw.drop_beat(low_end(k), SR, exact)
        check(f"drop at beat {k}: found on it", k_hat == k, k_hat)
        check(f"drop at beat {k}: a 20 dB jump", jump is not None and abs(jump - 20.0) < 1.5, jump)
    k_hat, jump = aw.drop_beat(low_end(None), SR, exact)
    check("no drop: a jump near 0 dB", jump is not None and abs(jump) < 1.0, (k_hat, jump))
    short = exact[:120]  # 60 s: no beat 45 s from both ends
    check("too short: (None, None)", aw.drop_beat(low_end(None, n=int(60 * SR)), SR, short) == (None, None),
          aw.drop_beat(low_end(None, n=int(60 * SR)), SR, short))
    y = low_end(128)
    whole = aw.beat_low_db(y, SR, exact, block_s=1e9)
    blocks = aw.beat_low_db(y, SR, exact, block_s=10.0)
    check("block filtering reads as the whole signal (0.01 dB)", float(np.max(np.abs(whole - blocks))) < 0.01,
          float(np.max(np.abs(whole - blocks))))

    print("half_bar_drop: on the controller's grid line")
    for k in (128, 129, 130, 127):
        got = aw.half_bar_drop(low_end(k), SR, 0.0, PERIOD, NBEATS - 1)
        check(f"drop at beat {k}: its time in ms and the jump to 2 places",
              got["beatMs"] == round(exact[k] * 1000) and abs(got["jumpDb"] - 20.0) < 1.5
              and got["jumpDb"] == round(got["jumpDb"], 2), got)
    # The line's own anchor: beats a quarter second in, the drop read on them.
    got = aw.half_bar_drop(low_end(129, offset=0.25), SR, 0.25, PERIOD, NBEATS - 2)
    check("a line anchored off zero: the drop on its own beats",
          got["beatMs"] == round((0.25 + exact[129]) * 1000) and abs(got["jumpDb"] - 20.0) < 1.5, got)
    got = aw.half_bar_drop(low_end(None), SR, 0.0, PERIOD, NBEATS - 1)
    check("no clear drop: a weak jump, still reported (the controller keeps the bars held)",
          got["jumpDb"] is not None and abs(got["jumpDb"]) < 1.0, got)
    check("a line too short for a drop: both None",
          aw.half_bar_drop(low_end(128), SR, 0.0, PERIOD, 40) == {"beatMs": None, "jumpDb": None})

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("  - skip: the facet decodes with ffmpeg (the analyzer image has it)")
    else:
        print("the half_bar_drop facet")
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "half-bar.wav")
            audio = low_end(129)
            pcm = np.clip(np.round(audio * 32767), -32768, 32767).astype("<i2")
            with wave.open(path, "wb") as handle:
                handle.setparams((1, 2, SR, len(pcm), "NONE", "not compressed"))
                handle.writeframes(pcm.tobytes())
            source = aw.source_fingerprint(path, True)
            line = {"source": source, "anchorS": 0.0, "periodS": PERIOD, "lastK": NBEATS - 1}
            request = dict(path=path, complete=True, whole_beat_grid_opt_in=True,
                           facets=["half_bar_drop"], half_bar_drop_line=line)

            def analyze():
                return aw.analyze_facet_request(None, request)["facets"]["half_bar_drop"]

            # Beat This must never run: the stored grid's beats stay as they are.
            with patch.object(aw, "get_downbeat_tracker", side_effect=AssertionError("unexpected inference")), \
                    patch.object(aw, "track_whole_grid", side_effect=AssertionError("unexpected inference")):
                ans = analyze()
                check("ok, the drop only", ans["status"] == "ok" and set(ans["data"]) == {"half_bar_drop"}, ans)
                drop = ans.get("data", {}).get("half_bar_drop") or {}
                check("the drop beat and its jump, from the decoded file",
                      drop.get("beatMs") == round(exact[129] * 1000) and abs(drop.get("jumpDb", 0) - 20.0) < 1.5, drop)
                line["source"] = dict(source, sha256="0" * 64)
                check("a line for another recording: failed", analyze()["status"] == "failed")
                line["source"] = source
                del line["periodS"]
                check("a malformed line: failed", analyze()["status"] == "failed")
                del request["half_bar_drop_line"]
                check("no line: failed", analyze()["status"] == "failed")

if FAILED:
    print(f"✗ {len(FAILED)} check(s) failed")
    sys.exit(1)
print("✓ analyzer_half_bar_drop_test.py passed")
