#!/usr/bin/env python3
# Defect set for the clip verifier core (clip_qa.py, #2636): synthetic stem
# windows rendered into clips with ONE known defect each, plus the two false
# alarms the verifier must not raise (a clean render, and a vocal alone over a
# muted beat, which is a deliberate move and not an energy hole).
# Run: `python3 scripts/clip_qa_test.py` (exit 0 = pass), and via
# scripts/analyzer-python.test.ts as part of `npm test`.
#
# numpy is the ONE dependency and a missing one FAILS rather than skips: a skip
# reads as a pass in `npm test`. The run also counts the cases it executed
# against the list it expected, so a case that silently never runs fails too.
#
# The clips copy the legacy beat carry's shape (analyze_worker.render_transition):
# 120 BPM, six incoming bars of 2 s, the outgoing drum loop under the first
# four (its last bar fading), the incoming drums dropping on bar 4, two
# full-mix bars to the hand-off. The bounds asserted here are the test's own
# (does the metric see the defect?), never thresholds for air: those come
# later, from real distributions, in a policy module.

import json
import math
import os
import sys
import time

try:
    import numpy as np
except ImportError:
    print("FAIL: numpy is required for this suite (pip install numpy)")
    sys.exit(1)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import clip_qa  # noqa: E402

SR = 44100
BEAT = 0.5
BAR = 2.0
BARS = 6
CARRY_BARS = 4
CLIP_S = BARS * BAR
IN_BARS = [k * BAR for k in range(BARS + 1)]
G_LOOP = 10 ** (-3.0 / 20.0)  # the loop sits 3 dB under the new track

failures = 0
ran = []


def test(name, fn):
    global failures
    ran.append(name)
    try:
        fn()
        print(f"  ✓ {name}")
    except Exception as err:  # noqa: BLE001 — a failed assert is a reported case
        failures += 1
        print(f"  ✗ {name}\n      {err}")


# --- Synthetic stems --------------------------------------------------------

def zeros(sec):
    return np.zeros(int(round(sec * SR)))


def tone(sec, hz, amp):
    t = np.arange(int(round(sec * SR))) / SR
    return amp * np.sin(2 * np.pi * hz * t)


def lowpass(y, hz=150.0):
    """y with nothing above `hz` (raised-cosine roll-off from 0.6 x hz): a kick
    whose attack is band-limited, so the kick band's edges decide its timing."""
    f = np.fft.rfftfreq(y.shape[0], 1.0 / SR)
    h = np.ones_like(f)
    lo = 0.6 * hz
    h[f >= hz] = 0.0
    mid = (f > lo) & (f < hz)
    h[mid] = 0.5 * (1.0 + np.cos(np.pi * (f[mid] - lo) / (hz - lo)))
    return np.fft.irfft(np.fft.rfft(y) * h, n=y.shape[0])


def kicks(sec, start, end, offset=0.0, amp=0.5, beat=BEAT, band_limited=False):
    """A 55 Hz kick with a fast decay on every beat in [start, end)."""
    y = zeros(sec)
    hit_n = int(0.25 * SR)
    t = np.arange(hit_n) / SR
    hit = amp * np.sin(2 * np.pi * 55.0 * t) * np.exp(-t / 0.06)
    b = start
    while b < end - 1e-9:
        i = int(round((b + offset) * SR))
        if 0 <= i < y.shape[0]:
            m = min(hit_n, y.shape[0] - i)
            y[i:i + m] += hit[:m]
        b += beat
    return lowpass(y) if band_limited else y


def span(y, start, end):
    """y kept only inside [start, end) seconds."""
    out = np.zeros_like(y)
    i, j = int(round(start * SR)), int(round(end * SR))
    out[i:j] = y[i:j]
    return out


def mute(y, start, end):
    out = y.copy()
    out[int(round(start * SR)):int(round(end * SR))] = 0.0
    return out


def in_stems(sec):
    return {
        "drums": kicks(sec, 0.0, sec),
        "bass": tone(sec, 82.4, 0.15),
        "other": tone(sec, 440.0, 0.08) + tone(sec, 554.4, 0.08),
        "vocals": tone(sec, 659.3, 0.12),
    }


def out_stems(sec):
    return {
        "drums": kicks(sec, 0.0, sec),
        "bass": tone(sec, 98.0, 0.15),
        "other": tone(sec, 392.0, 0.08) + tone(sec, 493.9, 0.08),
        "vocals": tone(sec, 523.3, 0.12),
    }


def tiled_loop(loop_bar_sec):
    """The legacy carry's loop: one outgoing bar of loop_bar_sec (its own
    four kicks) tiled UNSTRETCHED into each incoming bar slot, restarted at
    every slot. A loop bar longer than the slot drifts later beat by beat."""
    beat = loop_bar_sec / 4.0
    bar = np.zeros(int(round(loop_bar_sec * SR)))
    hit_n = int(0.25 * SR)
    t = np.arange(hit_n) / SR
    hit = 0.5 * np.sin(2 * np.pi * 55.0 * t) * np.exp(-t / 0.06)
    for k in range(4):
        i = int(round(k * beat * SR))
        m = min(hit_n, bar.shape[0] - i)
        bar[i:i + m] += hit[:m]
    y = zeros(CLIP_S)
    for k in range(CARRY_BARS):
        b1, b2 = int(round(IN_BARS[k] * SR)), int(round(IN_BARS[k + 1] * SR))
        reps = int(np.ceil((b2 - b1) / bar.shape[0]))
        y[b1:b2] = np.tile(bar, reps)[:b2 - b1]
    return y


