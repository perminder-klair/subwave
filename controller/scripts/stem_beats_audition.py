"""Render a short audition from two source-verified Stem Beats windows."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import numpy as np
import soundfile as sf

SR = 44_100
STEMS = ("vocals", "bass", "drums", "other")
# The stems the clip verifier reads per side (clip_qa.py): drums for the kick
# readings and the dip's kick carry, bass and vocals for the overlaps.
QA_STEMS = ("drums", "bass", "vocals")


class NoHandover(Exception):
    """This pair keeps the plain blend; the message says why, for the booth log."""


def _mono(part):
    """A (channels, frames) stem part as mono float32 (frames,): every stem
    metric clip_qa reads is a mono one, and half the memory is half."""
    return part.mean(axis=0, dtype=np.float32)


def _measure(label, inputs, req, started):
    """The clip verifier over a clip ALREADY written, log only (#2636 step 1,
    #2640 step 5): its `qa` dict or None, never an exception. `inputs` builds
    measure_clip's keywords on the verifier's thread; the budget is what is
    left of the caller's `answer_within_ms` since `started`."""
    try:
        import clip_qa
        answer_within_ms = req.get("answer_within_ms")
        budget = clip_qa.budget_for(answer_within_ms, started)
        if budget is None and answer_within_ms is None:
            return None  # an older controller: it reads no qa, so nothing is spent
        return clip_qa.measure_clip_guarded(lambda: {"sr": SR, **inputs()},
                                            log=lambda m: _log(f"{label}: {m}"), budget_s=budget)
    except Exception as e:  # noqa: BLE001 - the verifier never fails a render
        _log(f"{label}: clip verifier unavailable ({e}); the clip is not measured")
        return None


def _log(message):
    import sys
    print(message, file=sys.stderr, flush=True)


def _grid(req, offset_frames=0):
    """The incoming bar grid and metre the controller sends for the verifier
    (`incoming_grid`: `bars_sec`, absolute in the incoming recording, and
    `beats_per_bar`), as window-relative seconds. Absent or malformed: (None,
    None), and the kick readings are absent."""
    grid = req.get("incoming_grid")
    if not isinstance(grid, dict) or not isinstance(grid.get("bars_sec"), list):
        return None, None
    bars = [float(b) - offset_frames / SR for b in grid["bars_sec"]
            if isinstance(b, (int, float)) and not isinstance(b, bool) and np.isfinite(b)]
    return bars, grid.get("beats_per_bar")


def _read(folder, side, frames):
    parts = {}
    for name in STEMS:
        data, rate = sf.read(Path(folder) / f"{side}-{name}.flac", dtype="float32", always_2d=True)
        if rate != SR or data.shape != (frames, 2) or not np.isfinite(data).all():
            raise ValueError(f"Invalid {side} {name} audition stem")
        parts[name] = data.T
    return parts


def _stretch(parts, total, anchors, scratch, deadline, short_window=False):
    """Apply one Rubber Band time map to every stem in `parts` and all their
    channels together. `short_window` is for drums on their own: the normal
    window smears a real kick's attack, which lands it 10-12 ms late (measured
    on real drums at 2%; synthetic kicks barely show it)."""
    names = [name for name in STEMS if name in parts]
    source = np.concatenate([parts[name] for name in names], axis=0).T
    if total <= 0 or source.shape[0] <= 0 or not np.isfinite(source).all():
        raise ValueError("Invalid Stem Beats audition time map")
    binary = shutil.which("rubberband")
    if not binary:
        raise RuntimeError("Stem Beats audition renderer is unavailable")
    if any(a[0] >= b[0] or a[1] >= b[1] for a, b in zip([(0, 0)] + anchors, anchors)):
        raise ValueError("Stem Beats audition time map is not monotonic")
    scale = min(1.0, .125 / max(1e-8, float(np.max(np.abs(source)))))
    input_path, output_path, map_path = (scratch / name for name in ("input.wav", "output.wav", "time-map.txt"))
    sf.write(input_path, source * scale, SR, subtype="FLOAT")
    map_path.write_text("".join(f"{x} {y}\n" for x, y in anchors))
    try:
        process = subprocess.run([binary, "-q", "-3", *(["--window-short"] if short_window else []), "--no-threads", "--ignore-clipping",
                        "--time", format(total / len(source), ".17g"), "--timemap", str(map_path),
                        str(input_path), str(output_path)], check=True, capture_output=True,
                        timeout=max(.1, deadline - time.monotonic()))
    except subprocess.TimeoutExpired as error:
        raise TimeoutError("Stem Beats audition rendering exceeded its time budget") from error
    except (subprocess.SubprocessError, OSError) as error:
        raise RuntimeError("Stem Beats audition rendering failed") from error
    diagnostics = process.stderr.decode(errors="replace")
    if "NaN or Inf" in diagnostics or "no time stretch will happen" in diagnostics:
        raise ValueError("The Stem Beats renderer did not honour the tempo map")
    audio, rate = sf.read(output_path, dtype="float32", always_2d=True)
    if (rate != SR or audio.shape[1] != source.shape[1]
            or abs(len(audio) - total) > 2 or not np.isfinite(audio).all()):
        raise ValueError("Stem Beats audition renderer returned an invalid clip")
    if float(np.max(np.abs(audio))) >= .999:
        raise ValueError("Stem Beats audition renderer clipped")
    if len(audio) < total:
        audio = np.pad(audio, ((0, total - len(audio)), (0, 0)), mode="edge")
    audio = audio[:total] / scale
    return {name: audio[:, index * 2:index * 2 + 2].T for index, name in enumerate(names)}


def _check_workspace(output, out_spec, in_spec):
    if not isinstance(output, str) or not Path(output).is_absolute():
        raise ValueError("Invalid stem render output")
    workspace = Path(out_spec.get("directory", "")).parent
    if (Path(output).name != "audition.wav" or Path(output).parent.resolve() != workspace.resolve()
            or workspace.is_symlink() or not (workspace / ".subwave-stembeats").is_file()
            or Path(in_spec.get("directory", "")).parent.resolve() != workspace.resolve()):
        raise ValueError("Stem render workspace is not owned by this request")


def _levels(req):
    out_gain = req.get("out_gain_db", 0)
    in_gain = req.get("in_gain_db", 0)
    if (not isinstance(out_gain, (int, float)) or not np.isfinite(out_gain) or not -120 <= out_gain <= 40
            or not isinstance(in_gain, (int, float)) or not np.isfinite(in_gain) or not -120 <= in_gain <= 40):
        raise ValueError("Invalid stem render gain")
    return 10 ** (out_gain / 20), 10 ** (in_gain / 20)


# The most a stretch may bend the outgoing tempo. The controller blends pairs up
# to 6% apart (stem-tempo-match.ts), and the first bar bends a little more: it
# makes up the native opening, and the kick alignment too.
MAX_TEMPO_BEND = .10


def _stretch_points(req, frames, clip_frames):
    """The tempo match's time map (`stretch`, broadcast/stem-tempo-match.ts):
    (outgoing frame, clip frame) pairs from the window's start, the first the
    end of the native-speed opening, the last the end of both windows. None
    when the request asks for no stretch."""
    points = req.get("stretch")
    if points is None:
        return None
    if (not isinstance(points, list) or len(points) < 2
            or any(not isinstance(p, list) or len(p) != 2 or any(type(v) is not int for v in p) for p in points)):
        raise ValueError("Invalid Regular Stem Blend tempo map")
    if points[0][0] != points[0][1] or points[0][0] < round(.3 * SR) or points[-1] != [frames, clip_frames]:
        raise ValueError("Regular Stem Blend tempo map does not match its windows")
    for (x1, y1), (x2, y2) in zip(points, points[1:]):
        if x2 <= x1 or y2 <= y1 or abs((x2 - x1) / (y2 - y1) - 1) > MAX_TEMPO_BEND:
            raise ValueError("Regular Stem Blend tempo map is outside supported bounds")
    return points


# Kick alignment, on top of the tempo match: a beat grid can sit tens of
# milliseconds off the kicks it describes, by its own steady amount per track.
KICK_ALIGN_MIN_BEATS = 4      # fewer kicks met on both sides say nothing
KICK_ALIGN_MAX_SPREAD_MS = 6  # median distance from the median: they must agree
KICK_ALIGN_MAX_MS = 40        # past this it is another beat, not a grid's error


def _kick_shift(out_drums, in_drums, points, clip_frames, bars_sec, beats_per_bar):
    """Frames the outgoing side must move later (negative: earlier) for its
    kicks to land on the incoming ones, or 0 when the kicks do not say so
    clearly. Read off the audio, before anything is stretched: the outgoing
    onset envelope is carried through the time map, then timed beat by beat
    with the clip verifier's own kick measurement (clip_qa.py), so what is
    corrected here is what is measured there."""
    import clip_qa

    if not bars_sec or not clip_qa._valid_beats_per_bar(beats_per_bar):
        return 0
    hop = clip_qa._onset_hop_sec(SR) * SR
    source = clip_qa._onset_envelope(_mono(out_drums), SR)
    incoming = clip_qa._onset_envelope(_mono(in_drums[:, :clip_frames]), SR)
    clip_at = (np.arange(len(incoming)) + .5) * hop
    source_at = np.interp(clip_at, [0, *(y for _, y in points)], [0, *(x for x, _ in points)])
    outgoing = np.interp(source_at / hop - .5, np.arange(len(source)), source)
    windows = clip_qa._beat_windows(bars_sec, beats_per_bar, clip_frames / SR)
    lags, unmatched = clip_qa._segment_drift(outgoing, incoming, windows, SR)
    if len(lags) < KICK_ALIGN_MIN_BEATS or len(lags) <= unmatched:
        return 0
    late = float(np.median(lags))  # incoming minus outgoing, ms
    spread = float(np.median(np.abs(np.array(lags) - late)))
    if spread > KICK_ALIGN_MAX_SPREAD_MS or abs(late) > KICK_ALIGN_MAX_MS:
        return 0
    shift = round(late / 1000 * SR)
    # The first bar makes the shift up. Never bend it further than a map may.
    (x1, y1), (x2, y2) = points[0], points[1]
    if y2 + shift <= y1 or abs((x2 - x1) / (y2 + shift - y1) - 1) > MAX_TEMPO_BEND:
        return 0
    return shift


def _tempo_matched(outgoing, points, clip_frames, req, started, shift=0):
    """The outgoing stems on the incoming tempo, clip_frames long, moved
    `shift` frames later from the end of the first bar on. The opening is the
    source itself, because the mixer overlaps it with the same audio off the
    outgoing track and a resynthesised copy would comb against it."""
    limit = req.get("answer_within_ms")
    budget = min(90, limit / 1000 - 1) if isinstance(limit, (int, float)) and np.isfinite(limit) else 90
    with tempfile.TemporaryDirectory(prefix="stemblend-stretch-") as temp:
        total = clip_frames + shift
        anchors = [tuple(points[0]), *((x, y + shift) for x, y in points[1:-1]), (points[-1][0] - 1, total - 1)]
        warped = {}
        for names in (("drums",), ("vocals", "bass", "other")):
            warped.update(_stretch({name: outgoing[name] for name in names}, total, anchors,
                                   Path(temp), started + budget, short_window=names == ("drums",)))
    # The outgoing fade reaches silence at the clip's end, so the few ms a
    # shift leaves over or short there are never heard.
    warped = {name: np.pad(data[:, :clip_frames], ((0, 0), (0, max(0, -shift)))) for name, data in warped.items()}
    native = points[0][0]
    splice = round(.05 * SR)
    ramp = np.linspace(0, 1, splice, dtype=np.float32)
    for name in STEMS:
        source, target = outgoing[name], warped[name]
        target[:, :native - splice] = source[:, :native - splice]
        target[:, native - splice:native] = (source[:, native - splice:native] * (1 - ramp)
                                             + target[:, native - splice:native] * ramp)
    return warped


# Two singers at once is the clash a listener notices first. Past this much of
# it the blend hands the vocal over at one moment instead of crossfading it.
VOCAL_CLASH_MAX_SEC = 1.0
VOCAL_OUT_FADE_SEC = .3    # the outgoing singer is gone by the swap
VOCAL_IN_FADE_SEC = .1     # and the incoming one is in just after it
# Stopping or starting a singer inside a phrase costs as much as losing this
# much singing, so the swap goes a little out of its way to a breath.
VOCAL_PHRASE_CUT_SEC = 1.5
VOCAL_BREATH_SEC = .15


def _vocal_swap(out_vocals, in_vocals, mix_rms, frames, fading=True):
    """The frame where the outgoing singer hands over to the incoming one: the
    moment that silences the least singing, each side counted at the level the
    crossfade would have given it (`fading`; Stem Beats plays both in full), and
    that falls between phrases where one is near. Mono stems; the gate is the clip verifier's own."""
    import clip_qa

    out_on, in_on = (clip_qa._gate(clip_qa._frame_rms(v, SR), mix_rms) for v in (out_vocals, in_vocals))
    count = min(out_on.size, in_on.size)
    hop = clip_qa._gate_hop_sec(SR)
    at = (np.arange(count) + .5) / count * (np.pi / 2)
    out_heard, in_heard = (np.cos(at), np.sin(at)) if fading else (1, 1)
    heard_out = np.concatenate([[0.0], np.cumsum(out_on[:count] * out_heard)]) * hop
    heard_in = np.concatenate([[0.0], np.cumsum(in_on[:count] * in_heard)]) * hop
    fade, breath = round(VOCAL_OUT_FADE_SEC / hop), max(1, round(VOCAL_BREATH_SEC / hop))

    def mid_phrase(on, k):
        return bool(on[max(0, k - breath):k].any() and on[k:k + breath].any())

    # Both seams stay whole: the clip opens on the outgoing track and closes
    # on the incoming one, each with its own singer.
    first = round(.35 / hop) + fade
    best = min(range(first, count - first), key=lambda k: (
        heard_out[count] - heard_out[k - fade] + heard_in[k]
        + VOCAL_PHRASE_CUT_SEC * (mid_phrase(out_on, k - fade) + mid_phrase(in_on, k))))
    return min(frames, round(best * hop * SR))


def _swap_for_clash(out_vocals, in_vocals, out_part, in_part, bed, frames, fading=True):
    """The swap frame when the vocals as mixed (`out_part`, `in_part`, over
    `bed`) would clash, else None."""
    import clip_qa

    mix_rms = clip_qa._frame_rms(_mono(bed + out_part + in_part), SR)
    if clip_qa.overlap_sec(SR, frames, mix_rms, _mono(out_part), _mono(in_part)) <= VOCAL_CLASH_MAX_SEC:
        return None
    return _vocal_swap(_mono(out_vocals), _mono(in_vocals), mix_rms, frames, fading)


def _one_singer(swap, at):
    """Each singer's gain at the frames `at`, with the vocal handed over at
    `swap`. Both sing at full level: there is only ever one of them."""
    return (np.clip((swap - at) / (VOCAL_OUT_FADE_SEC * SR), 0, 1),
            np.clip((at - swap) / (VOCAL_IN_FADE_SEC * SR), 0, 1))


# Two basslines fading across each other blur into one low rumble, so past this
# much of it the bass changes hands on one bar line. Both move together over the
# fade and are done just before the beat, as Hot Mix's bass swap is (radio.liq):
# a fade running across the kick blunts it.
BASS_CLASH_MAX_SEC = 1.0
BASS_FADE_SEC = .14
BASS_LEAD_SEC = .01
# A bass this far under the other neither muddies it nor fills in for it.
BASS_FAINT = 10 ** (-10 / 20)
# What a bar further from the middle costs, in seconds without a bassline.
BASS_BAR_COST_SEC = .25


def _bass_swap(out_bass, in_bass, out_part, in_part, bed, bars_sec, frames):
    """The frame of the bar line where the outgoing bassline hands over to the
    incoming one, or None when the crossfaded pair (`out_part`, `in_part`, over
    `bed`) would hardly clash or no bar line is near the middle. It is the line
    that leaves the least time on a silent or faint bass while the other one
    plays, so a light incoming bass takes over late."""
    import clip_qa

    hop = clip_qa._gate_hop_sec(SR)
    mix_rms = clip_qa._frame_rms(_mono(bed + out_part + in_part), SR)

    def heard(part):
        rms = clip_qa._frame_rms(_mono(part), SR)
        return rms, clip_qa._gate(rms, mix_rms)

    (a, a_on), (b, b_on) = heard(out_part), heard(in_part)
    clash = a_on & b_on & (a > b * BASS_FAINT) & (b > a * BASS_FAINT)
    if np.count_nonzero(clash) * hop <= BASS_CLASH_MAX_SEC:
        return None
    # The middle half, with room for a bar line that sits a hair past its edge.
    lines = [b for b in bars_sec or [] if .23 <= b * SR / frames <= .77]
    if not lines:
        return None
    (a, a_on), (b, b_on) = heard(out_bass), heard(in_bass)
    out_missing, in_missing = b_on & (a < b * BASS_FAINT), a_on & (b < a * BASS_FAINT)
    middle, bar = frames / SR / 2, float(np.median(np.diff(bars_sec)))

    def cost(line):
        k = round(line / hop)
        empty = np.count_nonzero(out_missing[:k]) + np.count_nonzero(in_missing[k:])
        return empty * hop + BASS_BAR_COST_SEC * abs(line - middle) / bar

    return round(min(lines, key=cost) * SR)


# The blend holds parts of both tracks back, so its middle sags against the
# songs either side. It is lifted to within this much of a straight line from how
# loud the clip opens to how loud it closes, and never by more than the second.
LEVEL_SAG_DB = 1.0
LEVEL_LIFT_MAX_DB = 6.0


def _held_level(mix):
    """The gain, one per frame, that keeps the clip's loudness from sagging: a
    slow ride, nothing at either end, and never past the peak ceiling. Where the
    sum itself is over the ceiling it turns that part down, not the whole clip,
    which would step at both seams."""
    import clip_qa

    frames = mix.shape[1]
    step = round(.1 * SR)
    at = np.arange(0, frames, step)
    total = np.concatenate([[0.0], np.cumsum(clip_qa.k_weighted_power(mix.T, SR))])
    half = round(1.5 * SR)
    lo, hi = np.maximum(at - half, 0), np.minimum(at + half, frames)
    loud = 10 * np.log10(np.maximum((total[hi] - total[lo]) / (hi - lo), 1e-9))
    line = np.linspace(loud[0], loud[-1], len(at))
    lift = np.clip(line - LEVEL_SAG_DB - loud, 0, LEVEL_LIFT_MAX_DB)
    lift *= np.clip(np.minimum(at, frames - at) / SR, 0, 1)
    peaks = np.maximum.reduceat(np.max(np.abs(mix), axis=0), at)
    room = 20 * np.log10(10 ** (-1.01 / 20) / np.maximum(peaks, 1e-9))
    # The lowest room within a second, then a one-second average: every value
    # averaged has seen the peak under it, so the ride cannot pass the ceiling.
    room = np.lib.stride_tricks.sliding_window_view(np.pad(room, 10, mode="edge"), 21).min(axis=1)
    smooth = np.convolve(np.pad(np.minimum(lift, room), 5, mode="edge"), np.full(11, 1 / 11), mode="valid")
    return (10 ** (np.interp(np.arange(frames), at, smooth) / 20)).astype(np.float32)


# --- Regular Stem Blend render spec (#2638) -------------------------------
# A shape is data: per-stem gain envelopes over the clip's eight bars, plus
# optional filters, a loop and a vocal hold. `controller/src/schemas/stem-blend-spec.ts`
# is the definition; the worker validates every field it is handed, so an
# unknown version or a malformed spec fails the render and the seam falls back
# to the normal transition rather than guessing.

REGULAR_SPEC_VERSION = 1
REGULAR_SPEC_BARS = 8
REGULAR_BASE_STYLES = ("drums-late", "rhythm-late", "vocals-late")
REGULAR_NEW_SHAPES = ("loop-tighten", "drum-band-split", "filtered-exit", "held-vocal", "harmonic-sustain")
REGULAR_SHAPES = REGULAR_BASE_STYLES + REGULAR_NEW_SHAPES
_ENV_CURVES = ("cos", "sin")
_FILTER_TYPES = ("highpass", "lowpass")
_LOOP_EDGE_SEC = .005


def _regular_envelope_map(delays=None):
    delays = delays or {}
    out = {}
    for name in STEMS:
        if name in delays:
            out[name] = {"from": delays[name] * REGULAR_SPEC_BARS, "to": REGULAR_SPEC_BARS, "curve": "sin"}
        else:
            out[name] = {"from": 0, "to": REGULAR_SPEC_BARS, "curve": "sin"}
    return out


def _regular_outgoing_map():
    return {name: {"from": 0, "to": REGULAR_SPEC_BARS, "curve": "cos"} for name in STEMS}


# The three original shapes, for an older controller that sends only
# `regular_style`. Their specs are the same data the controller now sends.
_DEFAULT_REGULAR_SPECS = {
    "drums-late": {
        "version": REGULAR_SPEC_VERSION, "shape": "drums-late", "bars": REGULAR_SPEC_BARS,
        "outgoing": _regular_outgoing_map(), "incoming": _regular_envelope_map({"drums": .5}),
    },
    "rhythm-late": {
        "version": REGULAR_SPEC_VERSION, "shape": "rhythm-late", "bars": REGULAR_SPEC_BARS,
        "outgoing": _regular_outgoing_map(), "incoming": _regular_envelope_map({"drums": .5, "bass": .5}),
    },
    "vocals-late": {
        "version": REGULAR_SPEC_VERSION, "shape": "vocals-late", "bars": REGULAR_SPEC_BARS,
        "outgoing": _regular_outgoing_map(), "incoming": _regular_envelope_map({"vocals": .75}),
    },
}


def _regular_number(value, low, high):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and np.isfinite(value) and low <= value <= high)


