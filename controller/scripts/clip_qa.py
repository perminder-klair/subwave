"""Clip verifier core (#2636, step 2 of #2640): measurements over one rendered
stem-blend clip, taken on the arrays the render already holds in memory.

numpy is the ONLY dependency: no torch, no librosa, no scipy, no audio files.
Every metric function is pure. The two stem renders call it through
`measure_clip_guarded` (#2640 step 5: Stem Blend and Stem Beats), AFTER the clip is written, and only log what
it returns (#2636 rollout step 1). The thresholds and the veto are later
steps, in their own policy module. So this file states no pass/fail line: it
measures, and nothing acts on the numbers yet.

One definition of each metric (#2640, "One definition of each metric"): a kick
offset from a stem blend or Hot Mix is the same number
when it comes from here.

Contract:

  * A metric that cannot be measured is ABSENT from the returned dict. Zero
    means measured (no overlap, no dip, no drift). A caller that did not hand
    over what a metric needs gets no key for it, never a zero.
  * A metric that reads a non-finite array (NaN or inf in the clip, a stem or
    a neighbour) is absent too: NaN compares False everywhere and would read
    as "nothing active", and inf would reach JSON as `Infinity`.
  * Every array is mono `(n,)` or `(n, channels)`, float, at `sr`. Stems are on
    the CLIP's timeline (sample 0 = the clip's first sample) and carry the
    gains the render gave them, except where a parameter says otherwise.
  * A side's stem dict (`out_placed`, `in_placed`) lists what that side placed
    in the clip. A stem name missing from a dict that was given means that
    side placed none of it, so it is silent; `None` for the whole dict means
    "not known", and the metrics that need it are absent.
  * Loudness sums channels (BS.1770, weights 1). A mono neighbour against a
    multichannel clip (or the reverse) is duplicated to the other's channel
    count, as the render's `to_stereo` does; any other mismatch leaves the
    level step absent rather than reading it off by the channel ratio.

The metrics (#2636's table plus the one its comment adds):

  peak_dbfs, samples_over_full_scale
      Sample peak of the clip, and how many samples sit over full scale
      (|x| > 1.0). The render's `final_peak` is this same measurement taken on
      the mix before its 0.995 backstop. `peak_dbfs` is absent for an all-zero
      clip.
  loop_duck_db
      The render's own loop duck (`duck`, linear), reported in dB. A loop
      ducked to its 0.25 floor reads -12.04 dB.
  kick_drift_ms, kick_drift_median_ms, kick_drift_segments,
  kick_drift_unmatched_segments
      The kick-band (under ~160 Hz) onset envelope of the borrowed loop
      against the incoming drum stem's, cross-correlated one beat at a time
      in a window centred on the beat (half a beat either side). A beat is
      JUDGED when both envelopes carry an onset in its window. A judged beat
      whose best lag within +-80 ms is confident is `_segments`; one with no
      confident lag is `_unmatched_segments`: its kicks are further apart than
      the search reaches, the worst flam there is, never "not measured".
      `kick_drift_ms` is the worst confident beat's lag and `_median_ms` the
      median; the worst grows with the number of beats, so compare medians
      across paths with different carry lengths.
      SIGN, the one convention for every path (stem blends
      and Hot Mix, #2640): incoming minus outgoing, B - A, in ms. Positive
      means the INCOMING kick lands LATE against the outgoing one (equally,
      the outgoing kick is early). It is the sign #2633's `fx-render-test.sh
      hotmix` already prints (`errs = B - A`, "offset to the outgoing grid"),
      so a Hot Mix offset and a clip's drift read the same way round.
      Needs `beats_per_bar` from the caller. Without it every key is absent: a
      window must hold one kick, and a bar-wide window over kick and snare
      returns a compromise lag that belongs to neither.
  kick_drift_grid_ms, kick_drift_grid_median_ms, kick_drift_grid_segments,
  kick_drift_grid_unmatched_segments
      The same against a pulse on each beat of the incoming bar grid, for a
      seam whose incoming drums are not there to compare. Absent without
      `beats_per_bar`, never assumed 4.
      Only bars 0.4-4 s long (the worker's own range for a usable bar) are
      read; a degenerate grid reads nothing.
  vocal_overlap_sec, bass_overlap_sec
      Seconds both sides' vocal (bass) stems sit above the gate at once. The
      gate is the worker's frame-level THRESHOLD only (see GATE_* below), with
      neither of `vocal_ranges_from_rms`' range rules: no 400 ms gap merge and
      no 300 ms blip drop. Two stems that clash for 250 ms clash; a breath
      between phrases is not an overlap.
  level_step_out_db, level_step_in_db, level_step_db
      Short-term (3 s, EBU Tech 3341) loudness of the clip's first 3 s against
      the last 3 s the outgoing track airs before it, and of its last 3 s
      against the incoming track's first 3 s after it, both neighbours gained
      as they air. Signed, clip minus neighbour. `level_step_db` is whichever
      of the two is larger in size. A neighbour shorter than 3 s leaves its
      side absent.
  energy_dip_db, energy_dip_raw_db, energy_dip_judged_windows
      The edge level (the quieter of the clip's first and last second) minus
      the quietest momentary (400 ms) window in between that neither a kick
      nor an upfront vocal carries. Never negative. `_judged_windows` counts
      those windows. With none, every window is carried and the dip reads 0.0:
      that is measured (a carried clip has no hole), and the count of 0 says
      so, where an absent key would make every carried clip look unmeasured.
      `_raw_` is the same over every window, so a reader can see what the
      exemption forgave.
  limit_db
      The deepest gain the render applied to fit its ceiling, in dB, never
      positive. For Stem Blend (its -1 dBFS normalisation) that gain is one
      scale over the whole clip. Stem Beats' overlap fit rides a gain over
      the overlap alone, two beats at a time, so its `limit_db` is that
      gain's deepest point and the rest of the clip took less or none. 0.0
      when the render scaled nothing; absent when the caller did not say.
      `peak_dbfs` is read AFTER the gain (the clip as it airs). For a
      whole-clip scale the peak before it is `peak_dbfs - limit_db`; for
      Stem Beats it is not, because its loudest sample may lie outside the
      overlap, where nothing was cut.
  out_vocal_at_blend_start
      Whether the outgoing vocal stem is above the gate in at least half its
      frames within +-250 ms of `blend_start` (the #2343 defect: the outgoing
      song replaced across a sung line). Judged on the outgoing track's own
      tail window.

  measure_ms
      What the measurement itself cost (inputs assembled and measured), wall
      clock, from `measure_clip_guarded`.
      Not a property of the clip: it is there so the cost on real pairs is
      measured, not assumed (#2636 constraints).

Wiring notes (#2640 step 5, as wired: docs/internals/broadcast.md, Clip
verifier, log only):

  * `in_drums_ref` is the incoming HEAD window's drum stem on the clip
    timeline, not the placed drums. The legacy carry mutes the incoming drums
    until the drop and its loop has faded by then, so `in_placed['drums']`
    (the fallback when `in_drums_ref` is not given) leaves the reading absent
    or covering the fade bar only.
  * The level step needs 3 s of each neighbour. On the outgoing side only
    `blend_start - tail_start` exists, which can be one bar when the loop bar
    sits at the tail's start, so that side will sometimes be absent on real
    seams. Hand over about 3.5 s where there is more: the K-weighting filters
    the whole array it is given.
"""

