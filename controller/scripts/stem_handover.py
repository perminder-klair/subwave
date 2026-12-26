"""The Stem Blend's handover (docs/internals/broadcast.md, Stem Blend handover).

A blend used to line up the last eight bars of one song with the first eight of
the next and never ask who was singing. Over 22 aired blends the incoming singer
started within a beat of the outgoing one finishing in two of them. Here the
outgoing song sings its last line, its music carries on without a voice for
sixteen beats (or eight), the incoming music comes up under that, and the
incoming singer and bass arrive together on the bar line it ends on.

`choose` picks the bars from the separated vocals; `render` mixes them. Both
raise NoHandover when the songs do not say clearly enough, and the caller then
makes the plain blend from the same audio and passes the reason on.

At half or double time both songs come counted at the faster one's beat
(`doubled`): two of these bars are one of the slower song's, so what is judged
in the slower song's bars is judged in twos.
"""
import numpy as np

import stem_beats_audition as audition

SR = audition.SR
NoHandover = audition.NoHandover
INSTRUMENTS = ("drums", "bass", "other")
LEAD_BARS = 4                 # the outgoing song alone, singing its last line
RUN_BARS = (4, 2)             # sixteen beats, or eight where sixteen has no music
DOUBLED_RUN_BARS = (4,)       # sixteen of the faster beats; eight of those is no gap
ARRIVED_BARS = 1              # the incoming song alone, so the seam is its own audio
SUNG_UNDER_LOUDEST_DB = 10    # a bar is sung this close to the singer's own level
SUNG_UNDER_MIX_DB = 13        # and no further than this under everything else
MUSIC_UNDER_USUAL_DB = 7      # outgoing music this far under its own level has stopped
DOUBLED_REPEAT_BARS = 3       # how far back past a stopped ending the repeat is looked for
STOPPED_BEAT_DB = 15          # one beat this far under its music's own level is a stop
INTRO_UNDER_USUAL_DB = 9      # an intro this quiet leaves a hole under the handover
MADE_INTRO_UNDER_USUAL_DB = 6
LATE_BEAT_UNDER_USUAL_DB = 8  # a first sung bar this bare: the beat lands a bar later
MAX_TEMPO_SHARE = .065        # the plan's own 6% (TEMPO_MATCH_MAX_SHARE), read here off four bars
MAX_LINE_GAP_SEC = .02        # bar lines this far apart are not one steady beat
KICKS_APART_MS = 30           # kicks still this far apart are heard as two
KICKS_APART_MIN_BEATS = 3     # with this many that say so
JOIN_SEC = .02
VOICE_OUT_SEC = .3
VOICE_IN_SEC = .05
OUT_HELD = .35                # how much of the run the outgoing music stays up for


def _db(x):
    return 20 * np.log10(np.sqrt(np.mean(np.square(x))) + 1e-6) if x.size else -120.0


def _lines(raw, offset):
    if not isinstance(raw, list) or len(raw) > 64:
        raise ValueError("Invalid handover bar lines")
    lines = []
    for item in raw:
        at, beat = (item.get("at"), item.get("beat")) if isinstance(item, dict) else (None, None)
        if type(at) is not int or not (beat is None or (isinstance(beat, (int, float)) and np.isfinite(beat) and beat > 0)):
            raise ValueError("Invalid handover bar line")
        lines.append((at - offset, None if beat is None else float(beat)))
    if any(a[0] >= b[0] for a, b in zip(lines, lines[1:])):
        raise ValueError("Handover bar lines are not in order")
    return lines


def _bars(stems, lines):
    """Each bar's voice, voice against everything, and music without the voice, dB."""
    out = []
    for (start, _), (end, _) in zip(lines, lines[1:]):
        voice = stems["vocals"][:, max(0, start):end]
        music = sum(stems[name][:, max(0, start):end] for name in INSTRUMENTS)
        out.append((_db(voice), _db(voice) - _db(music + voice), _db(music)))
    return out


def _sung(stems, bars):
    frames = stems["vocals"].shape[1] // 2205
    level = np.sqrt(np.mean(np.square(stems["vocals"][:, :frames * 2205].reshape(2, frames, 2205)), axis=(0, 2)))
    loudest = 20 * np.log10(np.percentile(level, 90) + 1e-6)
    return [voice >= loudest - SUNG_UNDER_LOUDEST_DB and against >= -SUNG_UNDER_MIX_DB for voice, against, _ in bars]


def _stopped(stems, lines, index, usual):
    """Whether the music gives out in the bar at `index`: all of it, or a beat."""
    start, end = max(0, lines[index][0]), lines[index + 1][0]
    music = sum(stems[name][:, start:end] for name in INSTRUMENTS)
    beats = [_db(part) for part in np.array_split(music, 4, axis=1)]
    return _db(music) <= usual - MUSIC_UNDER_USUAL_DB or min(beats) <= usual - STOPPED_BEAT_DB


