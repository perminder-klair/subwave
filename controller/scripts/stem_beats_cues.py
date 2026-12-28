"""Fit Stem Beats cues using measured beats and the complete source audio."""

import math

TAIL_SECONDS = 16
NATURAL_FINISH_SEARCH_SECONDS = 60
OPENING_WINDOW_BEATS = 32
OPENING_WINDOW_STEP = 4
SPAN_FIT_MAX_P95_SECONDS = .1
OPENING_MAX_START_BEATS = 16
MAX_BACKPROJECTED_ORIGIN_BARS = 16


def stable_beat_windows(beats, downbeats):
    """Locally steady Beat This! windows with a supported bar phase."""
    import numpy as np
    beats, downbeats = np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
    indices = np.searchsorted(beats, downbeats)
    valid = indices < len(beats)
    indices, matched = indices[valid], downbeats[valid]
    exact = np.abs(beats[indices] - matched) < .02
    indices = indices[exact]
    windows = []
    for start in range(0, len(beats) - OPENING_WINDOW_BEATS + 1, OPENING_WINDOW_STEP):
        times = beats[start:start + OPENING_WINDOW_BEATS]
        period, origin = np.polyfit(np.arange(OPENING_WINDOW_BEATS), times, 1)
        error = np.abs(times - (origin + period * np.arange(OPENING_WINDOW_BEATS)))
        if (not 60 <= 60 / period <= 190 or np.percentile(error, 95) > .045
                or np.mean(np.abs(np.diff(times) / period - 1) < .2) < .9):
            continue
        local = indices[(indices >= start) & (indices < start + OPENING_WINDOW_BEATS)]
        if len(local) < 5:
            continue
        phases, counts = np.unique(local % 4, return_counts=True)
        winner = int(np.argmax(counts))
        support = float(counts[winner] / len(local))
        if support >= .75:
            windows.append(dict(start_index=start, end_index=start + OPENING_WINDOW_BEATS - 1,
                start_seconds=float(times[0]), end_seconds=float(times[-1]), bpm=float(60 / period),
                p95_error_ms=float(np.percentile(error, 95) * 1000),
                downbeat_phase=int(phases[winner]), downbeat_phase_support=support))
    return windows, indices