import math
import threading
import time

import numpy as np

# --- Shared constants: each is the one definition its metric uses ---------

# Vocal (and bass) gate: the threshold of analyze_worker.vocal_ranges_from_rms
# (#1125), frame by frame. A stem frame counts as active when its RMS clears
# BOTH its own loud level (STEM_REL x its 90th percentile) and a fraction of
# the mix's loud level (MIX_FLOOR x the mix's 90th percentile). The values are
# the worker's defaults, VOCAL_STEM_REL and TAIL_VOCAL_MIX_FLOOR: a clip is
# built from window stems, and the tail floor is the lenient one, so a quiet
# vocal is not missed. ABS_FLOOR keeps a silent stem from gating itself in.
# The worker's range rules (merge gaps <= 400 ms, drop blips < 300 ms) are
# deliberately NOT applied: they shape stored `vocalRanges` for picking, and
# here they would count a breath gap as overlap and hide a short clash.
GATE_STEM_REL = 0.15
GATE_MIX_FLOOR = 0.06
GATE_ABS_FLOOR = 1e-4  # -80 dBFS RMS
# RMS frames for the gates: the worker's librosa frames (2048 / 512 at 44.1 kHz).
GATE_FRAME_S = 2048 / 44100.0
GATE_HOP_S = 512 / 44100.0

# Kick band: everything under ~160 Hz (#2636), with a raised-cosine roll-off
# from 120 to 200 Hz so the band filter does not ring across the onsets it is
# there to time.
KICK_BAND_LO_HZ = 120.0
KICK_BAND_HI_HZ = 200.0
# A drum stem whose kick band never gets this loud has no kicks. What separation
# leaves in a passage without drums is not silence, and every onset test below
# is relative to the stem's own peak, so that residue used to be timed as kicks:
# three real intros with no drums read as up to 22 beats apart. On 20 real drum
# windows the kicks peaked at -21.5 dBFS or louder, and the residue at -44 or
# under. The floor sits nearer the residue, so a quiet recording keeps its kicks.
# Kick readings logged before this floor overstate unmatched beats and drift for
# such pairs, so no threshold may be set from them (#2655).
KICK_ABS_FLOOR = 10 ** (-36.0 / 20.0)
# Onset envelope: the kick band's analytic-signal amplitude, averaged into
# 1 ms frames, half-wave rectified difference. Its steepest rise is the attack
# itself, so a grid pulse and a real kick land on the same frame.
ONSET_HOP_MS = 1
# Lag search: +-80 ms covers a flam twice over (15-20 ms is heard as one,
# #2636), capped at 45% of the beat so a neighbouring kick can never be the
# match at a fast tempo.
KICK_MAX_LAG_MS = 80.0
KICK_MAX_LAG_BEAT_SHARE = 0.45
# A confident peak: the normalised cross-correlation at the best lag reaches
# 0.5. A beat is judged at all only when both envelopes carry an onset in its
# window, each at least 10% of its own loudest onset.
KICK_MIN_NCC = 0.5
KICK_MIN_ONSET_SHARE = 0.1
# Every envelope (loop, incoming drums, grid pulses) is smoothed with one
# symmetric Hann kernel this wide before the correlation, so a one-frame grid
# pulse and a kick's few-ms rise can match. Symmetric, so no lag moves.
KICK_SMOOTH_MS = 9
# A usable bar, as the worker's own render reads its outgoing grid
# (`0.4 < b2 - b1 < 4.0`): a grid outside it is degenerate, not music.
BAR_MIN_S = 0.4
BAR_MAX_S = 4.0
MAX_BEATS_PER_BAR = 16