def _bar_at(lines, index, before, after, doubled=False):
    """The bar line at `index` and the bar length there, off every steady line
    around it: one line's own four bars leave its tempo a few parts in a
    thousand out, which is a flam by the end of a sixteen-beat run. `doubled`:
    a line's four bars are only two of the slower song's, so one that is not
    steady by itself still counts where the steady ones around it meet it, or
    when it is the last one heard: nothing plays from after it."""
    at, beat = lines[index]
    if beat is None and not doubled:
        return None
    near = [(i - index, line[0]) for i, line in enumerate(lines) if -before <= i - index <= after and line[1] is not None]
    if len(near) >= 4:
        bars, places = np.array(near, dtype=float).T
        slope, start = np.polyfit(bars, places, 1)
        if np.max(np.abs(start + slope * bars - places)) <= MAX_LINE_GAP_SEC * SR \
                and (beat is not None or index == len(lines) - 1
                     or abs(start - at) <= MAX_LINE_GAP_SEC * SR):
            return float(start), float(slope)
    return None if beat is None else (float(at), 4 * beat)


def _runs_on(lines, start, bars, bar, at=None):
    """How many of the next `bars` bars keep the beat of the line at `start`."""
    at = lines[start][0] if at is None else at
    count = 0
    while count < bars and start + count + 1 < len(lines):
        line, beat = lines[start + count + 1]
        if beat is None or abs(line - (at + (count + 1) * bar)) > MAX_LINE_GAP_SEC * SR:
            break
        count += 1
    return count


def choose(outgoing, incoming, out_lines, in_lines, goes_on=False, doubled=False):
    """The handover as frames in the two windows, or NoHandover. `out_lines` and
    `in_lines` are (frame, frames a beat or None) from the windows' starts;
    `goes_on` says the outgoing song has more after the last of them."""
    out_bars, in_bars = _bars(outgoing, out_lines), _bars(incoming, in_lines)
    sung = [i for i, yes in enumerate(_sung(outgoing, out_bars)) if yes]
    sings = _sung(incoming, in_bars)
    enters = next((i for i in range(len(sings) - 1) if sings[i] and sings[i + 1]), None)
    if not sung:
        raise NoHandover("no clear singer near the end of the outgoing song")
    if enters is None:
        raise NoHandover("no clear singer near the start of the incoming song")
    ends = sung[-1] + 1
    if goes_on and ends == len(out_bars):
        # Still singing where the search stops: no last line.
        raise NoHandover("the outgoing song is still being sung where the search ends")
    in_usual = float(np.median([bar[2] for bar in in_bars]))
    pickup_beats, late = 1, 2 if doubled else 1
    # Some songs open on the voice alone and drop the beat a bar later. The
    # beat is what lands on the bar line; the voice leads into it.
    if in_bars[enters][2] < in_usual - LATE_BEAT_UNDER_USUAL_DB and enters + 1 < len(in_bars):
        enters, pickup_beats = min(enters + late, len(in_bars) - 1), 2 * late
    leaves, comes = _bar_at(out_lines, ends, 4, 2, doubled), _bar_at(in_lines, enters, 2, 5, doubled)
    if leaves is None:
        raise NoHandover("no steady beat where the outgoing song's last line ends")
    if comes is None:
        raise NoHandover("no steady beat where the incoming singer starts")
    (end_at, out_bar), (enter_at, in_bar) = leaves, comes
    if abs(in_bar / out_bar - 1) > MAX_TEMPO_SHARE:
        raise NoHandover("the tempos are too far apart at the handover")
    if end_at - LEAD_BARS * out_bar < 0:
        raise NoHandover("the outgoing song's last line ends too early in what was heard")
    if enter_at + ARRIVED_BARS * in_bar > incoming["vocals"].shape[1]:
        raise NoHandover("the incoming singer starts too late in what was heard")

    out_usual = float(np.median([bar[2] for bar in out_bars[max(0, ends - 8):ends]]))
    runs = DOUBLED_RUN_BARS if doubled else RUN_BARS
    steady = _runs_on(out_lines, ends, runs[0], out_bar, end_at)
    own = 0
    while own < steady and out_bars[ends + own][2] > out_usual - MUSIC_UNDER_USUAL_DB:
        own += 1
    own -= own % 2  # so that what repeats after it is always two whole bars
    # Then its last two bars repeat. At the faster count a last chord ringing
    # out, or a dead stop, is much of a bar: the two before it repeat instead,
    # from that bar on, so the last word is sung over music and nothing is empty.
    back, under = 2, 0
    if doubled and own == 0 and _stopped(outgoing, out_lines, ends - 1, out_usual):
        under = 1
        back = next((back for back in range(3, 3 + DOUBLED_REPEAT_BARS) if back <= ends and not any(
            _stopped(outgoing, out_lines, ends - back + bar, out_usual) for bar in range(2))), None)
        if back is None:
            raise NoHandover("the outgoing song has no music to carry on with after its last line")

    for run in runs:
        # Its own intro when that has music in it, else its first full bars
        # with the voice taken out, so not a word of the song is skipped.
        intro = None
        if enters >= run and _runs_on(in_lines, enters - run, run, in_bar) == run \
                and np.mean([bar[2] for bar in in_bars[enters - run:enters]]) > in_usual - INTRO_UNDER_USUAL_DB:
            intro = enter_at - run * in_bar
        else:
            for first in range(enters, len(in_bars) - run + 1):
                if in_lines[first][1] is not None and _runs_on(in_lines, first, run, in_bar) == run \
                        and min(bar[2] for bar in in_bars[first:first + run]) > in_usual - MADE_INTRO_UNDER_USUAL_DB:
                    intro = in_lines[first][0]
                    break
        if intro is None:
            continue
        keeps = min(own, run)
        out_from = [end_at + k * out_bar if 0 <= k < keeps else end_at + ((k + under) % 2 - back) * out_bar
                    for k in range(-under, run)]
        return {"run": run, "end_at": end_at, "enter_at": enter_at, "out_bar": out_bar, "in_bar": in_bar,
                "out_from": out_from, "under": under, "in_from": intro, "pickup_beats": pickup_beats}
    raise NoHandover("the incoming song has too little steady music for an intro")


