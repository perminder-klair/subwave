"""Compact optional closing evidence from the already decoded mono cue waveform.

Clock indices refer to three-second trailing windows on a half-second sample
clock. Levels and differences are integer tenths of the mono K-weighted proxy.
"""
from bisect import bisect_right
import math

SR = 22050
FIRST = 3 * SR
STEP = SR // 2
FLOOR = -1000


def level_curve(audio, sr):
    import numpy as np
    import pyloudnorm as pyln

    if sr != SR or audio.ndim != 1 or not len(audio) or not np.isfinite(audio).all():
        raise ValueError('invalid waveform')
    data = np.asarray(audio, dtype=np.float64).copy()
    for stage in pyln.Meter(sr)._filters.values():
        data = stage.apply_filter(data)
    energy = np.empty(len(data) + 1, dtype=np.float64)
    energy[0] = 0
    np.cumsum(data * data, out=energy[1:])
    if not np.isfinite(energy).all():
        raise ValueError('invalid energy')
    values = []
    for end in range(FIRST, len(data) + 1, STEP):
        mean = (energy[end] - energy[end - FIRST]) / FIRST
        values.append(max(FLOOR, round(10 * (-.691 + 10 * math.log10(mean))))
                      if mean > 0 else FLOOR)
    return values


def drawdown(values):
    peak = None
    drop = 0
    for value in values:
        peak = value if peak is None else max(peak, value)
        drop = max(drop, peak - value)
    return drop


def probe(values, seconds, samples, *, rounded_end=False):
    if seconds is None:
        return dict(reason='missing_anchor')
    if not math.isfinite(seconds) or seconds < 0 or seconds * SR > samples + (SR / 1000 if rounded_end else 0):
        return dict(reason='bounds')
    index = math.floor((seconds * SR - FIRST) / STEP)
    if index < 8:
        return dict(reason='short_history')
    if index >= len(values) or seconds * SR - (FIRST + index * STEP) >= STEP:
        return dict(reason='missing_point')
    window = values[index - 8:index + 1]
    return dict(reason='usable', index=index, level=window[-1], change=window[-1] - window[0],
                drop=drawdown(window), floor=FLOOR in window)


def reduce_levels(values, end, last, fitted, samples):
    result = dict(E=probe(values, end, samples, rounded_end=True),
                  L=probe(values, last, samples), F=probe(values, fitted, samples))
    if fitted is None:
        result['tail'] = dict(reason='missing_anchor')
    elif result['E']['reason'] != 'usable' or result['F']['reason'] != 'usable':
        result['tail'] = dict(reason='insufficient_history')
    else:
        # Only complete windows starting at or after F and ending at or before E.
        first = max(0, math.ceil(fitted * SR / STEP))
        final = min(len(values) - 1, math.floor((end * SR - FIRST) / STEP))
        if final - first < 1:
            result['tail'] = dict(reason='short_interval')
        else:
            window = values[first:final + 1]
            result['tail'] = dict(reason='usable', first=first, last=final,
                                  drop=drawdown(window), floor=FLOOR in window)
    return result


def outgoing_evidence(grid, source, audio, sr, entries):
    # One curve per decode, never retained in the response.
    beats = grid['beatsMs']
    for entry in entries:
        end = entry['timing'].get('phraseEndSeconds')
        index = bisect_right(beats, end * 1000) - 1 if end is not None else -1
        entry['L'] = beats[index] / 1000 if index >= 0 else None
    try:
        values = level_curve(audio, sr)
    except Exception:
        values = None
    for entry in entries:
        try:
            if values is None:
                raise ValueError('unavailable')
            entry['levels'] = reduce_levels(values, entry['timing'].get('phraseEndSeconds'),
                                            entry['L'], entry['F'], len(audio))
        except Exception:
            entry['levels'] = {key: dict(reason='unavailable') for key in ('E', 'L', 'F', 'tail')}
    return dict(version=1, method='mono-k-3s-v1', sampleRate=SR, firstSample=FIRST,
                stepSamples=STEP, source=dict(source), durationMs=grid['durationMs'], entries=entries)