# Loudness (ITU-R BS.1770): K-weighting with the same two stages pyloudnorm
# builds (the meter the worker's loudness curve uses), channel weights 1.
SHORT_TERM_S = 3.0  # EBU short-term
MOMENTARY_S = 0.4   # EBU momentary
MOMENTARY_HOP_S = 0.1
EDGE_S = 1.0        # the edge level the dip is measured against
LUFS_FLOOR = -70.0  # BS.1770's absolute gate: anything quieter reads as this

# Energy dip exemption (#2636): a window is carried when
#   * a kick is in it: the placed drums' kick-band onset envelope peaks in the
#     window at KICK_MIN_ONSET_SHARE of its own loudest onset. An ONSET, not
#     band energy, so bass bleed in the drum stem never carries a hole; or
#   * a vocal is upfront: the placed vocals hold at least half the window's
#     energy (within 3 dB of the mix) AND the window sits no more than
#     VOCAL_CARRY_MAX_DROP_DB under the edge level. A bleed or reverb tail is
#     all that is left in an emptied bar, so share alone would excuse it.
UPFRONT_VOCAL_SHARE = 0.5
VOCAL_CARRY_MAX_DROP_DB = 12.0

# out_vocal_at_blend_start: the gate is read over +-250 ms around the cut, and
# the vocal counts as active when at least half those frames are.
BLEND_START_HALF_WIN_S = 0.25
BLEND_START_ACTIVE_SHARE = 0.5


# --- Array helpers --------------------------------------------------------

def _as_2d(x):
    a = np.asarray(x, dtype=np.float64)
    if a.ndim == 1:
        a = a[:, None]
    return a


def _mono(x):
    """Channel mean: the timing and gate metrics are about where energy is,
    not how it is panned."""
    return _as_2d(x).mean(axis=1)


def _fit(x, n):
    """First n samples of a mono signal, zero-padded if short."""
    a = _mono(x)[:n]
    if a.shape[0] < n:
        a = np.concatenate([a, np.zeros(n - a.shape[0])])
    return a


def _sum_stems(stems, names, n):
    total = np.zeros(n)
    for name in names:
        if name in stems and stems[name] is not None:
            total += _fit(stems[name], n)
    return total


def _frame_rms(x, sr, frame_s=GATE_FRAME_S, hop_s=GATE_HOP_S):
    """RMS of `x` (mono) over frames of frame_s every hop_s. Frame i covers
    [i*hop, i*hop + frame)."""
    x = np.asarray(x, dtype=np.float64)
    frame = max(1, int(round(frame_s * sr)))
    hop = max(1, int(round(hop_s * sr)))
    if x.shape[0] < frame:
        return np.zeros(0)
    c = np.concatenate([[0.0], np.cumsum(x * x)])
    starts = np.arange(0, x.shape[0] - frame + 1, hop)
    return np.sqrt(np.maximum(0.0, (c[starts + frame] - c[starts]) / frame))


def _gate_hop_sec(sr):
    """The gate frames' real hop in seconds at `sr` (a whole number of samples)."""
    return max(1, int(round(GATE_HOP_S * sr))) / sr


def _gate(stem_rms, mix_rms):
    """The vocal gate over frame RMS envelopes of the same hop."""
    if stem_rms.size == 0:
        return np.zeros(0, dtype=bool)
    thr = max(
        GATE_STEM_REL * float(np.percentile(stem_rms, 90)),
        GATE_MIX_FLOOR * (float(np.percentile(mix_rms, 90)) if mix_rms.size else 0.0),
        GATE_ABS_FLOOR,
    )
    return stem_rms >= thr


def _fft_len(n):
    """The smallest 2^a 3^b 5^c at or above n: pocketfft is fast on those,
    and a power of two can nearly double the work."""
    best = 1 << int(math.ceil(math.log2(max(2, n))))
    p5 = 1
    while p5 < best:
        p35 = p5
        while p35 < best:
            p = p35
            while p < n:
                p *= 2
            best = min(best, p)
            p35 *= 3
        p5 *= 5
    return best


def _fft_filter(x, sr, response):
    """Apply a linear filter given as a function of frequency (Hz, the rfft
    bins) to each channel of `x` through one FFT, padded so the filter's
    tail does not wrap back onto the start."""
    a = _as_2d(x)
    n = a.shape[0]
    pad = int(0.5 * sr)
    nfft = _fft_len(n + pad)
    freqs = np.fft.rfftfreq(nfft, 1.0 / sr)
    h = response(freqs)
    spec = np.fft.rfft(a, n=nfft, axis=0)
    return np.fft.irfft(spec * h[:, None], n=nfft, axis=0)[:n]