def render(*, loop_offset=0.0, loop_bar_sec=None, out_vocal=False, out_bass=False, in_gain=1.0, duck=1.0,
           mute_all=None, mute_beat=None, over_sample=False, out_tail_vocal=((0.0, 5.0),),
           out_before_gain=1.0, band_limited=False, bleed=None, in_vocal_span=None, in_vocal_drop_db=None,
           thin_vocal_bar=None, tail_swell=False, loop_pan=None, out_tail_bleed=False):
    """Build one clip the beat-carry way and return measure_clip's kwargs.
    Placed stems are mono except a panned loop; the clip is stereo."""
    head = in_stems(CLIP_S)
    if band_limited:
        head["drums"] = kicks(CLIP_S, 0.0, CLIP_S, band_limited=True)
    carry_end = IN_BARS[CARRY_BARS]
    in_vocals = head["vocals"]
    if in_vocal_span is not None:
        in_vocals = span(in_vocals, *in_vocal_span)
    if in_vocal_drop_db is not None:
        at, db = in_vocal_drop_db
        in_vocals = in_vocals.copy()
        in_vocals[int(round(at * SR)):] *= 10.0 ** (-db / 20.0)
    # Incoming: bass/other/vocals throughout, drums from the drop.
    in_placed = {
        "bass": head["bass"] * in_gain,
        "other": head["other"] * in_gain,
        "vocals": in_vocals * in_gain,
        "drums": span(head["drums"], carry_end, CLIP_S) * in_gain,
    }
    # Outgoing: the borrowed kick loop over the carry, the last bar fading.
    if loop_bar_sec is None:
        loop = kicks(CLIP_S, 0.0, carry_end, offset=loop_offset, band_limited=band_limited) * G_LOOP * duck
    else:
        loop = tiled_loop(loop_bar_sec) * G_LOOP * duck
    fade = np.ones(loop.shape[0])
    i, j = int(round(IN_BARS[CARRY_BARS - 1] * SR)), int(round(carry_end * SR))
    fade[i:j] = np.linspace(1.0, 0.0, j - i)
    fade[j:] = 0.0
    out_placed = {"drums": loop * fade}
    tail = out_stems(CLIP_S)
    if out_vocal:
        out_placed["vocals"] = span(tail["vocals"], 0.0, carry_end)
    if out_bass:
        out_placed["bass"] = span(tail["bass"], 0.0, carry_end)

    if mute_all is not None:
        for d in (in_placed, out_placed):
            for k in d:
                d[k] = mute(d[k], *mute_all)
        # What real stems leave in an emptied bar: a -60 dBFS vocal bleed or
        # reverb tail, or ordinary Demucs bass bleed in the drum stem.
        if bleed == "vocal":
            in_placed["vocals"] = in_placed["vocals"] + span(tone(CLIP_S, 659.3, 0.002), *mute_all)
        elif bleed == "drums":
            in_placed["drums"] = in_placed["drums"] + span(tone(CLIP_S, 82.4, 0.02), *mute_all)
        elif bleed == "drums_heavy":
            # A fifth of the kick's level, in the kick band: band ENERGY that
            # would carry the bar, with no onset in it.
            in_placed["drums"] = in_placed["drums"] + span(tone(CLIP_S, 82.4, 0.1), *mute_all)
    if mute_beat is not None:
        for d in (in_placed, out_placed):
            for k in d:
                if k != "vocals":
                    d[k] = mute(d[k], *mute_beat)
    if thin_vocal_bar is not None:
        # The beat and bass gone for a bar, a pad left, and the vocal a third
        # of its level under it: not upfront, so not a carry.
        for d in (in_placed, out_placed):
            for k in ("drums", "bass"):
                if k in d:
                    d[k] = mute(d[k], *thin_vocal_bar)
        v = in_placed["vocals"].copy()
        v[int(round(thin_vocal_bar[0] * SR)):int(round(thin_vocal_bar[1] * SR))] *= 1.0 / 3.0
        in_placed["vocals"] = v

    mono = sum(in_placed.values()) + sum(out_placed.values())
    clip = np.stack([mono, mono], axis=1)  # stereo, like the render
    if loop_pan == "right":
        # The loop panned hard right: its placed stem is stereo, and the left
        # channel of the clip has no kick at all.
        stereo_loop = np.stack([np.zeros_like(out_placed["drums"]), out_placed["drums"]], axis=1)
        clip = clip + stereo_loop - np.stack([out_placed["drums"]] * 2, axis=1)
        out_placed["drums"] = stereo_loop
    if over_sample:
        clip = clip.copy()
        clip[int(5.0 * SR)] = 1.2
    if tail_swell:
        # The clip's last second 6 dB up: a swell into the hand-off.
        clip = clip.copy()
        clip[-SR:] *= 2.0

    # The neighbours as they air: the outgoing track's last 4 s before the
    # cut, the incoming track's first 4 s after the hand-off.
    before = out_stems(4.0)
    after_full = in_stems(CLIP_S + 4.0)
    after = {k: v[int(CLIP_S * SR):] for k, v in after_full.items()}

    # The outgoing tail window (its own timeline): 10 s, the cut at 8 s. Sung
    # lines span `out_tail_vocal`: 0-5 s in a clean render.
    tail_win = out_stems(10.0)
    voc = zeros(10.0)
    for s0, s1 in out_tail_vocal:
        voc += span(tail_win["vocals"], s0, s1)
    if out_tail_bleed:
        # No line at all, only the vocal stem's bleed at -40 dB under a loud
        # mix: the #1125 false positive the mix floor exists for.
        voc = tail_win["vocals"] * 0.01
    tail_win["vocals"] = voc

    return {
        "clip": clip,
        "sr": SR,
        "out_placed": out_placed,
        "in_placed": in_placed,
        "in_drums_ref": head["drums"],
        "in_bars_sec": IN_BARS,
        "beats_per_bar": 4,
        "out_before": np.stack([sum(before.values()) * out_before_gain] * 2, axis=1),
        "in_after": np.stack([sum(after.values())] * 2, axis=1),
        "loop_duck": duck,
        "out_tail_stems": tail_win,
        "blend_start_sec": 8.0,
    }


def measure(**kw):
    args = render(**kw)
    clip = args.pop("clip")
    sr = args.pop("sr")
    return clip_qa.measure_clip(clip, sr, **args)


def show(name, qa):
    keys = sorted(qa)
    print(f"      {name}: " + ", ".join(f"{k}={qa[k]}" for k in keys))


def has(qa, key):
    assert key in qa, f"{key} absent; got {sorted(qa)}"
    return qa[key]


RESULTS = {}


def case(name, **kw):
    qa = measure(**kw)
    RESULTS[name] = qa
    show(name, qa)
    return qa


# --- False-alarm guards -----------------------------------------------------