def _cut(stems, start, frames, names=audition.STEMS):
    """`frames` from `start`, silent where the window has none."""
    out = {}
    for name in names:
        source = stems[name]
        part = np.zeros((2, frames), dtype=np.float32)
        a, b = max(0, start), min(source.shape[1], start + frames)
        if b > a:
            part[:, a - start:b - start] = source[:, a:b]
        out[name] = part
    return out


def _joined(pieces, total):
    """(clip frame, source frame, stems) pieces one after another. Each runs
    JOIN_SEC past its end into the next: at equal power, or evenly where the
    next piece is the same recording carrying straight on."""
    join = round(JOIN_SEC * SR)
    even = np.linspace(0, 1, join, dtype=np.float32)
    out = {name: np.zeros((2, total), dtype=np.float32) for name in audition.STEMS}

    def ramp(before, after):
        same = abs((after[1] - before[1]) - (after[0] - before[0])) <= 2
        return (even, 1 - even) if same else (np.sqrt(even), np.sqrt(1 - even))

    for index, piece in enumerate(pieces):
        at, _, stems = piece
        for name, data in stems.items():
            data = data[:, :total - at].copy()
            if index:
                data[:, :join] *= ramp(pieces[index - 1], piece)[0]
            if index + 1 < len(pieces):
                data[:, -join:] *= ramp(piece, pieces[index + 1])[1]
            out[name][:, at:at + data.shape[1]] += data
    return out


def _kicks_apart(out_drums, in_drums, bars_sec, frames):
    """Whether the kicks clearly say these two beats do not meet."""
    import clip_qa

    lags, _ = clip_qa._segment_drift(
        clip_qa._onset_envelope(audition._mono(out_drums), SR), clip_qa._onset_envelope(audition._mono(in_drums), SR),
        clip_qa._beat_windows(bars_sec, 4, frames / SR), SR)
    return len(lags) >= KICKS_APART_MIN_BEATS and abs(float(np.median(lags))) > KICKS_APART_MS