def _regular_validate_spec(raw):
    """Validate a render spec, raising ValueError on anything unknown or
    malformed. `version` is checked first: a spec from a newer controller is
    refused, never half-read."""
    if not isinstance(raw, dict):
        raise ValueError("Invalid Regular Stem Blend spec")
    if raw.get("version") != REGULAR_SPEC_VERSION:
        raise ValueError("Unsupported Regular Stem Blend spec version")
    shape = raw.get("shape")
    if not isinstance(shape, str) or shape not in REGULAR_SHAPES:
        raise ValueError("Unknown Regular Stem Blend shape")
    if raw.get("bars") != REGULAR_SPEC_BARS:
        raise ValueError("Invalid Regular Stem Blend spec bars")
    for side in ("outgoing", "incoming"):
        envs = raw.get(side)
        if not isinstance(envs, dict) or set(envs) != set(STEMS):
            raise ValueError("Invalid Regular Stem Blend spec envelopes")
        for name in STEMS:
            env = envs[name]
            if (not isinstance(env, dict)
                    or not _regular_number(env.get("from"), 0, REGULAR_SPEC_BARS)
                    or not _regular_number(env.get("to"), 0, REGULAR_SPEC_BARS)
                    or not env["to"] > env["from"]
                    or env.get("curve") not in _ENV_CURVES):
                raise ValueError("Invalid Regular Stem Blend spec envelope")
    filters = raw.get("filters")
    if filters is not None:
        if not isinstance(filters, list) or len(filters) > 8:
            raise ValueError("Invalid Regular Stem Blend spec filters")
        for f in filters:
            if (not isinstance(f, dict)
                    or f.get("side") not in ("outgoing", "incoming")
                    or not isinstance(f.get("stems"), list) or not f["stems"]
                    or len(f["stems"]) > len(STEMS) or len(set(f["stems"])) != len(f["stems"])
                    or any(s not in STEMS for s in f["stems"])
                    or f.get("type") not in _FILTER_TYPES
                    or not _regular_number(f.get("fromBar"), 0, REGULAR_SPEC_BARS)
                    or not _regular_number(f.get("toBar"), 0, REGULAR_SPEC_BARS)
                    or not f["toBar"] > f["fromBar"]
                    or not _regular_number(f.get("startHz"), 0, 20000) or not f["startHz"] > 0
                    or not _regular_number(f.get("endHz"), 0, 20000) or not f["endHz"] > 0):
                raise ValueError("Invalid Regular Stem Blend spec filter")
    loop = raw.get("loop")
    if loop is not None:
        steps = loop.get("steps") if isinstance(loop, dict) else None
        if (not isinstance(loop, dict) or loop.get("side") != "outgoing"
                or not isinstance(loop.get("stems"), list) or not loop["stems"]
                or len(loop["stems"]) > len(STEMS) or len(set(loop["stems"])) != len(loop["stems"])
                or any(s not in STEMS for s in loop["stems"])
                or not _regular_number(loop.get("sourceBar"), 0, REGULAR_SPEC_BARS - 1)
                or not _regular_number(loop.get("fromBar"), 0, REGULAR_SPEC_BARS)
                or not isinstance(steps, list) or not 1 <= len(steps) <= 8):
            raise ValueError("Invalid Regular Stem Blend spec loop")
        lengths = []
        total = 0
        for step in steps:
            if (not isinstance(step, dict) or not _regular_number(step.get("length"), 0, REGULAR_SPEC_BARS)
                    or not step["length"] > 0 or type(step.get("count")) is not int
                    or not 1 <= step["count"] <= 16):
                raise ValueError("Invalid Regular Stem Blend spec loop step")
            lengths.append(step["length"])
            total += step["length"] * step["count"]
        if loop["sourceBar"] + max(lengths) > REGULAR_SPEC_BARS or loop["fromBar"] + total > REGULAR_SPEC_BARS:
            raise ValueError("Regular Stem Blend spec loop runs outside the clip")
    hold = raw.get("vocalHold")
    if hold is not None:
        if (not isinstance(hold, dict)
                or not _regular_number(hold.get("fromBar"), 0, REGULAR_SPEC_BARS)
                or not _regular_number(hold.get("toBar"), 0, REGULAR_SPEC_BARS)
                or not hold["toBar"] > hold["fromBar"]):
            raise ValueError("Invalid Regular Stem Blend spec vocal hold")
    return raw


