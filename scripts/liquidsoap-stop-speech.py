#!/usr/bin/env python3
"""Stop speech fades the DJ out, and only the DJ (#2759).

Usage: python3 scripts/liquidsoap-stop-speech.py IMAGE [--case voice ...] [--radio-liq PATH]

Runs radio.liq against disposable tones in throwaway containers, never live
state (the Station rig of scripts/liquidsoap-mic-hold.py). Songs are low tones
and speech is a 1 kHz tone. The MP3 mount is recorded and measured, so a pass is
what a listener would hear. Cases run side by side.

  voice     `speech_stop` during a say.txt clip. A second press while it fades
            answers BUSY.
  link      the same during an intro.txt link.
  mp3       the same during an MP3 clip (a voice drop's format).
  exchange  the same during the first of three lines already queued: none of the
            other two is heard.
  leadin    the same before the first word: nothing is heard.
  next      a clip handed over straight after a stop is heard whole, at full
            level.
  effect    a sound effect under the stopped clip plays to its end.
  pause     during a pause-and-talk break: the next song starts.
  bed       during a link over a bed: the next song starts.
  jingle    an over-music jingle ID answers IDLE and is heard whole.
  idle      with nothing being said: IDLE, and nothing changes.

A stopped clip must be gone within STOP_SECONDS of the press, and by a fade, not
a cut. Unless the case starts the next song, the song on air must play on, back
at the level it had before the clip. Every case also requires the dead-air guard
not to switch.

--radio-liq mounts another radio.liq over the image's own, read-only, so one
image can run a script before and after a change.

Exit 0 when every case run passes. Requires Docker and ffmpeg.
"""
import argparse
import array
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import math
from pathlib import Path
import shutil
import subprocess
import sys
import time

_spec = importlib.util.spec_from_file_location("mic_hold_rig", Path(__file__).with_name("liquidsoap-mic-hold.py"))
rig = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rig)
rig.SONG_SECONDS = 30

SPEECH_HZ = 1000
EFFECT_HZ = 1700
CLIP_SECONDS = 9
STOP_AFTER = 3
STOP_SECONDS = 1.0
SONG_CHANGE_SECONDS = 4
RATE = 8000
WINDOW = 400  # 50 ms
AUDIBLE = 300
CASES = ["voice", "link", "mp3", "exchange", "leadin", "next", "effect", "pause", "bed", "jingle", "idle"]


def amplitudes(pcm, hz):
    """The tone's amplitude in each 50 ms window."""
    k = 2 * math.cos(2 * math.pi * hz / RATE)
    out = []
    for i in range(0, len(pcm) - WINDOW, WINDOW):
        s1 = s2 = 0.0
        for x in pcm[i:i + WINDOW]:
            s1, s2 = x + k * s1 - s2, s1
        out.append(2 * math.sqrt(max(0.0, s1 * s1 + s2 * s2 - k * s1 * s2)) / WINDOW)
    return out


def runs(levels):
    """(start, length) in seconds of every audible run, gaps under 0.15 s closed."""
    found, start, quiet = [], None, 0
    for i, a in enumerate(levels + [0] * 4):
        if a > AUDIBLE:
            start = i if start is None else start
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet >= 3:
                found.append((start * WINDOW / RATE, (i - quiet + 1 - start) * WINDOW / RATE))
                start, quiet = None, 0
    return found