def t_clean():
    qa = case("clean")
    # Identical kicks on both sides: no lag on any beat (F2: windows centred on
    # the beat; one starting on it read +1 ms here).
    assert has(qa, "kick_drift_ms") == 0.0 and has(qa, "kick_drift_median_ms") == 0.0, \
        f"kick drift {qa['kick_drift_ms']} / median {qa['kick_drift_median_ms']} on a clean carry"
    assert has(qa, "kick_drift_unmatched_segments") == 0 and has(qa, "kick_drift_grid_unmatched_segments") == 0
    # The loop has a kick on each of the carry's 16 beats and none after: every
    # one is measured, and no beat is counted twice.
    assert has(qa, "kick_drift_segments") == 16, f"{qa['kick_drift_segments']} beats measured, expected 16"
    # The grid has no attack to rise through the kick band: the 55 Hz kick's
    # rise reads one 0.998 ms frame late against it, on every beat, which in
    # the B - A sign (incoming minus outgoing) is the grid 1 ms early.
    assert has(qa, "kick_drift_grid_ms") == -1.0 and has(qa, "kick_drift_grid_median_ms") == -1.0, \
        f"grid drift {qa['kick_drift_grid_ms']} / median {qa['kick_drift_grid_median_ms']}"
    assert has(qa, "kick_drift_grid_segments") == 16, f"{qa['kick_drift_grid_segments']} grid beats, expected 16"
    assert has(qa, "vocal_overlap_sec") == 0.0, f"vocal overlap {qa['vocal_overlap_sec']}"
    assert has(qa, "bass_overlap_sec") == 0.0, f"bass overlap {qa['bass_overlap_sec']}"
    assert abs(has(qa, "level_step_db")) <= 1.5, f"level step {qa['level_step_db']}"
    expected_peak = round(20.0 * math.log10(float(np.abs(render()["clip"]).max())), 2)
    assert has(qa, "peak_dbfs") == expected_peak, f"peak {qa['peak_dbfs']} dBFS, expected {expected_peak}"
    assert has(qa, "samples_over_full_scale") == 0
    # Only the fading last carry bar has windows no kick onset carries, and
    # the pad, bass and vocal hold them up: no hole.
    assert has(qa, "energy_dip_db") < 1.0, f"energy dip {qa['energy_dip_db']}"
    assert has(qa, "energy_dip_judged_windows") > 0
    assert has(qa, "energy_dip_raw_db") < 1.0
    assert has(qa, "loop_duck_db") == 0.0
    assert has(qa, "out_vocal_at_blend_start") is False


def t_vocal_over_muted_beat():
    qa = case("vocal_over_muted_beat", mute_beat=(4.0, 6.0))
    # The case must actually be a deep raw dip, or it proves nothing about the
    # exemption.
    assert has(qa, "energy_dip_raw_db") >= 4.0, f"raw dip only {qa['energy_dip_raw_db']}: not a stripped beat"
    assert has(qa, "energy_dip_db") < 3.0, f"energy dip {qa['energy_dip_db']} flagged under an upfront vocal"


# --- One defect per clip ----------------------------------------------------

def t_kick_drift():
    # The loop (outgoing) 40 ms late is the incoming 40 ms early: B - A = -40,
    # the sign #2633's Hot Mix offset prints.
    qa = case("kick_drift_40ms", loop_offset=0.040)
    assert abs(has(qa, "kick_drift_ms") + 40.0) <= 5.0, f"kick drift {qa['kick_drift_ms']}, expected ~-40"
    assert abs(has(qa, "kick_drift_median_ms") + 40.0) <= 2.0, f"median {qa['kick_drift_median_ms']}, expected ~-40"
    # The grid reading sits ~1-3 ms further on this kick: a 55 Hz attack takes
    # that long to rise through the kick-band filter, and a grid pulse has no rise.
    assert abs(has(qa, "kick_drift_grid_ms") + 40.0) <= 5.0, f"grid drift {qa['kick_drift_grid_ms']}, expected ~-40"


def t_kick_drift_tiled():
    # The legacy wrap: a 2.057 s loop bar in 2 s slots puts beat k of every
    # slot k x 14.25 ms late, so the worst beat is ~43 ms and the first is on.
    qa = case("tiled_loop_bar_57ms_long", loop_bar_sec=BAR + 0.057)
    assert abs(has(qa, "kick_drift_ms") + 42.75) <= 5.0, f"kick drift {qa['kick_drift_ms']}, expected ~-43"
    # F4: beats read 0, -14.25, -28.5, -42.75 ms in every bar: the median is
    # ~-21.4, half the worst, which is why both are reported.
    assert abs(has(qa, "kick_drift_median_ms") + 21.4) <= 3.0, f"median {qa['kick_drift_median_ms']}, expected ~-21"


def t_kick_drift_early():
    qa = case("kick_drift_minus_40ms", loop_offset=-0.040)
    assert abs(has(qa, "kick_drift_ms") - 40.0) <= 5.0, f"kick drift {qa['kick_drift_ms']}, expected ~+40"


def t_vocal_overlap():
    qa = case("vocal_overlap", out_vocal=True)
    # Both vocals run the whole 8 s carry: seconds, not frames, and not doubled.
    assert abs(has(qa, "vocal_overlap_sec") - 8.0) <= 0.1, f"vocal overlap {qa['vocal_overlap_sec']}, expected 8"
    assert has(qa, "bass_overlap_sec") == 0.0


def t_bass_overlap():
    qa = case("bass_overlap", out_bass=True)
    assert abs(has(qa, "bass_overlap_sec") - 8.0) <= 0.1, f"bass overlap {qa['bass_overlap_sec']}, expected 8"
    assert has(qa, "vocal_overlap_sec") == 0.0


def t_level_step():
    qa = case("level_step_plus6", in_gain=2.0)
    # The clip's last 3 s are incoming material only (the loop has ended), all
    # doubled, against the same material undoubled: exactly +6.02 dB.
    assert abs(has(qa, "level_step_in_db") - 20.0 * math.log10(2.0)) <= 0.05, f"in step {qa['level_step_in_db']}, expected +6.02"
    # The larger step in size, with its sign: the out step moved too (5.38).
    assert has(qa, "level_step_db") == qa["level_step_in_db"], f"level step {qa['level_step_db']}"
    assert abs(has(qa, "level_step_out_db")) < qa["level_step_in_db"]


def t_level_step_out():
    # The outgoing neighbour 6 dB quieter, the clip unchanged: the out step
    # rises by exactly 20 log10 2 over the clean render's, and is the larger.
    clean = measure()
    qa = case("out_neighbour_minus6", out_before_gain=0.5)
    shift = has(qa, "level_step_out_db") - has(clean, "level_step_out_db")
    assert abs(shift - 20.0 * math.log10(2.0)) <= 0.02, f"out step moved {shift:.2f} dB, expected +6.02"
    assert has(qa, "level_step_db") == qa["level_step_out_db"], f"level step {qa['level_step_db']}"
    assert qa["level_step_in_db"] == clean["level_step_in_db"]


def t_peak():
    qa = case("over_full_scale", over_sample=True)
    # The 1.2 sample is the peak: 20 log10 1.2.
    assert has(qa, "peak_dbfs") == 1.58, f"peak {qa['peak_dbfs']} dBFS, expected +1.58"
    assert has(qa, "samples_over_full_scale") == 2  # the one sample, both channels