def _regular_spec(req):
    raw = req.get("regular_spec")
    style = req.get("regular_style")
    if raw is None:
        if isinstance(style, str) and style in _DEFAULT_REGULAR_SPECS:
            return _DEFAULT_REGULAR_SPECS[style]
        raise ValueError("Unknown Regular Stem Blend style")
    spec = _regular_validate_spec(raw)
    if style is not None and style != spec["shape"]:
        raise ValueError("Regular Stem Blend style disagrees with its spec")
    return spec


def _envelope_gain(env, position, bars):
    start, end = env["from"] / bars, env["to"] / bars
    curve = env["curve"]
    if curve == "cos":
        if start == 0.0 and end == 1.0:
            return np.cos(position * (np.pi / 2)).astype(np.float32)
        ramp = np.clip((position - start) / (end - start), 0.0, 1.0)
        return np.cos(ramp * (np.pi / 2)).astype(np.float32)
    ramp = np.clip((position - start) / (end - start), 0.0, 1.0)
    return np.sin(ramp * (np.pi / 2)).astype(np.float32)


def _apply_spec_loop(outgoing, loop, frames, bars):
    """Replace the named outgoing stems from `fromBar` with slices lifted from
    `sourceBar`, laid end to end: the loop tighten's last bar, half and quarter."""
    from_frame = round(loop["fromBar"] / bars * frames)
    source_frame = round(loop["sourceBar"] / bars * frames)
    edge = max(1, round(_LOOP_EDGE_SEC * SR))
    fade = np.linspace(0.0, 1.0, edge, dtype=np.float32)
    steps = [(max(1, round(step["length"] / bars * frames)), step["count"]) for step in loop["steps"]]
    used = sum(length * count for length, count in steps)
    if from_frame + used > frames:
        raise ValueError("Regular Stem Blend spec loop does not fit the clip")
    for name in loop["stems"]:
        source = outgoing[name]
        pieces = []
        for length, count in steps:
            for _ in range(count):
                piece = source[:, source_frame:source_frame + length].copy()
                if piece.shape[1] < length:
                    piece = np.pad(piece, ((0, 0), (0, length - piece.shape[1])))
                e = min(edge, length // 2)
                if e:
                    piece[:, :e] *= fade[:e]
                    piece[:, -e:] *= fade[:e][::-1]
                pieces.append(piece)
        joined = np.concatenate(pieces, axis=1)
        outgoing[name] = np.concatenate([source[:, :from_frame], joined, source[:, from_frame + used:]], axis=1)[:, :frames]


def _apply_spec_filters(parts, filters, frames, bars):
    """Apply the spec's filters. A fixed frequency (`startHz == endHz`) is one
    filtfilt pass; a sweep blends between the two filtered copies across the
    bar span, and holds the end frequency after it."""
    from scipy.signal import butter, sosfiltfilt

    for filt in filters:
        start = round(filt["fromBar"] / bars * frames)
        end = round(filt["toBar"] / bars * frames)
        for name in filt["stems"]:
            data = parts[filt["side"]][name]
            if end <= start:
                continue

            def filtered(hz):
                sos = butter(2, hz, btype=filt["type"], fs=SR, output="sos")
                return sosfiltfilt(sos, data, axis=1).astype(np.float32)

            beginning, ending = filtered(filt["startHz"]), filtered(filt["endHz"])
            out = data.copy()
            if filt["startHz"] == filt["endHz"]:
                out[:, start:] = ending[:, start:]
            else:
                w = np.linspace(0.0, 1.0, end - start, dtype=np.float32)
                out[:, start:end] = beginning[:, start:end] * (1 - w) + ending[:, start:end] * w
                out[:, end:] = ending[:, end:]
            parts[filt["side"]][name] = out


def _render_regular(req):
    """Use the admitted sample-exact windows and the Regular Stem Blend shape
    named by the request's render spec."""
    spec = _regular_spec(req)
    shape = spec["shape"]
    bars = spec["bars"]
    out_spec, in_spec, output = (req.get(key) for key in ("outgoing", "incoming", "output"))
    if not isinstance(out_spec, dict) or not isinstance(in_spec, dict):
        raise ValueError("Missing Regular Stem Blend windows")
    _check_workspace(output, out_spec, in_spec)

    def frame_count(spec):
        start, end = spec.get("startSample"), spec.get("endSample")
        if type(start) is not int or type(end) is not int or not 0 <= start < end <= 1200 * SR:
            raise ValueError("Invalid Regular Stem Blend window")
        return end - start

    def window(planned, separated):
        """The planned window's own frames within what was separated for it."""
        if planned is None:
            return separated, slice(None)
        count, first = frame_count(planned), planned["startSample"] - separated["startSample"]
        if first < 0 or planned["endSample"] > separated["endSample"]:
            raise ValueError("Regular Stem Blend window was not separated")
        return planned, slice(first, first + count)

    started = time.monotonic()
    out_wide, in_wide = frame_count(out_spec), frame_count(in_spec)
    if max(out_wide, in_wide) > 120 * SR:
        raise ValueError("Regular Stem Blend windows have insufficient coverage")
    # `blend` names the plain blend inside wider windows; the rest of them is
    # there for the handover to be chosen from (stem_handover.py).
    planned = req.get("blend") or {}
    out_plan, out_part_of = window(planned.get("outgoing"), out_spec)
    in_plan, in_part_of = window(planned.get("incoming"), in_spec)
    frames, in_frames = frame_count(out_plan), frame_count(in_plan)
    stretch = _stretch_points(req, frames, in_frames)
    if not 2 * SR < (in_frames if stretch else frames) <= in_frames <= 120 * SR:
        raise ValueError("Regular Stem Blend windows have insufficient coverage")
    outgoing = _read(out_spec["directory"], "tail", out_wide)
    incoming = _read(in_spec["directory"], "head", in_wide)
    out_level, in_level = _levels(req)
    no_handover = None  # why this is the plain blend, when one was asked for
    if shape not in REGULAR_BASE_STYLES:
        no_handover = "its shape renders its own envelopes"
    if stretch and req.get("handover") is not None and shape in REGULAR_BASE_STYLES:
        made = None
        try:
            import stem_handover

            made = stem_handover.render(req, outgoing, incoming, (out_level, in_level), started)
        except TimeoutError:
            raise
        except NoHandover as e:
            no_handover = str(e)
        except Exception as e:  # noqa: BLE001 - the plain blend is still there
            _log(f"New Style Stem Blend: no handover ({e})")
            no_handover = "the handover could not be made"
        if made is not None:
            return _finish_regular(req, made["mix"], made["placed"], made["tail"], made["head"]["drums"], in_level,
                                   made["bars_sec"], 4, started, {
                                       **({"kick_shift_ms": round(made["shift"] / SR * 1000, 1)} if made["shift"] else {}),
                                       "handover": made["answer"]}, entry=made["entry"])
    outgoing = {name: data[:, out_part_of] for name, data in outgoing.items()}
    incoming = {name: data[:, in_part_of] for name, data in incoming.items()}
    shift = 0
    if stretch:
        try:
            shift = _kick_shift(outgoing["drums"], incoming["drums"], stretch, in_frames,
                                *_grid(req, in_plan["startSample"]))
        except Exception as e:  # noqa: BLE001 - the tempo match stands without it
            _log(f"New Style Stem Blend: kicks not aligned ({e})")
        outgoing = _tempo_matched(outgoing, stretch, in_frames, req, started, shift)
        frames = in_frames

    if spec.get("loop"):
        _apply_spec_loop(outgoing, spec["loop"], frames, bars)
    if spec.get("filters"):
        incoming = {name: data[:, :frames] for name, data in incoming.items()}
        _apply_spec_filters({"outgoing": outgoing, "incoming": incoming}, spec["filters"], frames, bars)

    position = np.linspace(0.0, 1.0, frames, endpoint=True, dtype=np.float32)
    mix = np.zeros((2, frames), dtype=np.float32)
    placed = {"out": {}, "in": {}}  # mono copies for the verifier, never mixed
    swap = bass_swap = None
    # The bass is judged against the rest of the bed, so it follows it there.
    for name in ("drums", "other", "bass", "vocals") if stretch else ("drums", "bass", "other", "vocals"):
        out_gain = _envelope_gain(spec["outgoing"][name], position, bars)
        in_gain = _envelope_gain(spec["incoming"][name], position, bars)
        # The same two products, in the same order, as one expression: the
        # sum is bit-identical, the parts are kept for the verifier.
        out_part = (outgoing[name] * out_level) * out_gain
        in_part = (incoming[name][:, :frames] * in_level) * in_gain
        if name == "bass" and stretch:
            try:
                bass_swap = _bass_swap(outgoing[name] * out_level, incoming[name][:, :frames] * in_level,
                                       out_part, in_part, mix, _grid(req, in_plan["startSample"])[0], frames)
            except Exception as e:  # noqa: BLE001 - the crossfade stands without it
                _log(f"New Style Stem Blend: bass not swapped ({e})")
            if bass_swap is not None:
                # Each plays at full level: there is only ever one of them.
                done = bass_swap - BASS_LEAD_SEC * SR
                turn = np.clip((np.arange(frames, dtype=np.float32) - done) / (BASS_FADE_SEC * SR) + 1, 0, 1) * (np.pi / 2)
                out_part = (outgoing[name] * out_level) * np.cos(turn).astype(np.float32)
                in_part = (incoming[name][:, :frames] * in_level) * np.sin(turn).astype(np.float32)
        # Vocals come last, so `mix` is everything else. Tempo match only:
        # without it a render stays what it always was.
        if name == "vocals" and stretch:
            try:
                swap = _swap_for_clash(outgoing[name] * out_level, incoming[name][:, :frames] * in_level,
                                       out_part, in_part, mix, frames)
            except Exception as e:  # noqa: BLE001 - the crossfade stands without it
                _log(f"New Style Stem Blend: singers not swapped ({e})")
            if swap is not None:
                fade_out, fade_in = _one_singer(swap, np.arange(frames, dtype=np.float32))
                out_part = (outgoing[name] * out_level) * fade_out
                in_part = (incoming[name][:, :frames] * in_level) * fade_in
        mix += out_part + in_part
        if name in QA_STEMS:
            placed["out"][name], placed["in"][name] = _mono(out_part), _mono(in_part)
    bars_grid, beats_per_bar = _grid(req, in_plan["startSample"])
    return _finish_regular(req, mix, placed, outgoing, incoming["drums"][:, :frames], in_level, bars_grid, beats_per_bar, started, {
        **({"kick_shift_ms": round(shift / SR * 1000, 1)} if shift else {}),
        **({"vocal_swap_sec": round(swap / SR, 2)} if swap is not None else {}),
        **({"bass_swap_sec": round(bass_swap / SR, 2)} if bass_swap is not None else {}),
        **({"no_handover": no_handover} if no_handover else {})}, held=bool(stretch), spec=spec)


def _write_parts(output, mix, entry):
    """The clip again as its two parts, so the station names the incoming song
    as it enters, not while the outgoing one still plays alone. The two hold
    identical samples where the mixer overlaps them."""
    seam = round(.3 * SR)
    for name, audio in (("lead.wav", mix[:, :entry + seam]), ("entry.wav", mix[:, entry:])):
        with Path(output).with_name(name).open("xb") as file:
            sf.write(file, audio.T, SR, subtype="FLOAT", format="WAV")


def _finish_regular(req, mix, placed, outgoing, in_drums, in_level, bars, beats_per_bar, started, answer, held=True, entry=None, spec=None):
    """Hold the level, keep the peak, write the clip and measure it. `entry` is
    the frame the incoming song enters at, when that is not the clip's start."""
    output, frames = req["output"], mix.shape[1]
    level = 1.0
    if held:
        try:
            level = _held_level(mix)
            mix *= level
        except Exception as e:  # noqa: BLE001 - the mix stands without it
            _log(f"New Style Stem Blend: level not held ({e})")
    peak = float(np.max(np.abs(mix)))
    limit = 1.0  # the whole-clip scale, for the verifier's limit_db only
    if peak > 10 ** (-1 / 20):
        mix *= 10 ** (-1 / 20) / peak
        limit = 10 ** (-1 / 20) / peak
    applied = level * limit
    edge = max(1, int(.01 * SR))
    ramp = np.linspace(0.0, 1.0, edge, dtype=np.float32)
    mix[:, :edge] *= ramp
    mix[:, -edge:] *= ramp[::-1]
    with Path(output).open("xb") as file:
        sf.write(file, mix.T, SR, subtype="PCM_16", format="WAV")
    if entry is not None:
        _write_parts(output, mix, entry)
    hold = (spec or {}).get("vocalHold")
    vocal_hold_sec = (hold["fromBar"] * frames / (spec["bars"] * SR), hold["toBar"] * frames / (spec["bars"] * SR)) if hold else None
    # The clip verifier, after the write. The window holds no audio outside
    # the clip, so the level step is absent here; the clip's edges are the
    # tracks themselves at full gain.
    def qa_inputs():
        return dict(
            clip=mix.T,
            out_placed={k: v * applied for k, v in placed["out"].items()},
            in_placed={k: v * applied for k, v in placed["in"].items()},
            in_drums_ref=_mono(in_drums) * (in_level * applied),
            in_bars_sec=bars, beats_per_bar=beats_per_bar,
            limit_scale=min(1.0, float(np.min(applied))),
            out_tail_stems={name: _mono(outgoing[name]) for name in STEMS},
            blend_start_sec=0.0,
            vocal_hold_sec=vocal_hold_sec,
        )
    qa = _measure("New Style Stem Blend", qa_inputs, req, started)
    return {"ok": True, "path": output, "clip_sec": frames / SR, **answer,
            **({"qa": qa} if qa is not None else {})}


# The incoming rhythm and bass wait for the planned handover, so a song whose
# music stops well before it leaves a hole, and they come in on an earlier bar line.
# Only when that saves more than a bar of it: a one-bar gap is an ordinary break,
# and moving for it was no better by ear. Music this far under the song's own
# level has stopped.
MUSIC_STOPPED = 10 ** (-12 / 20)


def _handover(outgoing, timing):
    """The clip second the incoming rhythm and bass take over: the planned one,
    or the bar line before it that leaves the least time without the outgoing
    drums, bass and melody, each second of them it cuts short counted against it."""
    import clip_qa

    planned, entry, end = (timing[k] / SR for k in ("handoverFrame", "incomingEntryFrame", "outgoingEndFrame"))
    beat = timing["tempoPeriodSeconds"]
    hop, frame = .05, .4  # long enough to span the gap between two hits
    music = clip_qa._frame_rms(_mono(sum(outgoing[name] for name in ("drums", "bass", "other"))), SR, frame, hop)
    playing = clip_qa._gate(music, music)
    if not playing.any():
        return planned
    playing = music >= np.median(music[playing]) * MUSIC_STOPPED
    at = np.arange(music.size) * hop + frame / 2
    shared = (at >= entry) & (at < end)

    def cost(line):
        return hop * (np.count_nonzero(shared & ~playing & (at < line)) + np.count_nonzero(shared & playing & (at >= line)))

    # Four beats of the incoming opening first, for its drums to rise over.
    lines = np.arange(planned, entry + 4 * beat - 1e-6, -4 * beat)
    if not lines.size:
        return planned
    best = min(lines, key=cost)
    return float(best) if cost(planned) - cost(best) > 4 * beat else planned


def _mix_beats(outgoing, incoming, timing, style, out_level, in_level, placed=None):
    """The live Stem Beats envelopes, on the planned render clock. `placed`,
    a dict, collects each side's QA_STEMS as mono full-clip arrays for the
    verifier; it never changes the mix. Returns the mix, the clip frame the
    singers swap at (None when they barely meet) and the clip second of the
    handover when it moved off the plan, else None."""
    if style not in ("long-blend", "short-exchange", "bass-swap", "drums-first"):
        raise ValueError("Unknown Stem Beats mix style")
    frames = timing["clipFrames"]
    entry = timing["incomingEntryFrame"]
    out_end = timing["outgoingEndFrame"]
    arrival = timing["handoverFrame"] / SR
    period = timing.get("tempoPeriodSeconds")
    if not isinstance(period, (int, float)) or not np.isfinite(period) or period <= 0:
        raise ValueError("Invalid Stem Beats beat period")
    moved = None
    try:
        early = _handover(outgoing, timing)
        if early < arrival:
            arrival = moved = early
    except Exception as e:  # noqa: BLE001 - the planned handover stands
        _log(f"Stem Beats: handover left where it was planned ({e})")
    time_sec = np.arange(frames) / SR
    cross_start = max(entry / SR, arrival - (32 if style == "drums-first" else 4) * period)
    rhythm = np.clip((time_sec - cross_start) / (arrival - cross_start), 0, 1)
    exchange_beats = 1 if style == "bass-swap" else 4
    exchange = np.clip((time_sec - arrival) / (exchange_beats * period) + .5, 0, 1)
    mix = np.zeros((2, frames), dtype=np.float32)
    swap = None
    # Vocals come last, so `mix` is everything else.
    for name in ("drums", "bass", "other", "vocals"):
        out_env = np.ones(out_end)
        if name in ("other", "vocals"):
            out_env *= np.clip((out_end - np.arange(out_end)) / (.03 * SR), 0, 1)
        in_env = rhythm[entry:] if name in ("drums", "bass") else np.ones(frames - entry)
        if ((style in ("short-exchange", "drums-first") and name in ("bass", "other"))
                or (style == "bass-swap" and name == "bass")):
            out_env *= 1 - exchange[:out_end]
            in_env = exchange[entry:]
        out_part = (outgoing[name][:, :out_end] * out_level) * out_env
        in_part = (incoming[name] * in_level) * in_env
        if name == "vocals":
            both = out_end - entry  # both songs play in full from entry to out_end
            try:
                swap = _swap_for_clash(out_part[:, entry:], in_part[:, :both], out_part[:, entry:],
                                       in_part[:, :both], mix[:, entry:out_end], both, fading=False)
            except Exception as e:  # noqa: BLE001 - the mix stands without it
                _log(f"Stem Beats: singers not swapped ({e})")
            if swap is not None:
                swap += entry
                out_part = out_part * _one_singer(swap, np.arange(out_end))[0]
                in_part = in_part * _one_singer(swap, np.arange(entry, frames))[1]
        mix[:, :out_end] += out_part
        mix[:, entry:] += in_part
        if placed is not None and name in QA_STEMS:
            try:
                o, i = np.zeros(frames, np.float32), np.zeros(frames, np.float32)
                o[:out_end], i[entry:] = _mono(out_part), _mono(in_part)
                placed.setdefault("out", {})[name], placed.setdefault("in", {})[name] = o, i
            except Exception:  # noqa: BLE001 - a verifier input, never the render
                placed["failed"] = True
    if not np.isfinite(mix).all() or float(np.max(np.abs(mix))) < 1e-8:
        raise ValueError("Stem Beats render contains no usable audio")
    return mix, swap, moved


def _apply_brightness(outgoing, out_end, period):
    from scipy.signal import butter, sosfiltfilt

    if not isinstance(period, (int, float)) or not np.isfinite(period) or period <= 0:
        raise ValueError("Invalid Stem Beats beat period")
    frames = min(out_end, round(16 * period * SR))
    if frames <= 16:
        return
    ramp = np.linspace(0, 1, frames, dtype=np.float32)
    amount = (10 ** (-3 / 20) - 1) * ramp * ramp * (3 - 2 * ramp)
    highpass = butter(2, 7000, btype="highpass", fs=SR, output="sos")
    for name in ("drums", "other"):
        part = outgoing[name]
        high = sosfiltfilt(highpass, part, axis=1)
        part[:, out_end - frames:out_end] += high[:, out_end - frames:out_end] * amount


def _read_edge(spec, count):
    original, sr = sf.read(Path(spec["directory"]) / "original-edge.flac", dtype="float32", always_2d=True)
    if sr != SR or original.shape != (count, 2) or not np.isfinite(original).all():
        raise ValueError("Stem Beats original-audio seam guard is invalid")
    return original.T


def _apply_seam_guards(audio, out_spec, in_spec, timing, out_level, in_level):
    guard = round(.3 * SR)
    join = round(.25 * SR)
    native_start = timing["releaseEndFrame"]
    native_frames = timing["clipFrames"] - native_start
    if timing["incomingEntryFrame"] < guard + join or native_frames < guard + join:
        raise ValueError("Insufficient original audio for the Stem Beats clip seams")
    start = _read_edge(out_spec, guard + join) * out_level
    end = _read_edge(in_spec, native_frames) * in_level
    ramp = (.5 - .5 * np.cos(np.linspace(0, np.pi, join))).astype(np.float32)
    audio[:, :guard] = start[:, :guard]
    audio[:, guard:guard + join] = start[:, guard:] * (1 - ramp) + audio[:, guard:guard + join] * ramp
    audio[:, native_start:native_start + join] = audio[:, native_start:native_start + join] * (1 - ramp) + end[:, :join] * ramp
    audio[:, native_start + join:] = end[:, join:]


def _fit_beats_peak(audio, timing):
    """Limit the summed overlap with one smooth gain shared by both channels."""
    if not np.isfinite(audio).all():
        raise ValueError("Stem Beats render has non-finite samples")
    entry, end = timing["incomingEntryFrame"], timing["outgoingEndFrame"]
    guard = round(.3 * SR)
    if not guard < entry < end < audio.shape[1] - guard:
        raise ValueError("Stem Beats overlap intersects a seam guard")
    ceiling = 10 ** (-1.01 / 20)
    span = max(1, round(2 * timing["tempoPeriodSeconds"] * SR))
    # Only overlapping stems set the gain. Source peaks outside this interval
    # already air at station gain and must never cause a refusal or deeper cut.
    peaks = np.max(np.abs(audio[:, entry:end]), axis=0)
    if peaks.max() <= ceiling:
        return audio

    # Divide the overlap evenly so a short final block cannot force a fast
    # release. Each boundary takes the lower gain of its two neighbours.
    # Interpolation then stays below the safe gain throughout every block.
    count = (end - entry + span - 1) // span
    edges = np.linspace(entry, end, count + 1, dtype=int)
    maxima = np.maximum.reduceat(peaks, edges[:-1] - entry)
    gains = ceiling / np.maximum(ceiling, maxima)
    levels = np.minimum(np.r_[1., gains], np.r_[gains, 1.])
    edges = np.r_[max(guard, entry - span), edges, min(audio.shape[1] - guard, end + span)]
    levels = np.r_[1., levels, 1.]
    fitted = audio.copy()
    for start, stop, left, right in zip(edges, edges[1:], levels, levels[1:]):
        if left == right:
            fitted[:, start:stop] *= left
        else:
            phase = np.linspace(0, np.pi, stop - start, endpoint=False)
            fitted[:, start:stop] *= left + (right - left) * (.5 - .5 * np.cos(phase))
    if np.max(np.abs(fitted[:, entry:end])) > ceiling + 1e-6:
        raise ValueError("Stem Beats peak protection failed")
    return fitted


def render(req):
    """Write a bounded WAV audition; callers own and remove its workspace."""
    started = time.monotonic()
    if "regular_style" in req or "regular_spec" in req:
        return _render_regular(req)
    timing, out_spec, in_spec = (req.get(key) for key in ("timing", "outgoing", "incoming"))
    output = req.get("output")
    if not isinstance(timing, dict) or not isinstance(out_spec, dict) or not isinstance(in_spec, dict):
        raise ValueError("Missing Stem Beats audition plan")
    if timing.get("sampleRate") != SR or type(timing.get("clipFrames")) is not int:
        raise ValueError("Invalid Stem Beats audition clock")
    frames = timing["clipFrames"]
    entry = timing.get("incomingEntryFrame")
    handover = timing.get("handoverFrame")
    out_end = timing.get("outgoingEndFrame")
    resume = timing.get("incomingResumeSample")
    if (type(entry) is not int or type(handover) is not int or type(out_end) is not int
            or type(resume) is not int or not 0 <= entry < handover <= out_end <= frames
            or not 0 < resume <= 120 * SR or frames > 120 * SR
            or not isinstance(output, str) or not Path(output).is_absolute()):
        raise ValueError("Stem Beats audition plan is outside supported bounds")
    _check_workspace(output, out_spec, in_spec)
    out_ramp = timing.get("outgoingRamp")
    out_source = out_spec.get("endSample") - out_spec.get("startSample")
    if type(out_source) is not int or out_source <= 0:
        raise ValueError("Invalid outgoing Stem Beats window")
    outgoing = _read(out_spec["directory"], "tail", out_source)
    incoming = _read(in_spec["directory"], "head", resume)
    out_level, in_level = _levels(req)
    deadline = time.monotonic() + 90
    # The two stretches are most of the render and share nothing, so they run at
    # once, each in its own folder. The pool closes before the folder goes.
    with (tempfile.TemporaryDirectory(prefix="stembeats-render-") as temp,
          ThreadPoolExecutor(max_workers=1) as pool):
        out_scratch, in_scratch = Path(temp) / "outgoing", Path(temp) / "incoming"
        out_scratch.mkdir()
        in_scratch.mkdir()
        if out_ramp:
            start, finish, rate = (out_ramp.get(k) for k in ("startFrame", "endFrame", "rate"))
            if (type(start) is not int or type(finish) is not int or not isinstance(rate, (int, float))
                    or not np.isfinite(rate) or abs(rate - 1) > .06 + 1e-9
                    or not 0 < start < finish <= out_end or out_source != out_ramp.get("sourceEndSample") - out_spec["startSample"]):
                raise ValueError("Invalid outgoing Stem Beats ramp")
            prefix = max(0, start - SR)
            targets = sorted({start, finish, *range(start, finish, round(.05 * SR))} - {out_end - 1, out_end})
            anchors = [(round(t + (rate - 1) * (t - start) ** 2 / (2 * (finish - start))) - prefix, t - prefix)
                       for t in targets if prefix < t < out_end - 1]
            anchors.append((out_source - prefix - 1, out_end - prefix - 1))
            sliced = {name: data[:, prefix:] for name, data in outgoing.items()}
            stretching = pool.submit(_stretch, sliced, out_end - prefix, anchors, out_scratch, deadline)
        incoming_frames = frames - entry
        release_start = timing.get("releaseStartFrame") - entry
        release_end = timing.get("releaseEndFrame") - entry
        rate = timing.get("incomingRate")
        if (not isinstance(rate, (int, float)) or not np.isfinite(rate) or abs(rate - 1) > .08 + 1e-9
                or not 0 <= release_start <= release_end < incoming_frames):
            raise ValueError("Invalid incoming Stem Beats release")
        if abs(rate - 1) < 1e-8:
            if resume != incoming_frames:
                raise ValueError("Native tempo Stem Beats clock does not match its source")
            warped_in = incoming
        else:
            targets = sorted({release_start, release_end, incoming_frames - 1,
                              *range(release_start, release_end, round(.05 * SR))})
            anchors = []
            for target in targets:
                ramp = min(release_end - release_start, max(0, target - release_start))
                source = rate * min(target, release_start) + rate * ramp + (1 - rate) * ramp * ramp / (2 * (release_end - release_start))
                source += max(0, target - release_end)
                anchors.append((round(source), target))
            anchors[-1] = (resume - 1, incoming_frames - 1)
            warped_in = _stretch(incoming, incoming_frames, anchors, in_scratch, deadline)
        if out_ramp:
            warped = stretching.result()
            seam = min(round(.05 * SR), start - prefix)
            blend = np.linspace(0, 1, seam, dtype=np.float32)
            for name in STEMS:
                warped[name][:, :seam] = sliced[name][:, :seam] * (1 - blend) + warped[name][:, :seam] * blend
            outgoing = {name: np.concatenate((data[:, :prefix], warped[name]), axis=1)
                        for name, data in outgoing.items()}
        if any(outgoing[name].shape[1] != out_end for name in STEMS):
            raise ValueError("Outgoing Stem Beats window differs from the planned render clock")
        if req.get("brightness") is True:
            _apply_brightness(outgoing, out_end, timing.get("tempoPeriodSeconds"))
        placed = {}
        mix, swap, handed_over = _mix_beats(outgoing, warped_in, timing, req.get("mix_style"), out_level, in_level, placed)
        _apply_seam_guards(mix, out_spec, in_spec, timing, out_level, in_level)
        unfitted = mix
        mix = _fit_beats_peak(mix, timing)
        with Path(output).open("xb") as file:
            sf.write(file, mix.T, SR, subtype="FLOAT", format="WAV")
        _write_parts(output, mix, entry)
        # The clip verifier, after all three writes. lead.wav and entry.wav are
        # slices of this same mix, so measuring the mix measures every clip.
        # Inside the two seam guards the clip is the original audio, which the
        # placed stems (the stem mix the guards replaced) only approximate.
        def qa_inputs():
            if placed.get("failed") or "out" not in placed:
                raise ValueError("the placed stems were not collected")
            in_drums = np.zeros(frames, np.float32)
            in_drums[entry:] = _mono(warped_in["drums"]) * in_level
            bars, beats_per_bar = _grid(req)
            return dict(
                clip=mix.T,
                out_placed=placed["out"], in_placed=placed["in"],
                in_drums_ref=in_drums,
                in_bars_sec=None if bars is None else incoming_clip_seconds(timing, bars),
                beats_per_bar=beats_per_bar,
                limit_scale=_deepest_gain(unfitted, mix),
                out_tail_stems={name: _mono(outgoing[name]) for name in STEMS},
                blend_start_sec=0.0,
            )
        qa = _measure("Stem Beats", qa_inputs, req, started)
    return {"ok": True, "path": output, "clip_sec": frames / SR,
            **({"handover_sec": round(handed_over, 3)} if handed_over is not None else {}),
            **({"vocal_swap_sec": round(swap / SR, 2)} if swap is not None else {}),
            **({"qa": qa} if qa is not None else {})}


def _deepest_gain(unfitted, fitted):
    """The deepest gain `_fit_beats_peak` applied, for the verifier's limit_db:
    1.0 when it handed the mix back untouched, else the lowest ratio of the
    fitted mix to the mix before the fit. Its gain is one envelope shared by
    both channels, so the louder channel's ratio is that gain; samples too
    quiet to carry it are skipped. Reads both, writes nothing."""
    if fitted is unfitted:
        return 1.0
    before = np.max(np.abs(unfitted), axis=0)
    audible = before > 1e-4
    if not audible.any():
        return None
    ratio = np.max(np.abs(fitted), axis=0)[audible] / before[audible]
    return min(1.0, float(ratio.min()))


def incoming_clip_seconds(timing, source_sec):
    """Where each incoming source time (seconds in the incoming recording; its
    window starts at 0) lands on the clip, through the same time map the render
    hands Rubber Band: rate `incomingRate` from `incomingEntryFrame`, a linear
    rate release to 1 between `releaseStartFrame` and `releaseEndFrame`, native
    after. Times outside the clip are dropped."""
    entry = timing["incomingEntryFrame"]
    rate = float(timing["incomingRate"])
    rel_start = timing["releaseStartFrame"] - entry
    rel_end = timing["releaseEndFrame"] - entry
    span = timing["clipFrames"] - entry
    # Every 32nd frame (0.7 ms) and the last: the map is piecewise linear or
    # quadratic, so interpolating it this finely is exact to well under a
    # sample, at 1/32 of the memory of a per-frame array.
    target = np.append(np.arange(0, span, 32, dtype=np.float64), float(span))
    ramp = np.clip(target - rel_start, 0, rel_end - rel_start)
    source = rate * np.minimum(target, rel_start) + rate * ramp + np.maximum(0, target - rel_end)
    if rel_end > rel_start:
        source += (1 - rate) * ramp * ramp / (2 * (rel_end - rel_start))
    frames = np.asarray(source_sec, dtype=np.float64) * SR
    keep = (frames >= source[0]) & (frames <= source[-1])
    return list((entry + np.interp(frames[keep], source, target)) / SR)