def _biquad_response(b, a, freqs, sr):
    z1 = np.exp(-2j * np.pi * freqs / sr)
    z2 = z1 * z1
    return (b[0] + b[1] * z1 + b[2] * z2) / (a[0] + a[1] * z1 + a[2] * z2)


def _k_weighting(freqs, sr):
    """The BS.1770 K-weighting response: pyloudnorm's high shelf (+4 dB,
    1500 Hz, Q 1/sqrt 2) then its high pass (38 Hz, Q 0.5), RBJ biquads."""
    # High shelf.
    A = 10.0 ** (4.0 / 40.0)
    w0 = 2.0 * np.pi * 1500.0 / sr
    alpha = np.sin(w0) / (2.0 * (1.0 / np.sqrt(2.0)))
    cw = np.cos(w0)
    sa = 2.0 * np.sqrt(A) * alpha
    shelf = _biquad_response(
        (A * ((A + 1) + (A - 1) * cw + sa), -2 * A * ((A - 1) + (A + 1) * cw), A * ((A + 1) + (A - 1) * cw - sa)),
        ((A + 1) - (A - 1) * cw + sa, 2 * ((A - 1) - (A + 1) * cw), (A + 1) - (A - 1) * cw - sa),
        freqs, sr,
    )
    # High pass.
    w0 = 2.0 * np.pi * 38.0 / sr
    alpha = np.sin(w0) / (2.0 * 0.5)
    cw = np.cos(w0)
    hp = _biquad_response(
        ((1 + cw) / 2, -(1 + cw), (1 + cw) / 2),
        (1 + alpha, -2 * cw, 1 - alpha),
        freqs, sr,
    )
    return shelf * hp


def k_weighted_power(x, sr):
    """Per-sample K-weighted power summed over channels (BS.1770 weights 1):
    the mean of this over a window is the window's loudness before the log."""
    y = _fft_filter(x, sr, lambda f: _k_weighting(f, sr))
    return (y * y).sum(axis=1)


def lufs(mean_power):
    """BS.1770 loudness of a mean K-weighted power; -inf for silence."""
    if not np.isfinite(mean_power) or mean_power <= 0.0:
        return -math.inf
    return -0.691 + 10.0 * math.log10(mean_power)


def _window_lufs(power, start, end):
    if end <= start:
        return -math.inf
    return lufs(float(power[start:end].mean()))


def _band_mask(f):
    h = np.ones_like(f)
    h[f >= KICK_BAND_HI_HZ] = 0.0
    mid = (f > KICK_BAND_LO_HZ) & (f < KICK_BAND_HI_HZ)
    h[mid] = 0.5 * (1.0 + np.cos(np.pi * (f[mid] - KICK_BAND_LO_HZ) / (KICK_BAND_HI_HZ - KICK_BAND_LO_HZ)))
    return h


def _low_band_envelope(x, sr):
    """Amplitude envelope of the kick band: the magnitude of its analytic
    signal. A kick's band is narrow, so this is smooth, and it jumps at the
    attack itself instead of climbing over the tone's first cycles the way a
    windowed RMS does (a 55 Hz cycle is 18 ms, the size of a flam)."""
    a = _mono(x)
    n = a.shape[0]
    pad = int(0.5 * sr)
    nfft = _fft_len(n + pad)
    freqs = np.fft.fftfreq(nfft, 1.0 / sr)
    h = _band_mask(np.abs(freqs))
    h[freqs < 0] = 0.0
    h[(freqs > 0)] *= 2.0
    return np.abs(np.fft.ifft(np.fft.fft(a, n=nfft) * h)[:n])


def _onset_envelope(x, sr):
    """Half-wave rectified rise of the kick-band envelope, averaged into 1 ms
    frames: one value per ms, the frame's rise over the previous frame. All
    zeros when the band never reaches KICK_ABS_FLOOR: a stem with no kicks has
    no onsets, so it is never timed and never carries an energy dip."""
    env = _low_band_envelope(x, sr)
    if env.size == 0 or float(env.max()) < KICK_ABS_FLOOR:
        env = np.zeros_like(env)
    hop = max(1, int(round(ONSET_HOP_MS / 1000.0 * sr)))
    frames = env.shape[0] // hop
    if frames == 0:
        return np.zeros(0)
    level = env[:frames * hop].reshape(frames, hop).mean(axis=1)
    # What came before the clip is unknown: read it as silence, so a kick on
    # the clip's first sample (the legacy loop starts on one) still rises.
    rise = np.diff(level, prepend=0.0)
    return np.maximum(0.0, rise)


def _onset_hop_sec(sr):
    """The onset frames' real length at `sr`: a whole number of samples, so
    44 samples (0.998 ms) at 44.1 kHz. Every frame index and lag goes through
    this, or a grid placed in nominal milliseconds drifts 0.2% a frame."""
    return max(1, int(round(ONSET_HOP_MS / 1000.0 * sr))) / sr


def _grid_envelope(points_sec, length, sr):
    """A pulse on each grid point, on the onset envelope's frames."""
    env = np.zeros(length)
    hop_s = _onset_hop_sec(sr)
    for t in points_sec:
        i = int(round(t / hop_s))
        if 0 <= i < length:
            env[i] = 1.0
    return env