def t_energy_dip():
    qa = case("muted_bar", mute_all=(4.0, 6.0))
    # A silent window reads at the -70 LUFS floor, so the dip is the edge level
    # (about -14 LUFS here) less -70: ~56 dB. Above that is the FFT filter's
    # numerical residue read as loudness (it reaches -260 LUFS), never a level.
    assert 45.0 <= has(qa, "energy_dip_db") <= 60.0, f"energy dip {qa['energy_dip_db']}, expected ~56"
    # F2: the muted bar's four beats have a kick on neither side: 12 judged,
    # never a silent beat counted as matched.
    assert has(qa, "kick_drift_segments") == 12, f"{qa['kick_drift_segments']} beats, expected 12"
    # Nothing carries a silent bar, so the raw dip is the same number.
    assert has(qa, "energy_dip_raw_db") == qa["energy_dip_db"], f"raw dip {qa['energy_dip_raw_db']}"


def t_loop_duck():
    qa = case("loop_ducked_to_floor", duck=0.25)
    assert has(qa, "loop_duck_db") == -12.04, f"loop duck {qa['loop_duck_db']}"


def t_out_vocal_at_cut():
    qa = case("out_vocal_at_blend_start", out_tail_vocal=((0.0, 10.0),))
    assert has(qa, "out_vocal_at_blend_start") is True


def t_out_vocal_starts_before_cut():
    # A line that starts 1 s before the cut is replaced mid-word all the same.
    qa = clip_qa.out_vocal_at_blend_start(SR, render(out_tail_vocal=((7.0, 10.0),))["out_tail_stems"], 8.0)
    assert qa == {"out_vocal_at_blend_start": True}, f"{qa}"


def t_out_vocal_ends_before_cut():
    # A line that ends 1 s before the cut is whole: the window is around the
    # cut, not anywhere before it.
    qa = clip_qa.out_vocal_at_blend_start(SR, render(out_tail_vocal=((0.0, 7.0),))["out_tail_stems"], 8.0)
    assert qa == {"out_vocal_at_blend_start": False}, f"{qa}"


# --- Absent is not zero -----------------------------------------------------

def t_bare_clip():
    clip = render()["clip"]
    qa = clip_qa.measure_clip(clip, SR)
    assert set(qa) == {"peak_dbfs", "samples_over_full_scale"}, f"bare clip measured {sorted(qa)}"


def t_silent_clip():
    qa = clip_qa.measure_clip(np.zeros((SR * 4, 2)), SR)
    assert qa == {"samples_over_full_scale": 0}, f"silent clip: {qa}"
    assert clip_qa.measure_clip(np.zeros((0, 2)), SR) == {}


def t_silent_neighbour():
    args = render()
    args["in_after"] = np.zeros((SR * 4, 2))
    clip, sr = args.pop("clip"), args.pop("sr")
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert "level_step_in_db" not in qa, "a step against silence is not a measurement"
    assert "level_step_out_db" in qa and qa["level_step_db"] == qa["level_step_out_db"]


def t_no_bars_no_drift():
    args = render()
    args["in_bars_sec"] = []
    clip, sr = args.pop("clip"), args.pop("sr")
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert not any(k.startswith("kick_drift") for k in qa), f"drift without a grid: {sorted(qa)}"


def t_no_loop_kicks():
    # A loop with no kick in it: nothing confident to time, so no drift key.
    args = render()
    args["out_placed"] = {"drums": np.zeros(int(CLIP_S * SR))}
    clip, sr = args.pop("clip"), args.pop("sr")
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert "kick_drift_ms" not in qa and "kick_drift_grid_ms" not in qa, f"{sorted(qa)}"
    assert qa["vocal_overlap_sec"] == 0.0  # the rest still measured


def t_residue_is_not_kicks():
    # What separation leaves in an intro without drums (-46 dBFS), off the
    # loop's beat: it has onsets of its own, and none of them is a kick.
    def read(amp):
        args = render()
        args["in_drums_ref"] = kicks(CLIP_S, 0.0, CLIP_S, offset=0.13, amp=amp)
        clip, sr = args.pop("clip"), args.pop("sr")
        return clip_qa.measure_clip(clip, sr, **args)
    residue, quiet = read(0.005), read(0.03)
    assert "kick_drift_segments" not in residue and "kick_drift_unmatched_segments" not in residue, f"{sorted(residue)}"
    assert has(residue, "kick_drift_grid_segments") > 0  # the loop against the grid is still read
    # A quiet recording's kicks (-30 dBFS), 130 ms off: measured, and apart.
    assert has(quiet, "kick_drift_unmatched_segments") > 0, f"{quiet}"


def t_residue_carries_no_dip():
    # A pad with a hole in it, and only drum residue across the hole.
    pad = tone(8.0, 440.0, 0.2)
    pad[int(3 * SR):int(5 * SR)] *= 0.05
    residue = kicks(8.0, 0.0, 8.0, amp=0.005)
    qa = clip_qa.measure_clip(pad + residue, SR, out_placed={"drums": residue}, in_placed={})
    assert has(qa, "energy_dip_judged_windows") > 0 and has(qa, "energy_dip_db") > 15.0, f"{qa}"


def t_cut_outside_window():
    args = render()
    args["blend_start_sec"] = 30.0
    clip, sr = args.pop("clip"), args.pop("sr")
    assert "out_vocal_at_blend_start" not in clip_qa.measure_clip(clip, sr, **args)


def t_peak_value():
    # A half-scale sine peaks at -6.02 dBFS: the dB scale, not just its sign.
    qa = clip_qa.measure_clip(tone(2.0, 997.0, 0.5), SR)
    assert qa == {"samples_over_full_scale": 0, "peak_dbfs": -6.02}, f"{qa}"


def t_bad_duck():
    for duck in (None, 0.0, -1.0, True, "1"):
        assert clip_qa.loop_duck_metrics(duck) == {}, f"duck {duck!r} measured"


# --- The loudness meter itself ---------------------------------------------

def t_k_weighting_reference():
    # BS.1770: a 0 dBFS 997 Hz sine in one channel reads -3.01 LUFS.
    y = tone(10.0, 997.0, 1.0)
    p = clip_qa.k_weighted_power(y, SR)
    got = clip_qa.lufs(float(p[SR:-SR].mean()))
    assert abs(got + 3.01) <= 0.05, f"{got:.3f} LUFS, expected -3.01"


