#!/usr/bin/env python3
"""A skip ends the song and leaves the speech over it on air (#2750).

Usage: python3 scripts/liquidsoap-skip-speech.py IMAGE [--case voice ...] [--radio-liq PATH]

Runs radio.liq against disposable tones in throwaway containers, never live
state (the Station rig of scripts/liquidsoap-mic-hold.py). Songs are low tones
and the clip is a 1 kHz tone CLIP_SECONDS long. The MP3 mount is recorded and
the 1 kHz run measured, so a pass is what a listener would hear. Cases run side
by side.

  voice   `skip` while a say.txt clip is on air (news, weather, idents).
  link    `skip` while an intro.txt link is on air.
  effect  `skip` while a sfx.txt effect is on air.
  fade    `fade_out` while a say.txt clip is on air: the skip at the end of the
          ramp.
  pause   `skip` during a pause-and-talk break: the silence ends, the voice does
          not.

Every case requires the song to change within SONG_CHANGE_SECONDS of the skip,
the whole clip to be heard, and the dead-air guard not to switch.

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
rig.SONG_SECONDS = 25

CLIP_SECONDS = 12
CLIP_HZ = 1000
SKIP_AFTER = 4
FADE_SECONDS = 3
SONG_CHANGE_SECONDS = 4
WINDOW = 800  # 100 ms at 8 kHz
CHANNEL = {"voice": "say", "link": "intro", "effect": "sfx", "fade": "say", "pause": "say"}


def clip_seconds_heard(station):
    """The longest run of the clip's pitch in the recording, in seconds."""
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(station.state / "rec.mp3"), "-ac", "1",
                          "-ar", "8000", "-f", "s16le", "-"], capture_output=True).stdout
    pcm = array.array("h", raw[:len(raw) // 2 * 2])
    k = 2 * math.cos(2 * math.pi * CLIP_HZ / 8000)
    longest = run = 0
    for i in range(0, len(pcm) - WINDOW, WINDOW):
        s1 = s2 = 0.0
        for x in pcm[i:i + WINDOW]:
            s1, s2 = x + k * s1 - s2, s1
        amplitude = 2 * math.sqrt(max(0.0, s1 * s1 + s2 * s2 - k * s1 * s2)) / WINDOW
        run = run + 1 if amplitude > 300 else 0
        longest = max(longest, run)
    return longest * WINDOW / 8000


def check(station, case):
    subprocess.run(["docker", "exec", "-d", station.name, "sh", "-c",
                    "until curl -sf -o /var/sub-wave/rec.mp3 localhost:7702/stream.mp3; do sleep 0.3; done"], check=True)
    rig.a_song_starts(station)
    if case == "pause":
        rig.silence(station.state / "pause.wav", CLIP_SECONDS + 10)
        station.push('annotate:subwave_kind="pause-talk",subwave_pause_id="p2750",liq_cross_duration="1.50":'
                     '/var/sub-wave/pause.wav')
        station.wait(lambda _: station._read("pause-talk-playing.json"), "the pause to start",
                     timeout=2 * rig.SONG_SECONDS)
        time.sleep(rig.CROSSFADE)
    target = station.state / f"{CHANNEL[case]}.txt"
    tmp = target.with_suffix(".tmp")
    tmp.write_text('annotate:subwave_voice="v2750":/var/sub-wave/clip.wav\n')
    tmp.replace(target)
    deadline = time.monotonic() + 10
    while target.exists():
        assert time.monotonic() < deadline, "the mixer never took the clip"
        time.sleep(0.05)
    time.sleep(SKIP_AFTER)
    mark = len(station.events)
    answer = station.telnet(f"fade_out {FADE_SECONDS}" if case == "fade" else "skip")
    assert answer == "OK", f"the mixer answered {answer!r}"
    due = time.monotonic() + (FADE_SECONDS if case == "fade" else 0)
    station.wait(lambda _: station.songs_since(mark), "the next song", timeout=10)
    took = station.songs_since(mark)[0][0] - due
    assert took < SONG_CHANGE_SECONDS, f"the next song took {took:.1f}s"
    station.watch(CLIP_SECONDS - SKIP_AFTER + 4)
    heard = clip_seconds_heard(station)
    result = f"{heard:.1f}s of the {CLIP_SECONDS}s clip heard, next song after {took:.1f}s"
    assert heard >= CLIP_SECONDS - 0.5, f"the clip was cut: {result}"
    return result


def run(image, case, radio_liq):
    station = rig.Station(image, radio_liq)
    try:
        rig.tone(station.state / "clip.wav", CLIP_HZ, CLIP_SECONDS)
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
    parser.add_argument("--case", action="append", choices=list(CHANNEL),
                        help="run only this case (repeatable); every case by default")
    parser.add_argument("--radio-liq", help="mount this radio.liq over the image's own")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is required to hear the mount")
    cases = args.case or list(CHANNEL)
    with ThreadPoolExecutor(len(cases)) as pool:
        results = list(pool.map(lambda case: run(args.image, case, args.radio_liq), cases))
    for case, (verdict, detail) in zip(cases, results):
        print(f"{verdict} {case}: {detail}")
    sys.exit(any(verdict == "FAIL" for verdict, _ in results))


if __name__ == "__main__":
    main()