def _smooth(env, sr):
    width = max(3, int(round(KICK_SMOOTH_MS / 1000.0 / _onset_hop_sec(sr))) | 1)
    kernel = np.hanning(width + 2)[1:-1]
    return np.convolve(env, kernel / kernel.sum(), mode="same")


def _finite(x):
    """True when every value of `x` is a finite number."""
    return x is not None and bool(np.all(np.isfinite(np.asarray(x, dtype=np.float64))))


def _valid_beats_per_bar(beats_per_bar):
    return (
        isinstance(beats_per_bar, int)
        and not isinstance(beats_per_bar, bool)
        and 1 <= beats_per_bar <= MAX_BEATS_PER_BAR
    )


def _beat_windows(bars_sec, beats_per_bar, clip_sec):
    """(beat, start, end) in seconds: a window centred on each beat of every
    usable bar (BAR_MIN_S..BAR_MAX_S), half a beat either side, the first
    clipped at the clip's start. A window starting ON the beat cuts its own
    onset in half and takes in the next beat's, which biases the lag and
    counts a silent beat as matched."""
    bars = sorted(float(b) for b in bars_sec if isinstance(b, (int, float)) and math.isfinite(b))
    out = []
    for b1, b2 in zip(bars, bars[1:]):
        length = b2 - b1
        if not BAR_MIN_S < length < BAR_MAX_S:
            continue
        step = length / beats_per_bar
        for k in range(beats_per_bar):
            beat = b1 + k * step
            start, end = max(0.0, beat - step / 2.0), beat + step / 2.0
            if beat >= 0.0 and end <= clip_sec:
                out.append((beat, start, end))
    return out


def _segment_drift(loop_env, ref_env, windows, sr):
    """Per beat window: whether it is judged (both envelopes carry an onset in
    it) and, if so, the lag (ms) at which the loop's onset envelope best
    matches the reference's. Returns (confident lags, unmatched count) in the
    header's B - A sign: a positive lag means the incoming reference is late
    against the loop."""
    hop_s = _onset_hop_sec(sr)
    loop_env, ref_env = _smooth(loop_env, sr), _smooth(ref_env, sr)
    n = loop_env.shape[0]
    loop_max = float(loop_env.max()) if n else 0.0
    ref_max = float(ref_env.max()) if ref_env.size else 0.0
    if loop_max <= 0.0 or ref_max <= 0.0:
        return [], 0
    lags, unmatched = [], 0
    for _beat, s, e in windows:
        i0, i1 = int(round(s / hop_s)), int(round(e / hop_s))
        ref_seg = ref_env[i0:i1]
        loop_seg = loop_env[i0:i1]
        if ref_seg.size == 0 or loop_seg.size == 0:
            continue
        if float(ref_seg.max()) < KICK_MIN_ONSET_SHARE * ref_max:
            continue
        if float(loop_seg.max()) < KICK_MIN_ONSET_SHARE * loop_max:
            continue
        # Both carry an onset here: this beat is judged, matched or not.
        max_lag = int(min(KICK_MAX_LAG_MS, KICK_MAX_LAG_BEAT_SHARE * (e - s) * 1000.0) / (hop_s * 1000.0))
        lo, hi = i0 - max_lag, i1 + max_lag
        padded = np.zeros(hi - lo)
        a, b = max(0, lo), min(n, hi)
        if b > a:
            padded[a - lo:b - lo] = loop_env[a:b]
        best_ncc, best_lag = -1.0, 0
        ref_norm = float(np.linalg.norm(ref_seg))
        for lag in range(-max_lag, max_lag + 1):
            seg = padded[max_lag + lag:max_lag + lag + ref_seg.size]
            norm = float(np.linalg.norm(seg))
            if norm <= 0.0:
                continue
            ncc = float(seg @ ref_seg) / (norm * ref_norm)
            if ncc > best_ncc:
                best_ncc, best_lag = ncc, lag
        if best_ncc >= KICK_MIN_NCC:
            # B - A (the header's SIGN): the loop matched `best_lag` frames
            # later, i.e. it is late and the incoming early, so negate.
            lags.append(-best_lag * hop_s * 1000.0)
        else:
            unmatched += 1
    return lags, unmatched


def _drift_keys(prefix, lags, unmatched):
    """The keys of one kick-drift reading. Counts whenever a beat was judged;
    the lags only when one was confident."""
    if not lags and not unmatched:
        return {}
    out = {f"{prefix}_segments": len(lags), f"{prefix}_unmatched_segments": unmatched}
    if lags:
        out[f"{prefix}_ms"] = round(float(max(lags, key=abs)), 1) + 0.0
        out[f"{prefix}_median_ms"] = round(float(np.median(lags)), 1) + 0.0
    return out


# --- The metrics ----------------------------------------------------------

def peak_metrics(clip):
    a = _as_2d(clip)
    if a.size == 0 or not _finite(a):
        return {}
    absmax = np.abs(a)
    out = {"samples_over_full_scale": int((absmax > 1.0).sum())}
    peak = float(absmax.max())
    if peak > 0.0:
        out["peak_dbfs"] = round(20.0 * math.log10(peak), 2)
    return out