def t_timing():
    args = render()
    clip, sr = args.pop("clip"), args.pop("sr")
    t0 = time.perf_counter()
    clip_qa.measure_clip(clip, sr, **args)
    ms = (time.perf_counter() - t0) * 1000.0
    # Reported, not asserted: a busy test host would make a bound flaky. The
    # render window budget is measured on the analyzer when this is wired.
    print(f"      measure_clip on a {CLIP_S:.0f} s stereo clip at {SR} Hz: {ms:.0f} ms")


# --- Review round (F1-F10): each case failed on the round-one module --------

def args_of(**kw):
    args = render(**kw)
    return args.pop("clip"), args.pop("sr"), args


def t_f1_far_off_loop():
    # F1: a loop 120 ms off is the worst flam there is, past the +-80 ms
    # search. Every judged beat is UNMATCHED: measured, never absent.
    qa = case("loop_120ms_off", loop_offset=0.120)
    assert has(qa, "kick_drift_unmatched_segments") == 16, f"{qa.get('kick_drift_unmatched_segments')} unmatched"
    assert has(qa, "kick_drift_segments") == 0
    assert "kick_drift_ms" not in qa and "kick_drift_median_ms" not in qa, "no lag can be named"
    assert has(qa, "kick_drift_grid_unmatched_segments") == 16


def t_f5_offsets():
    # F5: 50 ms is inside the search (pins the +-80 ms cap from below); 90 ms
    # and a half beat (250 ms) are past it (pins it from above).
    qa = case("loop_50ms_late", loop_offset=0.050)
    assert abs(has(qa, "kick_drift_ms") + 50.0) <= 2.0, f"kick drift {qa['kick_drift_ms']}, expected ~-50"
    assert has(qa, "kick_drift_unmatched_segments") == 0
    # At a half beat the loop's last (faded) kick lands at 7.75 s, inside the
    # window of the incoming beat at 8.0 s: 17 judged beats, all unmatched.
    for off, judged in ((0.090, 16), (0.250, 17)):
        qa = case(f"loop_{int(off * 1000)}ms_late", loop_offset=off)
        assert "kick_drift_ms" not in qa, f"{off}: read {qa.get('kick_drift_ms')}"
        assert has(qa, "kick_drift_segments") == 0
        assert has(qa, "kick_drift_unmatched_segments") == judged, f"{off}: {qa.get('kick_drift_unmatched_segments')}"


def t_f5_band_limited_kick():
    # F5: a kick with nothing above 150 Hz, so only the kick band can time it.
    qa = case("band_limited_kick_40ms", loop_offset=0.040, band_limited=True)
    assert abs(has(qa, "kick_drift_ms") + 40.0) <= 3.0, f"kick drift {qa['kick_drift_ms']}, expected ~-40"
    assert has(qa, "kick_drift_segments") == 16


def t_f5_fast_tempo():
    # F5: in 0.48 s bars of four 120 ms beats the 80 ms search is cut to 45%
    # of a beat (54 ms), so a loop 50 ms late is read as its own kick 50 ms
    # late, never as the neighbouring kick 70 ms early, which a wider search
    # would reach first.
    beat, bar, sec = 0.12, 0.48, 6.0
    ref = kicks(sec, 0.0, sec, beat=beat)
    loop = kicks(sec, 0.0, sec, offset=0.050, beat=beat) * G_LOOP
    clip = np.stack([ref + loop] * 2, axis=1)
    qa = clip_qa.measure_clip(clip, SR, out_placed={"drums": loop}, in_placed={}, in_drums_ref=ref,
                              in_bars_sec=[k * bar for k in range(int(sec / bar) + 1)], beats_per_bar=4)
    show("fast_tempo_50ms_late", qa)
    assert abs(has(qa, "kick_drift_median_ms") + 50.0) <= 3.0, f"median {qa['kick_drift_median_ms']}, expected ~-50"
    assert abs(has(qa, "kick_drift_ms") + 50.0) <= 3.0, f"worst {qa['kick_drift_ms']}, expected ~-50"


def t_f5_panned_loop():
    # F5: the loop panned hard right. Timing reads every channel.
    qa = case("loop_panned_right_40ms", loop_offset=0.040, loop_pan="right")
    assert abs(has(qa, "kick_drift_ms") + 40.0) <= 5.0, f"kick drift {qa.get('kick_drift_ms')}"


def t_f3_vocal_bleed():
    # F3: every stem muted for a bar but a -60 dBFS vocal bleed. The vocal is
    # all that is left (share 1.0), but 40 dB under the edges: not a carry.
    qa = case("muted_bar_vocal_bleed", mute_all=(4.0, 6.0), bleed="vocal")
    assert has(qa, "energy_dip_raw_db") >= 30.0
    assert has(qa, "energy_dip_db") == qa["energy_dip_raw_db"], f"dip {qa['energy_dip_db']} forgiven by bleed"


def t_f3_drum_bleed():
    # F3: the same bar with bass bleed in the drum stem: band energy, no onset.
    qa = case("muted_bar_drum_bleed", mute_all=(4.0, 6.0), bleed="drums")
    assert has(qa, "energy_dip_raw_db") >= 15.0
    assert has(qa, "energy_dip_db") == qa["energy_dip_raw_db"], f"dip {qa['energy_dip_db']} forgiven by bleed"


def t_f3_heavy_drum_bleed():
    # F3: bass bleed at a fifth of the kick's level: enough band energy to
    # pass any level test, and no onset, so still no carry.
    qa = case("muted_bar_heavy_drum_bleed", mute_all=(4.0, 6.0), bleed="drums_heavy")
    assert has(qa, "energy_dip_raw_db") >= 6.0, f"raw {qa['energy_dip_raw_db']}"
    assert has(qa, "energy_dip_db") == qa["energy_dip_raw_db"], f"dip {qa['energy_dip_db']} forgiven by bleed"


def t_f4_short_loop_bar():
    # F4: a loop bar 57 ms SHORT, tiled: the loop's beats run 0, 14, 29, 43 ms
    # early, and each later slot starts with the wrap fragment's kick 57 ms
    # early beside the restart (a real flam). In B - A the incoming is that
    # much late: worst +57, median +28.9; a mean would be +32.
    qa = case("tiled_loop_bar_57ms_short", loop_bar_sec=BAR - 0.057)
    assert abs(has(qa, "kick_drift_ms") - 57.0) <= 3.0, f"worst {qa['kick_drift_ms']}, expected ~+57"
    assert abs(has(qa, "kick_drift_median_ms") - 28.9) <= 1.5, f"median {qa['kick_drift_median_ms']}, expected ~+28.9"