def recording(station):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(station.state / "rec.mp3"), "-ac", "1",
                          "-ar", str(RATE), "-f", "s16le", "-"], capture_output=True).stdout
    return array.array("h", raw[:len(raw) // 2 * 2])


def hand_over(station, name, uri):
    target = station.state / name
    deadline = time.monotonic() + 10
    while target.exists():
        assert time.monotonic() < deadline, f"the mixer never took {name}"
        time.sleep(0.02)
    tmp = target.with_suffix(".tmp")
    tmp.write_text(uri + "\n")
    tmp.replace(target)
    while target.exists():
        assert time.monotonic() < deadline, f"the mixer never took {name}"
        time.sleep(0.02)


def speech_starts(station, voice_id):
    """When the clip's first word went out, from the mixer's own marker."""
    deadline = time.monotonic() + 10
    while (station._read("voice-playing.json") or {}).get("voiceId") != voice_id:
        assert time.monotonic() < deadline, f"{voice_id} never aired"
        time.sleep(0.02)
    return time.monotonic()


def check(station, case):
    rig.tone(station.state / "clip.wav", SPEECH_HZ, CLIP_SECONDS)
    clip = "/var/sub-wave/clip.wav"
    if case == "mp3":
        subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(station.state / "clip.wav"),
                        str(station.state / "clip.mp3")], check=True)
        clip = "/var/sub-wave/clip.mp3"
    subprocess.run(["docker", "exec", "-d", station.name, "sh", "-c",
                    "until curl -sf -o /var/sub-wave/rec.mp3 localhost:7702/stream.mp3; do sleep 0.3; done"], check=True)
    rig.a_song_starts(station)
    if case in ("pause", "bed"):
        if case == "pause":
            rig.silence(station.state / "item.wav", CLIP_SECONDS + 10)
        else:
            rig.tone(station.state / "item.wav", 700, CLIP_SECONDS + 10)
        kind = 'subwave_kind="pause-talk",subwave_pause_id="p1"' if case == "pause" else 'subwave_kind="bed",subwave_bed_sec="19"'
        station.push(f'annotate:{kind},liq_cross_duration="1.50":/var/sub-wave/item.wav')
        marker = "pause-talk-playing.json" if case == "pause" else "bed-playing.json"
        station.wait(lambda _: station._read(marker), "the break to start", timeout=2 * rig.SONG_SECONDS)
        time.sleep(rig.CROSSFADE)
    else:
        station.watch(4)
    channel = "intro.txt" if case in ("link", "bed", "jingle") else "say.txt"
    mark = len(station.events)
    song = station.songs_since(0)[-1]

    if case == "idle":
        answer = station.telnet("speech_stop")
        assert answer == "IDLE", f"the mixer answered {answer!r}"
        station.watch(3)
        assert not station.songs_since(mark), "the song changed"
        return "IDLE, the song played on"

    if case == "jingle":
        stamp = station._read("now-playing.json")["timestamp"]
        hand_over(station, channel, f'annotate:subwave_voice="j1",subwave_jingle_overlay="true",'
                  f'subwave_overlay_track_at="{stamp}":{clip}')
        speech_starts(station, "j1")
        station.watch(STOP_AFTER)
        answer = station.telnet("speech_stop")
        assert answer == "IDLE", f"the mixer answered {answer!r}"
        station.watch(CLIP_SECONDS - STOP_AFTER + 2)
        heard = max((n for _, n in runs(amplitudes(recording(station), SPEECH_HZ))), default=0)
        assert heard >= CLIP_SECONDS - 0.5, f"the jingle was cut: {heard:.1f}s heard"
        return f"IDLE, {heard:.1f}s of the {CLIP_SECONDS}s ID heard"

    hand_over(station, channel, f'annotate:subwave_voice="v1":{clip}')
    if case == "exchange":
        for n in (2, 3):
            hand_over(station, channel, f'annotate:subwave_voice="v{n}",subwave_no_leadin="true":{clip}')
    spoken_for = 0.0
    if case != "leadin":
        started = speech_starts(station, "v1")
        if case == "effect":
            rig.tone(station.state / "fx.wav", EFFECT_HZ, 6)
            station.watch(STOP_AFTER - 1 - (time.monotonic() - started))
            hand_over(station, "sfx.txt", "/var/sub-wave/fx.wav")
        station.watch(max(0, STOP_AFTER - (time.monotonic() - started)))
        spoken_for = time.monotonic() - started
    pressed = time.monotonic()
    answer = station.telnet("speech_stop")
    assert answer == "OK", f"the mixer answered {answer!r}"
    if case == "voice":
        again = station.telnet("speech_stop")
        assert again == "BUSY", f"a second press while it fades was answered {again!r}"
    if case == "next":
        time.sleep(0.4)
        hand_over(station, channel, f'annotate:subwave_voice="v2":{clip}')
        station.watch(CLIP_SECONDS + 3)
    else:
        station.watch(CLIP_SECONDS - STOP_AFTER + 2)
    pcm = recording(station)
    levels = amplitudes(pcm, SPEECH_HZ)
    spoken = runs(levels)
    if case == "leadin":
        assert not spoken, f"speech was heard: {spoken}"
        result = "nothing heard"
    else:
        assert spoken, "no speech was heard at all"
        over = spoken[0][1] - spoken_for
        assert over <= STOP_SECONDS, f"speech went on {over:.1f}s after the press"
        assert over >= -0.5, f"speech ended {-over:.1f}s before the press"
        # A fade passes through the levels between; a cut does not.
        end = int((spoken[0][0] + spoken[0][1]) * RATE / WINDOW)
        full = sorted(levels[end - 40:end - 15])[12]
        between = [a for a in levels[end - 10:end + 1] if 0.1 * full < a < 0.85 * full]
        assert len(between) >= 2, f"the clip was cut, not faded: {[round(a) for a in levels[end - 10:end + 2]]}"
        result = f"speech gone {over:+.1f}s from the press"
        if case == "next":
            assert len(spoken) == 2 and spoken[1][1] >= CLIP_SECONDS - 0.5, f"the next clip was not heard whole: {spoken}"
            second = int(spoken[1][0] * RATE / WINDOW)
            level = sorted(levels[second + 20:second + 60])[20]
            assert abs(level - full) < 0.1 * full, f"the next clip aired at {level / full:.2f} of its level"
            result += f", the next clip {spoken[1][1]:.1f}s of {CLIP_SECONDS}s"
        else:
            assert len(spoken) == 1, f"speech came back: {spoken}"
    if case == "effect":
        heard = max((n for _, n in runs(amplitudes(pcm, EFFECT_HZ))), default=0)
        assert heard >= 5.5, f"the effect was cut: {heard:.1f}s"
        result += f", the effect {heard:.1f}s of 6s"
    changed = station.songs_since(mark)
    if case in ("pause", "bed"):
        assert changed, "the next song never started"
        took = changed[0][0] - pressed
        assert took < SONG_CHANGE_SECONDS, f"the next song took {took:.1f}s"
        return f"{result}, next song after {took:.1f}s"
    assert not changed, f"the song changed: {station.aired(mark)}"
    if case != "next":
        music = amplitudes(pcm, rig.SONGS[song[1]])
        first = int((spoken[0][0] if spoken else 0) * RATE / WINDOW)
        before = sorted(music[first - 60:first - 30])[15] if first > 60 else None
        after = sorted(music[-30:-10])[10]
        if before:
            assert abs(after - before) < 0.1 * before, f"the music came back at {after / before:.2f} of its level"
            result += f", music back at {after / before:.2f}"
    return result


def run(image, case, radio_liq):
    station = rig.Station(image, radio_liq)
    try:
        station.wait(lambda _: station.songs_since(0), "the first song", timeout=90)
        before = len(station.guard_switches())
        result = check(station, case)
        switches = station.guard_switches()[before:]
        return ("FAIL", f"{result}; dead-air guard switched: {switches}") if switches else ("PASS", result)
    except AssertionError as err:
        return "FAIL", str(err)
    finally:
        station.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image")
    parser.add_argument("--case", action="append", choices=CASES,
                        help="run only this case (repeatable); every case by default")
    parser.add_argument("--radio-liq", help="mount this radio.liq over the image's own")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is required to hear the mount")
    cases = args.case or CASES
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(lambda case: run(args.image, case, args.radio_liq), cases))
    for case, (verdict, detail) in zip(cases, results):
        print(f"{verdict} {case}: {detail}")
    sys.exit(any(verdict == "FAIL" for verdict, _ in results))


if __name__ == "__main__":
    main()