def fitted_passages(y, sr, beats, downbeats):
    """Estimated phrase grid, full opening and natural-ending hypotheses.

    Audio origin is never a cue-in. Four-bar ending alignment is a conservative
    phrase hypothesis, not proof of structure; retain the recording's whole tail.
    """
    import numpy as np
    from scipy.signal import butter, sosfiltfilt
    beats, downbeats = np.asarray(beats), np.asarray(downbeats)
    if (beats.ndim != 1 or downbeats.ndim != 1 or not np.isfinite(beats).all()
            or not np.isfinite(downbeats).all() or np.any(np.diff(beats)<=0)
            or np.any(np.diff(downbeats)<=0) or not np.isin(downbeats,beats).all()
            or np.any(beats<0) or np.any(beats>=len(y)/sr)):
        raise ValueError('Invalid learned beat/bar grid')
    empty = dict(incoming=[],outgoing=[],grid=None,ending=None)
    if len(beats)<64 or len(downbeats)<8:
        return empty
    steps = np.diff(beats)
    median = float(np.median(steps))
    period = float(np.mean(steps[abs(steps/median-1)<.2]))
    if not 60<=60/period<=190:
        return empty
    low = sosfiltfilt(butter(3,[35,160],btype='bandpass',fs=sr,output='sos'),y)
    power = np.r_[0.,np.cumsum(low*low,dtype=np.float64)]
    first = np.rint(beats*sr).astype(int)
    stop = np.minimum(len(y),first+round(.16*sr))
    strength = np.sqrt(np.maximum(0,power[stop]-power[first])/np.maximum(1,stop-first))
    reference = float(np.percentile(strength,75))
    if reference<1e-5:
        return empty
    late_first=np.minimum(len(y),first+round(.55*period*sr))
    late_stop=np.minimum(len(y),first+round(.9*period*sr))
    late=np.sqrt(np.maximum(0,power[late_stop]-power[late_first])/np.maximum(1,late_stop-late_first))
    strong=(strength>=reference*.75)&(strength-late>=reference*.15)
    # An established entry needs sustained beat-spaced low-frequency support.
    # A single bass note or a model downbeat in a beatless intro is insufficient.
    entry = None
    for at in downbeats:
        i = int(np.searchsorted(beats,at))
        if (i+16<=len(beats) and strong[i] and np.mean(strong[i:i+16])>=.85
                and np.mean(abs(np.diff(beats[i:i+16])/period-1)<.2)>=.85):
            entry=float(at)
            break
    if entry is None:
        return empty
    # Short pickups use the earliest consistent bar phase. A long beatless
    # opening is projected back sixteen bars from its established entry instead.
    anchor = entry
    if entry<16*period:
        earlier = downbeats[(downbeats<=entry)&(abs((entry-downbeats)/(4*period)-np.rint((entry-downbeats)/(4*period)))<.08)]
        if len(earlier):
            anchor=float(earlier[0])
    fit = beats[beats>=anchor]
    for _ in range(5):
        ordinals = np.rint((fit-anchor)/period)
        good = abs(fit-(anchor+ordinals*period))<.06
        if good.sum()<64 or np.dot(ordinals[good],ordinals[good])==0:
            return empty
        period = float(np.dot(ordinals[good],fit[good]-anchor)/np.dot(ordinals[good],ordinals[good]))
    residual = abs(fit-(anchor+np.rint((fit-anchor)/period)*period))
    if not 60<=60/period<=190 or np.mean(residual<.06)<.85:
        return empty
    bars_before=max(0,round((anchor-float(downbeats[0]))/(4*period)))
    origin=anchor-bars_before*4*period
    # Long openings retain at least sixteen bars before the established entry.
    # Shift only whole four-bar groups, keeping the earlier phrase phase instead
    # of assigning every late entry a new universal bar-zero phase.
    if bars_before>16:
        origin+=((bars_before-16)//4)*16*period
    if origin<0:
        origin+=4*period
    bpm = 60/period
    grid = dict(originSeconds=origin,anchorSeconds=anchor,drivingBeatSeconds=entry,bpm=bpm,
                fitFraction=float(np.mean(residual<.06)),p95ErrorSeconds=float(np.percentile(residual[residual<.06],95)),
                phaseDisagreements=int(np.sum(abs((downbeats-origin)/(4*period)-np.rint((downbeats-origin)/(4*period)))>.15)),
                confidence='estimated')
    def point(seconds,width,role):
        return dict(sourceSeconds=float(seconds),bpm=bpm,strength=grid['fitFraction'],
                    reason='opening' if role=='incoming' else 'ending',phraseBars=width,
                    barNumber=int(round((seconds-origin)/(4*period))),timingSource='fitted-grid',
                    **({'phraseStartSeconds':origin} if role=='incoming' else {'phraseEndSeconds':endpoint}))
    duration=len(y)/sr
    incoming=[]
    for width in (16,8):
        arrival=origin+width*4*period
        if (arrival+8*period<duration and arrival<130-TAIL_SECONDS*1.08-.05
                and (arrival>=entry-.1 or entry<16*period
                     or float(np.interp(arrival,beats,strength))>=reference*.75)):
            incoming.append(point(arrival,width,'incoming'))
    if (entry-origin>=32*period and entry<130-TAIL_SECONDS*1.08-.05
            and all(abs(entry-c['sourceSeconds'])>.1 for c in incoming)):
        arrival=point(entry,16,'incoming')
        arrival.pop('phraseBars')  # An observed entry need not be 8 or 16 bars.
        incoming.insert(0,arrival)
    # Last audible body/decay evidence is separate from EOF and the last model
    # prediction. Relative threshold tolerates fades; an absolute floor avoids
    # retaining digital noise as a musical ending. The complete tail stays saved.
    hop=max(1,round(.05*sr));count=len(y)//hop
    rms=np.sqrt(np.mean(y[:count*hop].reshape(count,hop)**2,axis=1))
    audible=np.flatnonzero(rms>=max(1e-3,float(np.percentile(rms,75))*.01))
    if not len(audible):
        return {**empty,'grid':grid}
    audible_end=min(duration,(int(audible[-1])+1)*hop/sr)
    # ponytail: four-bar phrase continuation is an explicit hypothesis; section
    # recognition can replace this after a broader set of listening references.
    body=np.flatnonzero(rms>=max(1e-3,float(np.percentile(rms,75))*.4))
    body_end=min(duration,(int(body[-1])+1)*hop/sr) if len(body) else audible_end
    phrase=round((body_end-origin)/(16*period))
    endpoint=origin+phrase*16*period
    if endpoint>=duration:
        endpoint-=16*period
    outgoing=[];ending=None
    if (audible_end<duration-.15 and duration*.5<endpoint<duration and 0<duration-endpoint<=TAIL_SECONDS
            and abs(endpoint-body_end)<=8*period):
        ending=dict(phraseEndSeconds=endpoint,audibleEndSeconds=audible_end,
                    tailSeconds=duration-endpoint,bodyEndSeconds=body_end,confidence='estimated')
        for width in (16,8):
            start=endpoint-width*4*period
            if start>=duration*.5:
                outgoing.append(point(start,width,'outgoing'))
    return dict(incoming=incoming,outgoing=outgoing,grid=grid,ending=ending)


def fit_closing_span(beats, endpoint, period, width):
    """Refit expected closing beats without counting extra tracker events as beats."""
    import numpy as np
    ordinals = np.arange(-width * 4, 1)
    initial_endpoint, initial_period = endpoint, period
    for _ in range(5):
        expected = endpoint + ordinals * period
        indices = np.searchsorted(beats, expected)
        before = np.clip(indices - 1, 0, len(beats) - 1)
        after = np.clip(indices, 0, len(beats) - 1)
        nearest = np.where(abs(beats[before] - expected) <= abs(beats[after] - expected), before, after)
        errors = abs(beats[nearest] - expected)
        good = errors <= .1
        if good.sum() < len(ordinals) * .8:
            return None
        period, endpoint = np.polyfit(ordinals[good], beats[nearest][good], 1)
        if abs(period / initial_period - 1) > .02 or abs(endpoint - initial_endpoint) > initial_period * .25:
            return None
    expected = endpoint + ordinals * period
    indices = np.searchsorted(beats, expected)
    errors = np.minimum(abs(beats[np.clip(indices - 1, 0, len(beats) - 1)] - expected),
                        abs(beats[np.clip(indices, 0, len(beats) - 1)] - expected))
    support, p95 = float(np.mean(errors <= .08)), float(np.percentile(errors, 95))
    if support < .9 or p95 > SPAN_FIT_MAX_P95_SECONDS or errors[-1] > .08:
        return None
    return dict(endpoint=float(endpoint), period=float(period), support=support, p95=p95)


def natural_finish_grid_cues(y, sr, beats, downbeats, grid=None, *, evidence_sink=None):
    """Offer locally fitted closing starts when fade/phrase checks cannot decide.

    The cue remains on the learned bar grid; each candidate's handover is the
    complete source end so preview can match its natural remaining length.
    """
    import numpy as np
    beats, downbeats = np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
    duration = len(y) / sr
    if len(beats) < 64 or len(downbeats) < 8:
        return [], dict(reason='Insufficient terminal grid evidence')

    windows, _ = stable_beat_windows(beats, downbeats)
    periods = {round(60 / float(grid['bpm']), 3)} if grid else set()
    for window in windows[:8] + windows[-12:]:
        indices = np.searchsorted(beats, downbeats)
        exact = (indices < len(beats)) & (np.abs(beats[np.minimum(indices, len(beats) - 1)] - downbeats) < .02)
        matched = [float(at) for at, index in zip(downbeats[exact], indices[exact])
                   if window['start_index'] <= index <= window['end_index']
                   and index % 4 == window['downbeat_phase']]
        if matched:
            periods.add(round(60 / window['bpm'], 3))
    if not periods:
        return [], dict(reason='No stable terminal grid', rejections={'no_terminal_seeds': 1})
    # Overlapping stable windows usually repeat the same tempo; the closing
    # fit refines its seed and permits up to 2% drift, so millisecond bins
    # retain useful tempo variants without repeating nearly identical fits.
    periods = sorted(periods)

    hop = max(1, round(.05 * sr))
    count = len(y) // hop
    rms = np.sqrt(np.mean(y[:count * hop].reshape(count, hop) ** 2, axis=1))
    reference = float(np.percentile(rms, 75))
    body = np.flatnonzero(rms >= max(.001, reference * .2))
    if not len(body):
        return [], dict(reason='No audible terminal body', rejections={'no_audible_body': 1})
    body_end = (int(body[-1]) + 1) * hop / sr
    # A fade or reverb can extend beyond the rhythm ending. Search near the
    # last measured beat when the final downbeat lies beyond the normal window.
    last_beat = float(beats[-1])
    last_downbeat = float(downbeats[-1])
    search_end = last_beat if (duration - last_beat > NATURAL_FINISH_SEARCH_SECONDS
                               or duration - last_downbeat > NATURAL_FINISH_SEARCH_SECONDS) else duration
    search_start = search_end - NATURAL_FINISH_SEARCH_SECONDS
    candidates = []
    rejected = {'outside_search_window': 0, 'span_fit': 0, 'tempo': 0,
                'fitted_endpoint': 0, 'cue_before_half': 0,
                'bar_support': 0, 'source_off_beat': 0}
    for width in (16, 14, 20, 24):
        fits = []
        for trial_endpoint in downbeats[downbeats >= search_start]:
            for period in periods:
                if not 0 <= search_end - trial_endpoint <= NATURAL_FINISH_SEARCH_SECONDS:
                    rejected['outside_search_window'] += 1
                    continue
                fit = fit_closing_span(beats, float(trial_endpoint), period, width)
                if fit is None:
                    rejected['span_fit'] += 1
                    continue
                fit_endpoint, fitted_period = fit['endpoint'], fit['period']
                if not 60 <= 60 / fitted_period <= 190:
                    rejected['tempo'] += 1
                    continue
                if not search_start <= fit_endpoint < min(duration, search_end + fitted_period):
                    rejected['fitted_endpoint'] += 1
                    continue
                if fit_endpoint - width * 4 * fitted_period < duration * .5:
                    rejected['cue_before_half'] += 1
                    continue
                expected_bars = fit_endpoint + np.arange(-width, 1) * 4 * fitted_period
                indices = np.searchsorted(downbeats, expected_bars)
                before = np.clip(indices - 1, 0, len(downbeats) - 1)
                after = np.clip(indices, 0, len(downbeats) - 1)
                distance = np.minimum(abs(downbeats[before] - expected_bars),
                                      abs(downbeats[after] - expected_bars))
                bar_support = float(np.mean(distance <= .1))
                if bar_support >= .65:
                    fits.append(dict(**fit, width=width, barSupport=bar_support,
                                     distance=abs(fit_endpoint - search_end)))
                else:
                    rejected['bar_support'] += 1
        if not fits:
            continue
        fit = min(fits, key=lambda item: (item['distance'], item['p95']))
        source = fit['endpoint'] - fit['width'] * 4 * fit['period']
        nearest_beat = int(np.argmin(abs(beats - source)))
        if abs(float(beats[nearest_beat]) - source) > .1:
            rejected['source_off_beat'] += 1
            continue
        source = float(beats[nearest_beat])
        candidates.append(dict(sourceSeconds=float(source), bpm=float(60 / fit['period']),
            strength=float(fit['support']), reason='ending',
            timingSource='fitted-grid', timingValidated=True,
            phraseEndSeconds=float(duration), _width=width,
            _fit=dict(width=width, endpoint=fit['endpoint'], support=fit['support'],
                      p95=fit['p95'], barSupport=fit['barSupport'])))

    unique = []
    for cue in sorted(candidates, key=lambda item: (abs(item['_width'] - 16), item['sourceSeconds'])):
        if all(abs(cue['sourceSeconds'] - previous['sourceSeconds']) > .5 * 60 / cue['bpm']
               for previous in unique):
            unique.append(cue)
    evidence = [cue['_fit'] for cue in unique[:8]]
    if evidence_sink is not None:
        for cue in unique[:8]:
            evidence_sink(cue, cue['_fit']['endpoint'])
    for cue in unique:
        cue.pop('_width')
        cue.pop('_fit')
    return unique[:8], dict(reason='Natural finish on the supported terminal grid',
                            candidates=evidence, searchEndSeconds=search_end,
                            bodyEndSeconds=body_end, rejectionCounts=rejected)


def tempo_relation(a, b):
    import numpy as np
    error, factor = min((abs(a / (b * factor) - 1), factor) for factor in (.5, 1., 2.))
    return float(error), float(factor)


def supported_grid_matches(windows, regions, beats):
    """Require a stable Beat This! phase chain and independent Librosa tempo."""
    import numpy as np
    matches = []
    by_start = {window['start_index']: window for window in windows}
    for window in windows:
        for region in regions:
            if region['end_seconds'] < window['end_seconds']:
                continue
            relation, factor = tempo_relation(region['bpm'], window['bpm'])
            if relation > .02:
                continue
            region_end = int(np.searchsorted(beats, region['end_seconds']))
            expected = range(window['start_index'], max(window['start_index'] + 1, region_end - 31), 4)
            chain = [by_start[start] for start in expected if start in by_start
                and tempo_relation(by_start[start]['bpm'], window['bpm'])[1] == 1.
                and tempo_relation(by_start[start]['bpm'], window['bpm'])[0] <= .02
                and by_start[start]['downbeat_phase'] == window['downbeat_phase']
                and by_start[start]['downbeat_phase_support'] >= .75]
            coverage = len(chain) / max(1, len(expected))
            if coverage < .7 or not chain or any(b['start_index']-a['start_index'] > 8 for a,b in zip(chain,chain[1:])):
                continue
            prior = [candidate for candidate in windows if candidate['start_index'] < window['start_index']
                and candidate['downbeat_phase'] != window['downbeat_phase']
                and tempo_relation(candidate['bpm'], window['bpm'])[1] == 1.
                and tempo_relation(candidate['bpm'], window['bpm'])[0] <= .02]
            matches.append(dict(window=window, region=region, relative_error=relation, factor=factor,
                chain_coverage=coverage, earlier_phase_conflict=len(prior) >= 3))
    matches.sort(key=lambda item:(item['window']['start_seconds'],item['relative_error'],
        item['window']['downbeat_phase_support']*-1,item['region']['start_seconds']))
    return matches


def refit_opening_sixteen(beats, origin, initial_bpm):
    """Fit each expected beat independently so one extra detection cannot shift the phrase."""
    import numpy as np
    beats = np.asarray(beats, dtype=float)
    index = int(np.searchsorted(beats, origin))
    if index >= len(beats) or (index and abs(beats[index - 1] - origin) < abs(beats[index] - origin)):
        index -= 1
    if index < 0 or abs(beats[index] - origin) > .05 or not 60 <= initial_bpm <= 190:
        return None

    period = 60 / initial_bpm
    ordinals = np.arange(65)
    fits = []
    for candidate_period in np.linspace(period * .98, period * 1.02, 161):
        expected = origin + ordinals * candidate_period
        nearby = np.searchsorted(beats, expected)
        before = np.clip(nearby - 1, 0, len(beats) - 1)
        after = np.clip(nearby, 0, len(beats) - 1)
        chosen = np.where(abs(beats[before] - expected) <= abs(beats[after] - expected), before, after)
        errors = abs(beats[chosen] - expected)
        support = float(np.mean(errors <= .08))
        if support >= .9 and errors[-1] <= .08:
            fits.append((support, float(np.percentile(errors, 95)),
                         abs(float(candidate_period) - period), float(beats[chosen[-1]])))
    if not fits:
        return None
    _, _, _, endpoint = min(fits, key=lambda fit: (-fit[0], fit[1], fit[2]))
    fitted_period = (endpoint - origin) / 64
    bpm = 60 / fitted_period
    expected = origin + ordinals * fitted_period
    nearby = np.searchsorted(beats, expected)
    before = np.clip(nearby - 1, 0, len(beats) - 1)
    after = np.clip(nearby, 0, len(beats) - 1)
    errors = np.minimum(abs(beats[before] - expected), abs(beats[after] - expected))
    support = float(np.mean(errors <= .08))
    p95 = float(np.percentile(errors, 95))
    if (not 60 <= bpm <= 190 or abs(bpm / initial_bpm - 1) > .02
            or support < .9 or errors[-1] > .08 or p95 > SPAN_FIT_MAX_P95_SECONDS):
        return None
    return dict(sourceSeconds=endpoint, bpm=float(bpm))


def independent_phase_fit(match, beats, independent_beats):
    """Check actual beat positions on the supported passage, including tempo aliases."""
    import numpy as np
    region, window = match['region'], match['window']
    start, end = max(region['start_seconds'], window['start_seconds']), region['end_seconds']
    grid, other = np.asarray(beats), np.asarray(independent_beats)
    grid, other = grid[(grid >= start) & (grid <= end)], other[(other >= start) & (other <= end)]
    slow, fast = (other, grid) if region['bpm'] < window['bpm'] else (grid, other)
    if len(slow) < 16 or not len(fast):
        return dict(validated=False, reason='Insufficient independent beat-phase coverage')
    indices = np.searchsorted(fast, slow)
    errors = np.minimum(abs(slow-fast[np.clip(indices, 0, len(fast)-1)]),
                        abs(slow-fast[np.clip(indices-1, 0, len(fast)-1)]))
    tolerance = min(.08, .2 * 60 / max(region['bpm'], window['bpm']))
    support, p95 = float(np.mean(errors <= tolerance)), float(np.percentile(errors, 95))
    return dict(validated=support >= .8 and p95 <= tolerance,
                supportFraction=support, p95ErrorSeconds=p95, toleranceSeconds=tolerance)


def opening_grid_incoming(beats, downbeats, supported_regions, duration):
    """Propose early 8/16-bar arrivals; correct only a verified 16-bar span."""
    import numpy as np
    windows, downbeat_indices = stable_beat_windows(beats, downbeats)
    matches = supported_grid_matches(windows, supported_regions, beats)
    if not matches:
        return None
    match = matches[0]
    window = match['window']
    if (match['earlier_phase_conflict'] or window['start_index'] > OPENING_MAX_START_BEATS):
        return None
    phase_downbeats = [(float(at), int(index)) for at,index in zip(downbeats,
        np.searchsorted(beats, downbeats)) if index < len(beats)
        and abs(beats[index]-at) < .02 and window['start_index'] <= index <= window['end_index']
        and index % 4 == window['downbeat_phase']]
    if not phase_downbeats:
        return None
    origin = phase_downbeats[0][0]
    period = 60 / window['bpm']
    incoming = []
    for bars in (8, 16):
        seconds = origin + bars * 4 * period
        bpm = window['bpm']
        fitted = None
        if bars == 16:
            fitted = refit_opening_sixteen(beats, origin, bpm)
            if fitted:
                seconds, bpm = fitted['sourceSeconds'], fitted['bpm']
        if seconds + 8 * period < duration and seconds < 130 - 16 * 1.08 - .05:
            point = dict(sourceSeconds=float(seconds), bpm=float(bpm),
                strength=float(match['chain_coverage']), reason='opening', phraseBars=bars,
                barNumber=bars, timingSource='opening-grid', phraseStartSeconds=origin)
            if bars == 16 and fitted is None:
                point.pop('phraseBars')
                point['timingValidated'] = False
            incoming.append(point)
    return incoming or None


def backprojected_natural_start_incoming(beats, downbeats, supported_regions, duration):
    """Use a later stable beat as an anchor without skipping the track opening.

    A later supported downbeat can supply a reviewable arrival cue even when
    the opening is too sparse to identify its own grid. Only attach 8/16-bar
    labels when the back-projected grid also fits observed opening beats.
    Preview playback still begins at source zero.
    """
    import numpy as np
    beats, downbeats = np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
    windows, _ = stable_beat_windows(beats, downbeats)
    matches = supported_grid_matches(windows, supported_regions, beats)
    for match in matches:
        window = match['window']
        period = 60 / window['bpm']
        bar_seconds = 4 * period
        downbeat_indices = np.searchsorted(beats, downbeats)
        exact = ((downbeat_indices < len(beats))
                 & (np.abs(beats[np.minimum(downbeat_indices, len(beats) - 1)] - downbeats) < .02))
        in_window = exact & (downbeat_indices >= window['start_index']) & (downbeat_indices <= window['end_index'])
        anchor_candidates = downbeats[in_window]
        if not len(anchor_candidates):
            continue
        arrival = float(anchor_candidates[0])
        anchor = float(anchor_candidates[-1])  # Fit on later evidence without moving the arrival.
        if arrival < 4 * period or anchor >= min(130 - TAIL_SECONDS * 1.08 - .05, duration - 8 * period):
            continue

        origin = None
        if len(downbeats) and downbeats[0] < anchor:
            first_downbeat = float(downbeats[0])
            bars_back = round((anchor - first_downbeat) / bar_seconds)
            projected = anchor - bars_back * bar_seconds
            tolerance = max(.08, .12 * period)
            if (bars_back > 0 and projected <= MAX_BACKPROJECTED_ORIGIN_BARS * bar_seconds
                    and abs(projected - first_downbeat) <= tolerance):
                # Long-grid drift can put a phrase that starts on the first
                # measured beat just before t=0. Keep the measured opening
                # downbeat as its origin instead of emitting a negative time.
                if projected >= 0:
                    origin = projected
                elif first_downbeat <= tolerance and abs(projected) <= tolerance:
                    origin = first_downbeat
        if origin is not None and len(beats) and abs(float(beats[0]) - origin) > max(.2, .5 * period):
            origin = None
        if origin is None:
            bars_back = round(anchor / bar_seconds)
            projected = anchor - bars_back * bar_seconds
            if bars_back > 0 and 0 <= projected <= max(.08, .12 * period):
                origin = projected
        if origin is not None and len(beats) and abs(float(beats[0]) - origin) > max(.2, .5 * period):
            origin = None

        incoming = []
        opening_fit = False
        if origin is not None:
            for bars in (8, 16):
                seconds = origin + bars * bar_seconds
                if (seconds > anchor + .06 or seconds + 8 * period >= duration
                        or seconds >= 130 - TAIL_SECONDS * 1.08 - .05):
                    continue
                observed = beats[(beats >= origin - .08) & (beats <= seconds + .06)]
                # Sparse early beats cannot establish arrivals inside an unmeasured gap.
                if (len(observed) < bars * 4 * .9
                        or float(np.min(abs(beats-seconds))) > .08):
                    continue
                ordinals = np.rint((observed - origin) / period)
                errors = np.abs(observed - (origin + ordinals * period))
                support = float(np.mean(errors < .06))
                if support < .8 or (bars != 16 and float(np.percentile(errors, 95)) > .08):
                    continue
                bpm = float(window['bpm'])
                validated = True
                if bars == 16:
                    fitted = refit_opening_sixteen(beats, origin, bpm)
                    if fitted is None:
                        validated = False
                    else:
                        seconds, bpm = fitted['sourceSeconds'], fitted['bpm']
                opening_fit = opening_fit or validated
                point = dict(sourceSeconds=float(seconds), bpm=bpm,
                    strength=float(min(match['chain_coverage'], support)), reason='opening',
                    phraseBars=bars, barNumber=bars, timingSource='opening-grid',
                    phraseStartSeconds=float(origin))
                if not validated:
                    point.pop('phraseBars')
                    point['timingValidated'] = False
                incoming.append(point)

        if all(abs(arrival - cue['sourceSeconds']) > .1 for cue in incoming):
            anchor_cue = dict(sourceSeconds=arrival, bpm=float(window['bpm']),
                strength=float(match['chain_coverage'] * (1. if opening_fit else .75)),
                reason='opening', timingSource='opening-grid')
            if opening_fit and origin is not None:
                anchor_cue.update(barNumber=int(round((arrival - origin) / bar_seconds)),
                                  phraseStartSeconds=float(origin))
            incoming.append(anchor_cue)
        if incoming:
            return sorted(incoming, key=lambda cue: cue['sourceSeconds'])
    return None


def timing_regions(librosa, beats, envelope, sr, hop):
    import numpy as np
    regions = []
    for start in range(0, len(beats) - 63, 16):
        frames = beats[start:start + 64]
        times = librosa.frames_to_time(frames, sr=sr, hop_length=hop)
        period, origin = np.polyfit(np.arange(64), times, 1)
        error = float(np.sqrt(np.mean((times - (origin + period * np.arange(64)))**2)))
        regions.append({'start_seconds': float(times[0]), 'end_seconds': float(times[-1]),
                        'bpm': float(60 / period), 'timing_error_ms': error * 1000,
                        'onset_support': float(np.mean(envelope[frames]))})
    if not regions:
        return regions, []
    floor = np.percentile([r['onset_support'] for r in regions], 40)
    supported = [r for r in regions if r['onset_support'] >= floor and r['onset_support'] > 0
                 and r['timing_error_ms'] < 35]
    return regions, supported


def _opening_percussive_audio(y, hop, librosa):
    """Apply the percussive half of Librosa HPSS with 1-D median filters."""
    import numpy as np
    from scipy.ndimage import median_filter

    magnitude, phase = librosa.magphase(librosa.stft(y, hop_length=hop))
    harmonic = np.empty_like(magnitude, order="C")
    percussive = np.empty_like(magnitude, order="F")
    # Each HPSS filter covers one axis. Passing contiguous vectors allows
    # SciPy to use its rolling rank filter instead of the general 2-D filter.
    for row, filtered in zip(magnitude, harmonic):
        median_filter(np.ascontiguousarray(row), size=31, mode="reflect", output=filtered)
    for column, filtered in zip(magnitude.T, percussive.T):
        median_filter(np.ascontiguousarray(column), size=31, mode="reflect", output=filtered)
    mask = librosa.util.softmask(percussive, harmonic * 3.0, power=2.0)
    spectrum = (magnitude * mask) * phase
    return librosa.istft(spectrum, hop_length=hop, dtype=y.dtype, length=len(y))


def _independent_rhythm(y, sr, preferred_bpm, librosa):
    hop = 256
    import numpy as np
    from scipy import ndimage
    percussive = _opening_percussive_audio(y, hop, librosa)
    env = librosa.onset.onset_strength(y=percussive, sr=sr, hop_length=hop)
    if preferred_bpm is not None and math.isfinite(float(preferred_bpm)) and 60 <= float(preferred_bpm) <= 190:
        preferred_bpm = float(preferred_bpm)
        hypotheses = [(bpm, True) for bpm in (preferred_bpm, preferred_bpm / 2, preferred_bpm * 2)
                      if 60 <= bpm <= 190]
    else:
        preferred_bpm = None
        hypotheses = []

    def global_hypotheses():
        seed = float(librosa.feature.tempo(onset_envelope=env, sr=sr, hop_length=hop)[0])
        ac = librosa.autocorrelate(env, max_size=int(sr / hop) + 1)
        peaks = np.flatnonzero(ac == ndimage.maximum_filter1d(ac, 3))
        peaks = [i for i in peaks if i > 0 and 60 <= 60 * sr / hop / i <= 190]
        return [seed, seed * 2, seed / 2] + [
            60 * sr / hop / i for i in sorted(peaks, key=lambda i: ac[i], reverse=True)[:5]]

    if preferred_bpm is None:
        hypotheses = [(bpm, False) for bpm in global_hypotheses()]
    regions, supported, beats = [], [], np.array([], dtype=int)
    for index, (bpm, grid_guided) in enumerate(hypotheses):
        if not 60 <= bpm <= 190:
            continue
        _, beats = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=hop, bpm=bpm, trim=True)
        regions, supported = timing_regions(librosa, beats, env, sr, hop)
        if grid_guided:
            supported = [r for r in supported if min(
                abs(r['bpm'] / (preferred_bpm * factor) - 1) for factor in (.5, 1., 2.)) <= .02]
        if supported:
            refined = float(np.median([r['bpm'] for r in supported]))
            _, beats = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=hop, bpm=refined, trim=True)
            regions, supported = timing_regions(librosa, beats, env, sr, hop)
            if grid_guided:
                supported = [r for r in supported if min(
                    abs(r['bpm'] / (preferred_bpm * factor) - 1) for factor in (.5, 1., 2.)) <= .02]
            if supported:
                break
        if grid_guided and index == len(hypotheses) - 1:
            hypotheses.extend((candidate, False) for candidate in global_hypotheses())
    times = librosa.frames_to_time(beats, sr=sr, hop_length=hop)
    return supported, times