def t_f5_band_empty():
    # A loop and drums with nothing in the kick band at all (a Hann-windowed
    # 20 ms 2 kHz burst on every beat, its sidelobes far under -80 dB by
    # 200 Hz): nothing to time, so no kick key, not a reading off the FFT's
    # residue.
    clip, sr, args = args_of()
    burst_n = int(0.02 * SR)
    burst = tone(0.02, 2000.0, 0.3)[:burst_n] * np.hanning(burst_n)
    click = zeros(CLIP_S)
    for k in range(1, int(CLIP_S / BEAT) - 1):
        i = int(round(k * BEAT * SR))
        click[i:i + burst_n] += burst
    args["out_placed"] = {"drums": click}
    args["in_drums_ref"] = click
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert not any(k.startswith("kick_drift") for k in qa), f"{sorted(k for k in qa if 'kick' in k)}"


def t_f5_thin_vocal():
    # F5: beat and bass gone for a bar, a pad left, the vocal at a third under
    # it. The vocal is a minority of the window: the dip is a dip.
    qa = case("thin_vocal_under_pad", thin_vocal_bar=(4.0, 6.0))
    assert has(qa, "energy_dip_raw_db") >= 3.0, f"raw {qa['energy_dip_raw_db']}: not a stripped bar"
    assert has(qa, "energy_dip_db") == qa["energy_dip_raw_db"], f"dip {qa['energy_dip_db']}"


def t_f5_hole_in_edge():
    # F5: a hole inside the first second is the edge's own level, not a dip
    # between the edges (pins EDGE_S and the scan's start).
    qa = case("hole_in_first_second", mute_all=(0.3, 0.7))
    assert has(qa, "energy_dip_raw_db") < 3.0, f"raw {qa['energy_dip_raw_db']}"


def t_f5_in_vocal_halfway():
    # F5: the outgoing vocal through the 8 s carry, the incoming one stopping
    # at 4 s: they overlap 4 s, not 8 (pins the incoming side of the AND).
    qa = case("in_vocal_stops_halfway", out_vocal=True, in_vocal_span=(0.0, 4.0))
    assert abs(has(qa, "vocal_overlap_sec") - 4.0) <= 0.1, f"vocal overlap {qa['vocal_overlap_sec']}, expected 4"


def t_f5_in_vocal_drops():
    # F5: the incoming vocal 10 dB down from 4 s is still a vocal (0.32 of its
    # own loud level, over the 0.15 gate): the overlap stays 8 s.
    qa = case("in_vocal_drops_10db", out_vocal=True, in_vocal_drop_db=(4.0, 10.0))
    assert abs(has(qa, "vocal_overlap_sec") - 8.0) <= 0.1, f"vocal overlap {qa['vocal_overlap_sec']}, expected 8"


def t_f5_silent_overlap():
    # F5: nothing anywhere: no stem clears the gate's absolute floor.
    z = zeros(4.0)
    qa = clip_qa.measure_clip(np.zeros((z.shape[0], 2)), SR, out_placed={"vocals": z}, in_placed={"vocals": z})
    assert qa.get("vocal_overlap_sec") == 0.0 and qa.get("bass_overlap_sec") == 0.0, f"{qa}"


def t_f5_stereo_loudness():
    # F5: BS.1770 sums channels. A 0 dBFS 997 Hz sine in L only reads -3.01
    # LUFS; in both L and R, 0.00.
    y = tone(10.0, 997.0, 1.0)
    for chans, want in (([y, np.zeros_like(y)], -3.01), ([y, y], 0.0)):
        p = clip_qa.k_weighted_power(np.stack(chans, axis=1), SR)
        got = clip_qa.lufs(float(p[SR:-SR].mean()))
        assert abs(got - want) <= 0.05, f"{got:.3f} LUFS, expected {want}"


def t_f5_short_term_window():
    # F5: the clip's last second 6 dB up. Over the 3 s short-term window that
    # is 10 log10((2 + 4) / 3) = +3.01 dB, not the +6.02 a shorter one reads.
    qa = case("swell_in_last_second", tail_swell=True)
    assert abs(has(qa, "level_step_in_db") - 3.01) <= 0.05, f"in step {qa['level_step_in_db']}, expected +3.01"


def t_f5_breath_at_cut():
    # F5: two lines with a breath around the cut (sung to 7.6 s, again from
    # 8.4 s): nothing is sung within 250 ms of it.
    qa = clip_qa.out_vocal_at_blend_start(SR, render(out_tail_vocal=((0.0, 7.6), (8.4, 10.0)))["out_tail_stems"], 8.0)
    assert qa == {"out_vocal_at_blend_start": False}, f"{qa}"


def t_f5_line_starts_before_cut():
    # F5: a line starting 0.6 s before the cut is at it; one starting 0.2 s
    # AFTER it fills only ~10% of the window, under the 50% share.
    stems = render(out_tail_vocal=((7.4, 10.0),))["out_tail_stems"]
    assert clip_qa.out_vocal_at_blend_start(SR, stems, 8.0) == {"out_vocal_at_blend_start": True}
    stems = render(out_tail_vocal=((8.2, 10.0),))["out_tail_stems"]
    assert clip_qa.out_vocal_at_blend_start(SR, stems, 8.0) == {"out_vocal_at_blend_start": False}


def t_f5_tail_bleed():
    # F5: only the vocal stem's -40 dB bleed under a loud mix (#1125). Its own
    # level would gate it in; the mix floor keeps it out.
    stems = render(out_tail_bleed=True)["out_tail_stems"]
    assert clip_qa.out_vocal_at_blend_start(SR, stems, 8.0) == {"out_vocal_at_blend_start": False}


def t_f4_metre_unknown():
    # F4: no beats_per_bar, no kick drift at all (never an assumed 4/4); the
    # rest is measured as before.
    clip, sr, args = args_of(loop_offset=0.040)
    args["beats_per_bar"] = None
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert not any(k.startswith("kick_drift") for k in qa), f"{sorted(qa)}"
    assert "vocal_overlap_sec" in qa and "level_step_db" in qa
    for bad in (0, 3.5, True, "4", 99):
        args["beats_per_bar"] = bad
        assert not any(k.startswith("kick_drift") for k in clip_qa.measure_clip(clip, sr, **args)), f"{bad!r}"