def loop_duck_metrics(loop_duck):
    if (
        not isinstance(loop_duck, (int, float))
        or isinstance(loop_duck, bool)
        or not math.isfinite(loop_duck)
        or not loop_duck > 0.0
    ):
        return {}
    return {"loop_duck_db": round(20.0 * math.log10(float(loop_duck)), 2)}


def limit_metrics(limit_scale):
    """The render's deepest fitting gain (linear, 0 < s <= 1) as `limit_db`:
    a whole-clip scale, or the low point of a gain that rides (Stem Beats)."""
    if (
        not isinstance(limit_scale, (int, float))
        or isinstance(limit_scale, bool)
        or not math.isfinite(limit_scale)
        or not 0.0 < limit_scale <= 1.0
    ):
        return {}
    return {"limit_db": round(20.0 * math.log10(float(limit_scale)), 2) + 0.0}


def kick_drift_metrics(sr, n, loop, in_drums_ref, in_bars_sec, beats_per_bar):
    """`loop`: the borrowed loop as placed (out_placed['drums']). `in_drums_ref`:
    the incoming HEAD window's drum stem on the clip timeline, whether or not
    the clip plays it there (a render may mute it until a drop)."""
    if loop is None or not _finite(loop) or in_bars_sec is None or len(in_bars_sec) == 0:
        return {}
    if not _valid_beats_per_bar(beats_per_bar):
        return {}
    windows = _beat_windows(in_bars_sec, beats_per_bar, n / sr)
    if not windows:
        return {}
    loop_env = _onset_envelope(_fit(loop, n), sr)
    grid = _grid_envelope([beat for beat, _, _ in windows], loop_env.shape[0], sr)
    out = _drift_keys("kick_drift_grid", *_segment_drift(loop_env, grid, windows, sr))
    if in_drums_ref is not None and _finite(in_drums_ref):
        ref_env = _onset_envelope(_fit(in_drums_ref, n), sr)
        out.update(_drift_keys("kick_drift", *_segment_drift(loop_env, ref_env, windows, sr)))
    return out


def overlap_sec(sr, n, mix_rms, a, b):
    """Seconds two stems sit above the gate together."""
    ga = _gate(_frame_rms(_fit(a, n), sr), mix_rms)
    gb = _gate(_frame_rms(_fit(b, n), sr), mix_rms)
    m = min(ga.size, gb.size)
    return round(float((ga[:m] & gb[:m]).sum()) * _gate_hop_sec(sr), 2)


def overlap_metrics(sr, n, clip, out_placed, in_placed):
    if out_placed is None or in_placed is None:
        return {}
    mix_rms = _frame_rms(_fit(clip, n), sr)
    if mix_rms.size == 0:
        return {}
    zero = np.zeros(n)
    out = {}
    for name, key in (("vocals", "vocal_overlap_sec"), ("bass", "bass_overlap_sec")):
        a, b = out_placed.get(name, zero), in_placed.get(name, zero)
        if a is None or b is None or not _finite(a) or not _finite(b):
            continue
        out[key] = overlap_sec(sr, n, mix_rms, a, b)
    return out


def _match_layout(x, channels):
    """`x` as (n, channels): a mono array is duplicated, as the render's
    to_stereo does; any other mismatch is None."""
    a = _as_2d(x)
    if a.shape[1] == channels:
        return a
    if a.shape[1] == 1:
        return np.repeat(a, channels, axis=1)
    return None


def level_step_metrics(sr, clip, clip_power, out_before, in_after):
    """Clip edges against the neighbours as they air (each neighbour already
    gained by its own `resolveGainDb`, so the reference is the level the
    station plays it at, measured where it meets the clip)."""
    win = int(round(SHORT_TERM_S * sr))
    n = clip_power.shape[0]
    if n < win:
        return {}
    channels = _as_2d(clip).shape[1]
    out = {}
    for key, nb, clip_range, nb_range in (
        ("level_step_out_db", out_before, (0, win), "last"),
        ("level_step_in_db", in_after, (n - win, n), "first"),
    ):
        if nb is None or not _finite(nb):
            continue
        a = _as_2d(nb)
        if channels == 1 and a.shape[1] > 1:
            # A mono clip against a multichannel neighbour: duplicate the clip.
            p_clip = k_weighted_power(np.repeat(_as_2d(clip), a.shape[1], axis=1), sr)
        else:
            a = _match_layout(a, channels)
            if a is None:
                continue
            p_clip = clip_power
        p = k_weighted_power(a, sr)
        if p.shape[0] < win:
            continue
        clip_l = _window_lufs(p_clip, *clip_range)
        nb_l = _window_lufs(p, p.shape[0] - win, p.shape[0]) if nb_range == "last" else _window_lufs(p, 0, win)
        if math.isfinite(clip_l) and math.isfinite(nb_l):
            out[key] = round(clip_l - nb_l, 2) + 0.0  # never -0.0
    steps = [out[k] for k in ("level_step_out_db", "level_step_in_db") if k in out]
    if steps:
        out["level_step_db"] = max(steps, key=abs)
    return out


