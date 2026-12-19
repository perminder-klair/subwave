"""Render a short audition from two source-verified Stem Beats windows."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import numpy as np
import soundfile as sf

SR = 44_100
STEMS = ("vocals", "bass", "drums", "other")


def _read(folder, side, frames):
    parts = {}
    for name in STEMS:
        data, rate = sf.read(Path(folder) / f"{side}-{name}.flac", dtype="float32", always_2d=True)
        if rate != SR or data.shape != (frames, 2) or not np.isfinite(data).all():
            raise ValueError(f"Invalid {side} {name} audition stem")
        parts[name] = data.T
    return parts


def _stretch(parts, total, anchors, scratch, deadline):
    """Apply one Rubber Band time map to all stems and channels together."""
    source = np.concatenate([parts[name] for name in STEMS], axis=0).T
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
        process = subprocess.run([binary, "-q", "-3", "--no-threads", "--ignore-clipping",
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
    return {name: audio[:, index * 2:index * 2 + 2].T for index, name in enumerate(STEMS)}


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


def _render_regular(req):
    """Use the admitted sample-exact windows and the former Regular Blend mix."""
    delays = {
        "drums-late": {"drums": .5},
        "rhythm-late": {"drums": .5, "bass": .5},
        "vocals-late": {"vocals": .75},
    }
    style = req["regular_style"]
    if not isinstance(style, str) or style not in delays:
        raise ValueError("Unknown Regular Stem Blend style")
    out_spec, in_spec, output = (req.get(key) for key in ("outgoing", "incoming", "output"))
    if not isinstance(out_spec, dict) or not isinstance(in_spec, dict):
        raise ValueError("Missing Regular Stem Blend windows")
    _check_workspace(output, out_spec, in_spec)

    def frame_count(spec):
        start, end = spec.get("startSample"), spec.get("endSample")
        if type(start) is not int or type(end) is not int or not 0 <= start < end <= 1200 * SR:
            raise ValueError("Invalid Regular Stem Blend window")
        return end - start

    frames, in_frames = frame_count(out_spec), frame_count(in_spec)
    if not 2 * SR < frames <= in_frames <= 120 * SR:
        raise ValueError("Regular Stem Blend windows have insufficient coverage")
    outgoing = _read(out_spec["directory"], "tail", frames)
    incoming = _read(in_spec["directory"], "head", in_frames)
    out_level, in_level = _levels(req)

    position = np.linspace(0.0, 1.0, frames, endpoint=True, dtype=np.float32)
    out_gain = np.cos(position * (np.pi / 2)).astype(np.float32)
    mix = np.zeros((2, frames), dtype=np.float32)
    for name in ("drums", "bass", "other", "vocals"):
        ramp_start = delays[style].get(name, 0.0)
        ramp = np.clip((position - ramp_start) / (1.0 - ramp_start), 0.0, 1.0)
        in_gain = np.sin(ramp * (np.pi / 2)).astype(np.float32)
        mix += (outgoing[name] * out_level) * out_gain + (incoming[name][:, :frames] * in_level) * in_gain
    peak = float(np.max(np.abs(mix)))
    if peak > 10 ** (-1 / 20):
        mix *= 10 ** (-1 / 20) / peak
    edge = max(1, int(.01 * SR))
    ramp = np.linspace(0.0, 1.0, edge, dtype=np.float32)
    mix[:, :edge] *= ramp
    mix[:, -edge:] *= ramp[::-1]
    with Path(output).open("xb") as file:
        sf.write(file, mix.T, SR, subtype="PCM_16", format="WAV")
    return {"ok": True, "path": output, "clip_sec": frames / SR}


def _mix_beats(outgoing, incoming, timing, style, out_level, in_level):
    """The live Stem Beats envelopes, on the planned render clock."""
    if style not in ("long-blend", "short-exchange", "bass-swap", "drums-first"):
        raise ValueError("Unknown Stem Beats mix style")
    frames = timing["clipFrames"]
    entry = timing["incomingEntryFrame"]
    out_end = timing["outgoingEndFrame"]
    arrival = timing["handoverFrame"] / SR
    period = timing.get("tempoPeriodSeconds")
    if not isinstance(period, (int, float)) or not np.isfinite(period) or period <= 0:
        raise ValueError("Invalid Stem Beats beat period")
    time_sec = np.arange(frames) / SR
    cross_start = max(entry / SR, arrival - (32 if style == "drums-first" else 4) * period)
    rhythm = np.clip((time_sec - cross_start) / (arrival - cross_start), 0, 1)
    exchange_beats = 1 if style == "bass-swap" else 4
    exchange = np.clip((time_sec - arrival) / (exchange_beats * period) + .5, 0, 1)
    mix = np.zeros((2, frames), dtype=np.float32)
    for name in ("drums", "bass", "other", "vocals"):
        out_env = np.ones(out_end)
        if name in ("other", "vocals"):
            out_env *= np.clip((out_end - np.arange(out_end)) / (.03 * SR), 0, 1)
        in_env = rhythm[entry:] if name in ("drums", "bass") else np.ones(frames - entry)
        if ((style in ("short-exchange", "drums-first") and name in ("bass", "other"))
                or (style == "bass-swap" and name == "bass")):
            out_env *= 1 - exchange[:out_end]
            in_env = exchange[entry:]
        mix[:, :out_end] += (outgoing[name][:, :out_end] * out_level) * out_env
        mix[:, entry:] += (incoming[name] * in_level) * in_env
    if not np.isfinite(mix).all() or float(np.max(np.abs(mix))) < 1e-8:
        raise ValueError("Stem Beats render contains no usable audio")
    return mix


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
    if "regular_style" in req:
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
    with tempfile.TemporaryDirectory(prefix="stembeats-render-") as temp:
        scratch = Path(temp)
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
            warped = _stretch(sliced, out_end - prefix, anchors, scratch, deadline)
            seam = min(round(.05 * SR), start - prefix)
            blend = np.linspace(0, 1, seam, dtype=np.float32)
            for name in STEMS:
                warped[name][:, :seam] = sliced[name][:, :seam] * (1 - blend) + warped[name][:, :seam] * blend
            outgoing = {name: np.concatenate((data[:, :prefix], warped[name]), axis=1)
                        for name, data in outgoing.items()}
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
            warped_in = _stretch(incoming, incoming_frames, anchors, scratch, deadline)
        if any(outgoing[name].shape[1] != out_end for name in STEMS):
            raise ValueError("Outgoing Stem Beats window differs from the planned render clock")
        if req.get("brightness") is True:
            _apply_brightness(outgoing, out_end, timing.get("tempoPeriodSeconds"))
        mix = _mix_beats(outgoing, warped_in, timing, req.get("mix_style"), out_level, in_level)
        _apply_seam_guards(mix, out_spec, in_spec, timing, out_level, in_level)
        mix = _fit_beats_peak(mix, timing)
        with Path(output).open("xb") as file:
            sf.write(file, mix.T, SR, subtype="FLOAT", format="WAV")
        # Publish identical overlap samples at the metadata boundary.
        seam = round(.3 * SR)
        for name, audio in (("lead.wav", mix[:, :entry + seam]), ("entry.wav", mix[:, entry:])):
            with Path(output).with_name(name).open("xb") as file:
                sf.write(file, audio.T, SR, subtype="FLOAT", format="WAV")
    return {"ok": True, "path": output, "clip_sec": frames / SR}