def t_f6_non_finite():
    # F6: a NaN in the clip leaves out every metric that reads the clip (never
    # zeros), an inf never reaches JSON as Infinity, and a NaN stem leaves out
    # only the metrics that read that stem.
    clip, sr, args = args_of()
    nan_clip = clip.copy()
    nan_clip[SR] = np.nan
    qa = clip_qa.measure_clip(nan_clip, sr, **args)
    for k in ("samples_over_full_scale", "peak_dbfs", "vocal_overlap_sec", "bass_overlap_sec",
              "level_step_db", "energy_dip_db"):
        assert k not in qa, f"{k} read off a NaN clip: {qa.get(k)}"
    assert "kick_drift_ms" in qa and "loop_duck_db" in qa  # they never read the clip
    inf_clip = clip.copy()
    inf_clip[SR] = np.inf
    qa = clip_qa.measure_clip(inf_clip, sr, **args)
    assert "peak_dbfs" not in qa, f"peak {qa.get('peak_dbfs')}"
    json.dumps(qa, allow_nan=False)
    args["out_placed"] = dict(args["out_placed"], vocals=np.full(clip.shape[0], np.nan))
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert "vocal_overlap_sec" not in qa, f"vocal overlap {qa.get('vocal_overlap_sec')} off a NaN stem"
    assert "bass_overlap_sec" in qa
    for bad in (float("nan"), float("inf")):
        assert clip_qa.loop_duck_metrics(bad) == {}


def t_f7_mono_neighbour():
    # F7: a mono incoming neighbour against the stereo clip is duplicated, as
    # the render's to_stereo does: the clean step stays 0.0, not 3.01.
    clip, sr, args = args_of()
    args["in_after"] = args["in_after"][:, 0]
    qa = clip_qa.measure_clip(clip, sr, **args)
    assert has(qa, "level_step_in_db") == 0.0, f"in step {qa['level_step_in_db']}"
    args["in_after"] = np.zeros((SR * 4, 6))  # 5.1 against stereo: no reading
    args["in_after"][:, 0] = tone(4.0, 440.0, 0.3)
    assert "level_step_in_db" not in clip_qa.measure_clip(clip, sr, **args)


def t_f9_all_carried():
    # F9: a clip with a kick in every window has nothing to judge: the dip
    # reads 0.0 over 0 judged windows, and the count says so.
    beat_kicks = kicks(6.0, 0.0, 6.0, beat=0.25)
    qa = clip_qa.measure_clip(np.stack([beat_kicks] * 2, axis=1), SR,
                              out_placed={"drums": beat_kicks}, in_placed={})
    assert has(qa, "energy_dip_judged_windows") == 0, f"{qa.get('energy_dip_judged_windows')} judged"
    assert qa["energy_dip_db"] == 0.0


def t_judged_window_count():
    # A 4 s pad with no kick and no vocal: every 400 ms window between the 1 s
    # edges is judged, one per 100 ms: (4 - 2 x 1 - 0.4) / 0.1 + 1 = 17.
    pad = tone(4.0, 440.0, 0.2)
    qa = clip_qa.measure_clip(np.stack([pad] * 2, axis=1), SR, out_placed={}, in_placed={"other": pad})
    assert has(qa, "energy_dip_judged_windows") == 17, f"{qa['energy_dip_judged_windows']} judged, expected 17"
    assert has(qa, "energy_dip_db") == 0.0


def t_f10_degenerate_grid():
    # F10: bars of a few ms, or of 0.2 s, are not a grid: nothing is read.
    clip, sr, args = args_of()
    for bars in ([0.0, 0.005, 0.01], [k * 0.2 for k in range(61)]):
        args["in_bars_sec"] = bars
        qa = clip_qa.measure_clip(clip, sr, **args)
        assert not any(k.startswith("kick_drift") for k in qa), f"{bars[:3]}: {sorted(k for k in qa if 'kick' in k)}"


# --- The renders' guarded entry point (#2640 step 5) ------------------------

def t_limit():
    clip = np.full((SR, 2), 0.1)
    assert has(clip_qa.measure_clip(clip, SR, limit_scale=1.0), "limit_db") == 0.0
    qa = clip_qa.measure_clip(clip, SR, limit_scale=0.5)
    assert has(qa, "limit_db") == -6.02, qa["limit_db"]
    for bad in (None, 0.0, -0.5, 1.5, float("nan"), True, "0.5"):
        assert "limit_db" not in clip_qa.measure_clip(clip, SR, limit_scale=bad), f"{bad!r}"


def t_guarded_ok():
    clip = np.full((SR, 2), 0.1)
    qa = clip_qa.measure_clip_guarded(lambda: {"clip": clip, "sr": SR, "loop_duck": 0.5})
    assert qa is not None and qa["loop_duck_db"] == -6.02, qa
    assert isinstance(qa["measure_ms"], float) and qa["measure_ms"] >= 0.0, qa
    # JSON as the worker emits it: plain numbers and bools only.
    json.dumps(qa, allow_nan=False)


def t_guarded_error():
    logged = []
    saved = clip_qa.measure_clip
    clip_qa.measure_clip = lambda *a, **k: 1 / 0
    try:
        qa = clip_qa.measure_clip_guarded(lambda: {"clip": np.zeros((10, 2)), "sr": SR}, log=logged.append)
    finally:
        clip_qa.measure_clip = saved
    assert qa is None, qa
    assert len(logged) == 1 and "failed" in logged[0], logged
    # Building the inputs is guarded the same way.
    logged.clear()
    assert clip_qa.measure_clip_guarded(lambda: {}["clip"], log=logged.append) is None
    assert len(logged) == 1 and "failed" in logged[0], logged


def t_guarded_overrun():
    # An overrun answers at its budget, not when the measurement ends, and
    # the inputs' assembly counts against the budget too.
    logged = []
    started = time.monotonic()
    slow = lambda: (time.sleep(0.5), {"clip": np.zeros((10, 2)), "sr": SR})[1]  # noqa: E731
    qa = clip_qa.measure_clip_guarded(slow, log=logged.append, budget_s=0.05)
    waited = time.monotonic() - started
    assert qa is None, qa
    assert waited < 0.3, f"waited {waited:.2f}s past a 0.05 s budget"
    assert len(logged) == 1 and "overran" in logged[0], logged


def t_guarded_no_budget():
    logged = []
    called = []
    qa = clip_qa.measure_clip_guarded(lambda: called.append(1), log=logged.append, budget_s=None)
    assert qa is None and not called, (qa, called)
    assert len(logged) == 1 and "no time left" in logged[0], logged