def energy_dip_metrics(sr, clip, clip_power, out_placed, in_placed, vocal_hold_sec=None):
    if out_placed is None or in_placed is None:
        return {}
    for side in (out_placed, in_placed):
        for name in ("drums", "vocals"):
            if name in side and (side[name] is None or not _finite(side[name])):
                return {}
    n = clip_power.shape[0]
    edge = int(round(EDGE_S * sr))
    win = int(round(MOMENTARY_S * sr))
    hop = int(round(MOMENTARY_HOP_S * sr))
    if n < 2 * edge + win:
        return {}
    ref = min(_window_lufs(clip_power, 0, edge), _window_lufs(clip_power, n - edge, n))
    if not math.isfinite(ref):
        return {}
    hold = None
    if isinstance(vocal_hold_sec, (tuple, list)) and len(vocal_hold_sec) == 2:
        a, b = vocal_hold_sec
        if all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in (a, b)) and b > a:
            hold = (a * sr, b * sr)

    drums = _sum_stems(out_placed, ("drums",), n) + _sum_stems(in_placed, ("drums",), n)
    vocals = _sum_stems(out_placed, ("vocals",), n) + _sum_stems(in_placed, ("vocals",), n)
    out_vocals = _sum_stems(out_placed, ("vocals",), n)
    mix = _fit(clip, n)
    kick_onsets = _onset_envelope(drums, sr)
    onset_floor = KICK_MIN_ONSET_SHARE * float(kick_onsets.max()) if kick_onsets.size else 0.0
    onset_hop = max(1, int(round(ONSET_HOP_MS / 1000.0 * sr)))
    c_voc = np.concatenate([[0.0], np.cumsum(vocals * vocals)])
    c_out_voc = np.concatenate([[0.0], np.cumsum(out_vocals * out_vocals)])
    c_mix = np.concatenate([[0.0], np.cumsum(mix * mix)])

    raw_min = math.inf
    dip_min = math.inf
    judged = 0
    for s in range(edge, n - edge - win + 1, hop):
        e = s + win
        level = max(LUFS_FLOOR, _window_lufs(clip_power, s, e))
        raw_min = min(raw_min, level)
        onsets = kick_onsets[s // onset_hop:e // onset_hop]
        kick = onset_floor > 0.0 and onsets.size > 0 and float(onsets.max()) >= onset_floor
        mix_e = c_mix[e] - c_mix[s]
        voc_e = c_voc[e] - c_voc[s]
        out_voc_e = c_out_voc[e] - c_out_voc[s]
        # A held vocal over a stripped beat is a deliberate voice carry, not a
        # hole: inside the spec's vocalHold span an outgoing upfront vocal
        # carries the window however far under the edges it sits (#2638).
        in_hold = hold is not None and s >= hold[0] and e <= hold[1]
        vocal = (
            mix_e > 0.0
            and (
                (voc_e >= UPFRONT_VOCAL_SHARE * mix_e and level >= ref - VOCAL_CARRY_MAX_DROP_DB)
                or (in_hold and (out_voc_e >= UPFRONT_VOCAL_SHARE * mix_e or voc_e >= UPFRONT_VOCAL_SHARE * mix_e))
            )
        )
        if not (kick or vocal):
            judged += 1
            dip_min = min(dip_min, level)
    out = {
        "energy_dip_raw_db": round(max(0.0, ref - raw_min), 2) if math.isfinite(raw_min) else 0.0,
        "energy_dip_judged_windows": judged,
    }
    # No judged window: every one is carried, so there is no hole to read.
    # That is a measurement (0.0), and the count says how it was reached.
    out["energy_dip_db"] = round(max(0.0, ref - dip_min), 2) if judged else 0.0
    return out


def out_vocal_at_blend_start(sr, out_tail_stems, blend_start_sec):
    """`out_tail_stems`: the outgoing track's tail window stems (its own
    timeline, sample 0 = the window's start, gains irrelevant: the gate is
    relative). `blend_start_sec`: where the cut lands, in that window."""
    if (
        not out_tail_stems
        or out_tail_stems.get("vocals") is None
        or isinstance(blend_start_sec, bool)
        or not isinstance(blend_start_sec, (int, float))
        or not math.isfinite(blend_start_sec)
    ):
        return {}
    stems = [s for s in out_tail_stems.values() if s is not None]
    if not all(_finite(s) for s in stems):
        return {}
    n = min(_as_2d(s).shape[0] for s in stems)
    t = float(blend_start_sec)
    if t < 0.0 or t > n / sr:
        return {}
    mix = _sum_stems(out_tail_stems, tuple(out_tail_stems.keys()), n)
    active = _gate(_frame_rms(_fit(out_tail_stems["vocals"], n), sr), _frame_rms(mix, sr))
    if active.size == 0:
        return {}
    centres = np.arange(active.size) * _gate_hop_sec(sr) + round(GATE_FRAME_S * sr) / sr / 2.0
    near = np.abs(centres - t) <= BLEND_START_HALF_WIN_S
    if not near.any():
        return {}
    return {"out_vocal_at_blend_start": bool(active[near].mean() >= BLEND_START_ACTIVE_SHARE)}


def measure_clip(
    clip,
    sr,
    *,
    out_placed=None,
    in_placed=None,
    in_drums_ref=None,
    in_bars_sec=None,
    beats_per_bar=None,
    out_before=None,
    in_after=None,
    loop_duck=None,
    limit_scale=None,
    out_tail_stems=None,
    blend_start_sec=None,
    vocal_hold_sec=None,
):
    """Every measurement this module takes for one clip, as one dict. See the
    module header for each key, its definition and what it needs. Pure: reads
    its arguments, writes nothing, raises only on arrays it cannot read.

    `in_drums_ref` is the incoming head window's drum stem (see the header's
    wiring notes); `beats_per_bar` is the incoming track's metre, and without
    it no kick drift is read."""
    a = _as_2d(clip)
    n = a.shape[0]
    if n == 0 or not sr or sr <= 0:
        return {}
    qa = {}
    qa.update(loop_duck_metrics(loop_duck))
    qa.update(limit_metrics(limit_scale))
    loop = out_placed.get("drums") if out_placed else None
    if in_drums_ref is None and in_placed:
        in_drums_ref = in_placed.get("drums")
    qa.update(kick_drift_metrics(sr, n, loop, in_drums_ref, in_bars_sec, beats_per_bar))
    qa.update(out_vocal_at_blend_start(sr, out_tail_stems, blend_start_sec))
    if not _finite(a):
        return qa  # every metric below reads the clip itself
    qa.update(peak_metrics(a))
    qa.update(overlap_metrics(sr, n, a, out_placed, in_placed))
    power = k_weighted_power(a, sr)
    qa.update(level_step_metrics(sr, a, power, out_before, in_after))
    qa.update(energy_dip_metrics(sr, a, power, out_placed, in_placed, vocal_hold_sec))
    return qa


# --- The renders' one entry point (#2640 step 5) --------------------------

# The most wall time a render ever gives the verifier, inputs included.
# Measured in the heavy analyzer image (docs/internals/broadcast.md, Clip
# verifier) at about 20-25 ms per clip second: 0.3 s for a 12-16 s legacy or
# New Style clip, 2.9 s for a 119 s Stem Beats clip, the longest the planner
# allows. Past the budget the render answers without `qa` and the
# measurement finishes on its own thread, its result dropped.
QA_BUDGET_S = 5.0
# What a render keeps back from the caller's own timeout for writing its
# answer and the trip back (the pool wait and transport before the worker saw
# the request are not on its clock either).
QA_MARGIN_S = 1.0
# Less than this left is not worth starting.
QA_MIN_BUDGET_S = 0.05


def budget_for(answer_within_ms, started):
    """Seconds the verifier may take in a render that began at `started`
    (time.monotonic()) and must answer within `answer_within_ms` of the
    request, or None: don't measure. No deadline from the caller (an older
    controller, which never reads `qa`) means no measurement at all, so such a
    station's renders answer exactly when they always did."""
    if (
        isinstance(answer_within_ms, bool)
        or not isinstance(answer_within_ms, (int, float))
        or not math.isfinite(answer_within_ms)
    ):
        return None
    left = answer_within_ms / 1000.0 - (time.monotonic() - started) - QA_MARGIN_S
    budget = min(QA_BUDGET_S, left)
    return budget if budget >= QA_MIN_BUDGET_S else None


def measure_clip_guarded(inputs, *, log=None, budget_s=QA_BUDGET_S):
    """The verifier for a render that has already written its clip.
    `inputs` is a zero-argument callable answering measure_clip's arguments
    as a dict (`clip`, `sr` and the keywords): it runs on the verifier's
    thread, so assembling them is under the budget too. Answers the reading
    plus `measure_ms`, or None. Never raises and never waits past `budget_s`
    (None: no measurement): an error or an overrun is logged through `log` (a
    one-argument callable) and answers None, so a render can never fail or
    stall on its verifier. Inputs must be read, never written: a measurement
    that outlives its budget then cannot touch anything the render uses."""
    if budget_s is None:
        _note(log, "no time left before the caller's deadline; the clip is not measured")
        return None
    box = {}

    def run():
        try:
            args = dict(inputs())
            box["qa"] = measure_clip(args.pop("clip"), args.pop("sr"), **args)
        except BaseException as e:  # noqa: BLE001 - the verifier never fails a render
            box["error"] = e

    started = time.monotonic()
    try:
        worker = threading.Thread(target=run, name="clip-qa", daemon=True)
        worker.start()
        worker.join(budget_s)
    except BaseException as e:  # noqa: BLE001 - e.g. no thread could be started
        _note(log, f"clip verifier could not run ({e}); the clip is not measured")
        return None
    elapsed_ms = (time.monotonic() - started) * 1000.0
    if worker.is_alive():
        _note(log, f"clip verifier overran its {budget_s:.2f}s budget; the clip is not measured")
        return None
    if "error" in box:
        _note(log, f"clip verifier failed ({box['error']!r}); the clip is not measured")
        return None
    qa = box.get("qa")
    if not isinstance(qa, dict):
        return None
    qa["measure_ms"] = round(elapsed_ms, 1)
    return qa


def _note(log, message):
    if log is None:
        return
    try:
        log(message)
    except Exception:  # noqa: BLE001 - a failing logger must not fail the render either
        pass