def render(req, outgoing, incoming, levels, started):
    """The handover's mix, its placed parts for the verifier and what the
    controller cues from; or NoHandover, for the plain blend."""
    wanted = req.get("handover")
    if not isinstance(wanted, dict):
        raise ValueError("Invalid handover request")
    out_start, in_start = req["outgoing"]["startSample"], req["incoming"]["startSample"]
    out_lines, in_lines = _lines(wanted.get("outgoingLines"), out_start), _lines(wanted.get("incomingLines"), in_start)
    if (len(out_lines) < 2 or len(in_lines) < 3 or out_lines[0][0] < 0 or in_lines[0][0] < 0
            or out_lines[-1][0] > outgoing["vocals"].shape[1] or in_lines[-1][0] > incoming["vocals"].shape[1]):
        raise ValueError("Handover bar lines are outside their windows")
    plan = choose(outgoing, incoming, out_lines, in_lines, wanted.get("outgoingGoesOn") is True,
                  wanted.get("doubled") is True)
    run, out_bar, in_bar, under = plan["run"], plan["out_bar"], plan["in_bar"], plan["under"]
    out_level, in_level = levels
    join = round(JOIN_SEC * SR)
    out_at = [round((LEAD_BARS + k) * out_bar) for k in range(run + 1)]
    first = round(plan["end_at"] - LEAD_BARS * out_bar)
    turns = [round((LEAD_BARS - under) * out_bar)] * under + out_at  # where each repeated bar starts
    pieces = [(0, first, _cut(outgoing, first, turns[0] + join))]
    for k, source in enumerate(map(round, plan["out_from"])):
        pieces.append((turns[k], source, _cut(outgoing, source, turns[k + 1] - turns[k] + join)))
    tail = _joined(pieces, out_at[-1])
    if under:
        tail["vocals"] = _cut(outgoing, first, out_at[-1], ("vocals",))["vocals"]

    lead, arrive = round(LEAD_BARS * in_bar), round((LEAD_BARS + run) * in_bar)
    enter = round(plan["enter_at"])
    end = enter + round(ARRIVED_BARS * in_bar)
    frames = arrive + end - enter
    natural = _cut(incoming, enter - arrive, frames)
    intro = round(plan["in_from"])
    head = _joined([(lead, intro, _cut(incoming, intro, arrive - lead + join, INSTRUMENTS)),
                    (arrive, enter, {name: natural[name][:, arrive:] for name in INSTRUMENTS})], frames)
    head["vocals"] = natural["vocals"]

    bars_sec = [k * in_bar / SR for k in range(LEAD_BARS, LEAD_BARS + run + 1)]
    native = round(.35 * SR)
    points = [[native, native], [round(out_bar), round(in_bar)], [out_at[-1], arrive]]
    if any(abs((b[0] - a[0]) / (b[1] - a[1]) - 1) > audition.MAX_TEMPO_BEND for a, b in zip(points, points[1:])):
        raise NoHandover("the tempos are too far apart at the handover")
    shift = 0
    try:
        shift = audition._kick_shift(tail["drums"], head["drums"][:, :arrive], points, arrive, bars_sec, 4)
    except Exception as e:  # noqa: BLE001 - the tempo match stands without it
        audition._log(f"New Style Stem Blend: handover kicks not aligned ({e})")
    tail = audition._tempo_matched(tail, points, arrive, req, started, shift)
    if _kicks_apart(tail["drums"], head["drums"][:, :arrive], bars_sec, arrive):
        raise NoHandover("the kicks do not meet at the handover")
    tail = {name: np.pad(data, ((0, 0), (0, frames - arrive))) for name, data in tail.items()}

    at = np.arange(frames, dtype=np.float32)
    along = np.clip((at - lead) / (arrive - lead), 0, 1)
    fades = {name: (np.cos(np.clip((along - OUT_HELD) / (1 - OUT_HELD), 0, 1) * (np.pi / 2)), np.sin(along * (np.pi / 2)))
             for name in ("drums", "other")}
    # The bass changes hands as the plain blend's swap does, just before the beat.
    turn = np.clip((at - (arrive - audition.BASS_LEAD_SEC * SR)) / (audition.BASS_FADE_SEC * SR) + 1, 0, 1) * (np.pi / 2)
    fades["bass"] = (np.cos(turn) * np.clip(1.15 - .45 * along, 0, 1), np.sin(turn))
    pickup = arrive - plan["pickup_beats"] * in_bar / 4
    fades["vocals"] = (np.clip((lead + VOICE_OUT_SEC * SR - at) / (VOICE_OUT_SEC * SR), 0, 1),
                       np.clip((at - pickup) / (VOICE_IN_SEC * SR), 0, 1))
    mix = np.zeros((2, frames), dtype=np.float32)
    placed = {"out": {}, "in": {}}
    for name in audition.STEMS:
        out_part = (tail[name] * out_level * fades[name][0]).astype(np.float32)
        in_part = (head[name] * in_level * fades[name][1]).astype(np.float32)
        mix += out_part + in_part
        placed["out"][name], placed["in"][name] = audition._mono(out_part), audition._mono(in_part)

    clip_at = [0, *(round((LEAD_BARS + k) * in_bar) for k in range(-under, run))]
    return {
        "mix": mix, "placed": placed, "tail": tail, "head": head, "entry": lead, "shift": shift, "bars_sec": bars_sec,
        "answer": {
            "outgoing_start_sample": out_start + first,
            "incoming_end_sample": in_start + end,
            "beats": run * 4,
            "line_ends_sec": lead / SR,
            "voice_in_sec": round(pickup / SR, 3),
            "arrives_sec": arrive / SR,
            "outgoing_rate": out_bar / in_bar,
            # Where each side's music is read from, (clip second, source second).
            "outgoing_from": [[c / SR, (out_start + s) / SR] for c, s in zip(clip_at, [first, *map(round, plan["out_from"])])],
            "incoming_from": [[lead / SR, (in_start + intro) / SR], [arrive / SR, (in_start + enter) / SR]],
        },
    }