def t_guarded_bad_logger():
    # A logger that throws is swallowed too: nothing reaches the render.
    def bad(_message):
        raise RuntimeError("log down")
    assert clip_qa.measure_clip_guarded(lambda: 1 / 0, log=bad) is None


def t_budget_for():
    now = time.monotonic()
    # No deadline from the caller: no measurement (an older controller).
    for bad in (None, True, "9000", float("nan"), float("inf")):
        assert clip_qa.budget_for(bad, now) is None, bad
    # Capped at QA_BUDGET_S, and never into the margin the answer needs.
    assert clip_qa.budget_for(60_000, now) == clip_qa.QA_BUDGET_S
    left = clip_qa.budget_for(3_000, now)
    assert abs(left - (3.0 - clip_qa.QA_MARGIN_S)) < 0.05, left
    # A render that already spent its time leaves nothing worth starting.
    assert clip_qa.budget_for(3_000, now - 2.0) is None
    assert clip_qa.budget_for(500, now) is None


CASES = [
    ("clean render passes", t_clean),
    ("a vocal alone over a muted beat is no energy dip", t_vocal_over_muted_beat),
    ("loop drums 40 ms late: kick drift ~-40 ms (B - A)", t_kick_drift),
    ("loop drums 40 ms early: kick drift ~+40 ms (B - A)", t_kick_drift_early),
    ("a loop bar 57 ms long tiled unstretched: worst beat ~-43 ms", t_kick_drift_tiled),
    ("both vocal stems through the carry: vocal overlap", t_vocal_overlap),
    ("both bass stems through the carry: bass overlap", t_bass_overlap),
    ("incoming side +6 dB: level step", t_level_step),
    ("outgoing neighbour -6 dB: out level step", t_level_step_out),
    ("a sample over full scale: peak", t_peak),
    ("every stem muted for a bar: energy dip", t_energy_dip),
    ("loop ducked to its floor: loop duck -12 dB", t_loop_duck),
    ("outgoing vocal sung through the cut: out_vocal_at_blend_start", t_out_vocal_at_cut),
    ("an outgoing line starting 1 s before the cut is at the cut", t_out_vocal_starts_before_cut),
    ("an outgoing line ending 1 s before the cut is not", t_out_vocal_ends_before_cut),
    ("a bare clip measures only its peak", t_bare_clip),
    ("a silent clip has no peak in dB, an empty one nothing", t_silent_clip),
    ("a silent neighbour leaves that level step absent", t_silent_neighbour),
    ("no bar grid, no kick drift", t_no_bars_no_drift),
    ("a loop with no kick leaves kick drift absent", t_no_loop_kicks),
    ("drums too quiet to be kicks are not timed, and quiet kicks still are", t_residue_is_not_kicks),
    ("drum residue does not carry an energy dip", t_residue_carries_no_dip),
    ("a cut outside the tail window is not judged", t_cut_outside_window),
    ("a half-scale sine peaks at -6.02 dBFS", t_peak_value),
    ("a missing or malformed duck is absent", t_bad_duck),
    ("K-weighting reads a 997 Hz 0 dBFS sine at -3.01 LUFS", t_k_weighting_reference),
    ("F1: a loop 120 ms off is unmatched, never absent", t_f1_far_off_loop),
    ("F5: 50 ms is read; 90 and 250 ms are past the search", t_f5_offsets),
    ("F5: a band-limited kick 40 ms late", t_f5_band_limited_kick),
    ("F5: at a fast tempo the search stays inside the beat", t_f5_fast_tempo),
    ("F5: a loop panned hard right is timed", t_f5_panned_loop),
    ("F3: vocal bleed in an emptied bar does not excuse the hole", t_f3_vocal_bleed),
    ("F3: bass bleed in the drum stem does not excuse the hole", t_f3_drum_bleed),
    ("F3: heavy bass bleed (band energy, no onset) does not excuse the hole", t_f3_heavy_drum_bleed),
    ("F4: a loop bar 57 ms short: worst +57 ms, median +28.9 ms (B - A)", t_f4_short_loop_bar),
    ("a kick band with nothing in it reads no kick drift", t_f5_band_empty),
    ("F5: a thin vocal under a pad does not excuse a stripped bar", t_f5_thin_vocal),
    ("F5: a hole inside the first second belongs to the edge", t_f5_hole_in_edge),
    ("F5: the incoming vocal stopping halfway overlaps 4 s", t_f5_in_vocal_halfway),
    ("F5: an incoming vocal 10 dB down still overlaps", t_f5_in_vocal_drops),
    ("F5: silent stems never clear the gate", t_f5_silent_overlap),
    ("F5: loudness sums channels (L only -3.01, L+R 0.00 LUFS)", t_f5_stereo_loudness),
    ("F5: a swell in the last second reads over 3 s", t_f5_short_term_window),
    ("F5: a breath around the cut is not a line at it", t_f5_breath_at_cut),
    ("F5: a line from 0.6 s before the cut is at it; from 0.2 s after, not", t_f5_line_starts_before_cut),
    ("F5: vocal-stem bleed under a loud mix is not a line at the cut", t_f5_tail_bleed),
    ("F4: no metre, no kick drift; a bad metre is no metre", t_f4_metre_unknown),
    ("F6: NaN and inf leave their metrics out", t_f6_non_finite),
    ("F7: a mono neighbour is duplicated; 5.1 against stereo is not read", t_f7_mono_neighbour),
    ("F9: a fully carried clip reads 0.0 over 0 judged windows", t_f9_all_carried),
    ("a steady pad judges all 17 dip windows", t_judged_window_count),
    ("F10: a degenerate grid reads no kick drift", t_f10_degenerate_grid),
    ("limit_db is the render's deepest fitting gain, absent when unsaid", t_limit),
    ("guarded: a reading carries measure_ms and is plain JSON", t_guarded_ok),
    ("guarded: an error is logged and answers None", t_guarded_error),
    ("guarded: an overrun answers None at its budget, inputs included", t_guarded_overrun),
    ("guarded: a throwing logger is swallowed", t_guarded_bad_logger),
    ("guarded: no budget, no measurement and nothing built", t_guarded_no_budget),
    ("budget_for: the caller's deadline less the margin, capped; none without one", t_budget_for),
    ("timing", t_timing),
]

print("clip_qa (clip verifier core, #2636)")
for name, fn in CASES:
    test(name, fn)

if len(ran) != len(CASES):
    failures += 1
    print(f"  ✗ ran {len(ran)} of {len(CASES)} cases")

if failures:
    print(f"FAIL: {failures} case(s)")
    sys.exit(1)
print(f"OK: {len(CASES)} cases")