def independent_rhythm_incoming(y, sr, beats, downbeats, duration):
    """Use the previous cue policy with the supplied whole-track Beat This grid."""
    import librosa
    import numpy as np

    windows, _ = stable_beat_windows(beats, downbeats)
    if not windows:
        return []
    preferred_bpm = float(np.median([window['bpm'] for window in windows[:8]]))
    supported, independent_beats = _independent_rhythm(y, sr, preferred_bpm, librosa)
    matches = supported_grid_matches(windows, supported, beats)
    if not matches:
        return []
    phase = independent_phase_fit(matches[0], beats, independent_beats)
    candidates = opening_grid_incoming(beats, downbeats, supported, duration)
    if candidates is None:
        candidates = backprojected_natural_start_incoming(beats, downbeats, supported, duration)
    for candidate in candidates or []:
        candidate['timingValidated'] = phase['validated'] and candidate.get('timingValidated', True)
    return candidates or []


def cues_from_whole_grid(grid, source, audio, sr, *, with_evidence=False, outgoing_only=False):
    """Use the library grid as evidence for this exact recording."""
    from beat_this_grid import grid_model_readable, preprocessing_readable, validate_grid
    import numpy as np

    duration = len(audio) / sr
    # The model and preprocessing go by the register's read rule, the one the
    # controller reads stored grids by (beat_this_grid.MODEL_REGISTER): any
    # registered file that is not revoked, so a model upgrade never strands
    # Stem Beats at a restart.
    if (grid.get("version") != 1 or grid.get("source") != source
            or grid.get("backend") != "beat-this-onnx"
            or not grid_model_readable(grid.get("model"), grid.get("modelSha256"))
            or not preprocessing_readable(grid.get("preprocessingVersion"))
            or grid.get("durationMs") != round(duration * 1000)):
        raise ValueError("Stem Beats requires a current whole-track grid for this recording")
    markers = [grid.get("beatsMs"), grid.get("downbeatsMs")]
    if any(not isinstance(values, list)
           or any(type(at) is not int or not 0 <= at <= grid["durationMs"] for at in values)
           for values in markers):
        raise ValueError("Stem Beats grid markers must be measured milliseconds")
    beats, bars = (np.asarray(values, dtype=float) / 1000 for values in markers)
    validate_grid(beats, bars, duration)
    # Beat This can report the final frame at the decoded end. A cue needs audio after it.
    beats, bars = beats[beats < duration], bars[bars < duration]
    if len(beats) < 64 or len(bars) < 8:
        return {"incoming": [], "outgoing": []}
    natural_endings = {}
    fitted = fitted_passages(audio, sr, beats, bars)
    incoming = fitted['incoming'][:8]
    if not incoming and not outgoing_only:
        incoming = independent_rhythm_incoming(audio, sr, beats, bars, duration)
    outgoing = [cue for cue in fitted["outgoing"]
                if duration * .5 <= cue["sourceSeconds"] < duration
                and cue.get("phraseEndSeconds") is not None
                and cue["sourceSeconds"] < cue["phraseEndSeconds"] <= duration
                and duration - cue["phraseEndSeconds"] <= 16.1]
    # Keep supported closing phrases ahead of recovery candidates. A stable
    # grid at EOF does not prove it is the intended musical handover.
    used_natural = not outgoing
    if not outgoing:
        fitted_candidates = len(fitted['outgoing'])
        if with_evidence:
            terminal, ending_diagnostics = natural_finish_grid_cues(
                audio, sr, beats, bars, fitted["grid"],
                evidence_sink=lambda cue, endpoint: natural_endings.__setitem__(id(cue), endpoint))
        else:
            terminal, ending_diagnostics = natural_finish_grid_cues(audio, sr, beats, bars, fitted["grid"])
        outgoing.extend(cue for cue in terminal
                        if duration * .5 <= cue["sourceSeconds"] < duration
                        and cue["phraseEndSeconds"] == duration
                        and all(abs(cue["sourceSeconds"] - other["sourceSeconds"]) > 1
                                for other in outgoing))
    else:
        fitted_candidates, ending_diagnostics = 0, None
    result = {"incoming": incoming[:8], "outgoing": outgoing[:8]}
    if with_evidence and result['outgoing']:
        # Evidence is optional. A measurement failure must never discard timing.
        try:
            from stem_beats_evidence import outgoing_evidence
            entries = [
                dict(index=i, timing=dict(cue), origin='natural' if id(cue) in natural_endings else 'ordinary',
                     F=natural_endings.get(id(cue)))
                for i, cue in enumerate(result['outgoing'])
            ]
            # A natural candidate without its original fit cannot be labelled ordinary.
            if used_natural and any(e['origin'] != 'natural' for e in entries):
                raise ValueError('unbound natural candidate')
            result['outgoingEvidence'] = outgoing_evidence(
                grid, source, audio, sr, entries)
        except Exception:
            # Never log source details or make successful cue timing unavailable.
            pass
    if not outgoing:
        result['endingDiagnostics'] = {
            'fittedEnding': fitted['ending'], 'fittedCandidates': fitted_candidates,
            'fallback': ending_diagnostics,
        }
    return result


def outgoing_cue_enrichment(grid, source, audio, sr):
    """Replay only outgoing selection on the verified decode. Never replace timing."""
    result = cues_from_whole_grid(grid, source, audio, sr, with_evidence=True, outgoing_only=True)
    return {"operation": "stem-beats-outgoing-v1", "outgoing": result["outgoing"],
            "outgoingEvidence": result.get("outgoingEvidence")}
