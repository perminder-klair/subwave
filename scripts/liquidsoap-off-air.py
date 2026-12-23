#!/usr/bin/env python3
"""The mixer comes back from Stop stream, refuses a skip that would do nothing,
and never loses or repeats a controller handoff.

Usage: python3 scripts/liquidsoap-off-air.py IMAGE [--case offair ...] [--radio-liq PATH]

Runs radio.liq against disposable tones in throwaway containers, never live
state (the Station rig of scripts/liquidsoap-mic-hold.py). Cases run side by
side.

  offair      stream_off then stream_on, twice: the song that was on air resumes
              where it froze, heard on the MP3 mount and announced again
              (now-playing.json with its original stamp, the ICY title), a pick
              queued while off air plays next, a skip works again, and the
              dead-air guard never switches. Off air, the mount and
              now-playing.json are gone.
  micoff      offair on a mixer built without the live mic.
  idlestop    stream_off and stream_on inside an idle pause: still silent until
              idle_off, then the same song.
  skip        skip and fade_out answer PAUSED while idle or off air and change
              nothing; a fade running when the stream stops is cancelled; live,
              both still end the track.
  pollerror   a handoff file that cannot be read stops no poll: the next
              handoff on every channel is taken.
  undeletable a handoff file that cannot be deleted (a bind mount, as root) is
              taken once, and again only when it changes.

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
import re
import shutil
import subprocess
import sys
import tempfile
import time

_spec = importlib.util.spec_from_file_location("mic_hold_rig", Path(__file__).with_name("liquidsoap-mic-hold.py"))
rig = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rig)
rig.SONG_SECONDS = 18
RESUME_TOLERANCE_HZ = 12


def listen(station, seconds=3):
    """The dominant pitch of the MP3 mount in Hz, 0 for silence, None for no
    mount. The tones are 220-370 Hz and emergency.mp3 is near 1 kHz."""
    raw = subprocess.run(["docker", "exec", station.name, "sh", "-c",
                          f"timeout {seconds} curl -sf localhost:7702/stream.mp3"], capture_output=True).stdout
    if len(raw) < 5000:
        return None
    pcm = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "mp3", "-i", "-", "-ac", "1", "-ar", "8000",
                          "-f", "s16le", "-"], input=raw, capture_output=True, check=True).stdout
    # The live end only: Icecast bursts what aired before the connection first.
    audio = array.array("h", pcm)[-8000:]
    level = math.sqrt(sum(x * x for x in audio) / max(1, len(audio)))
    if level < 30:
        return 0
    crossings = sum((a < 0) != (b < 0) for a, b in zip(audio, audio[1:]))
    return crossings / 2 / (len(audio) / 8000)


def icy_title(station):
    """The title a new listener is given."""
    raw = subprocess.run(["docker", "exec", station.name, "sh", "-c",
                          "timeout 3 curl -s -H 'Icy-MetaData: 1' localhost:7702/stream.mp3"],
                         capture_output=True).stdout
    titles = re.findall(rb"StreamTitle='([^']*)'", raw)
    return titles[0].decode() if titles else ""


def now_playing(station):
    return station._read("now-playing.json")


def on_air_at(station, elapsed):
    """The song on air once it is `elapsed` seconds in."""
    last = now_playing(station)
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        now = now_playing(station)
        if now and last and now["timestamp"] != last["timestamp"]:
            time.sleep(elapsed)
            return now
        last = now or last
        time.sleep(0.2)
    raise AssertionError("no song started")


def is_song(heard, name):
    return heard is not None and abs(heard - rig.SONGS[name]) < RESUME_TOLERANCE_HZ


def restarted_without_mic(station):
    (station.state / "liquidsoap_mic_enabled.txt").write_text("false")
    subprocess.run(["docker", "restart", "-t", "5", station.name], check=True, capture_output=True)
    out = subprocess.check_output(["docker", "port", station.name, "1234/tcp"], text=True)
    station.port = int(out.strip().splitlines()[0].rsplit(":", 1)[1])
    station.wait(lambda status: status, "mic_status after the restart", timeout=30)
    assert station.poll()["enabled"] is False, "the mic is still built"


def offair(station):
    report = []
    for pick in ("song_4", "song_5"):
        song = on_air_at(station, 4)
        assert is_song(listen(station), song["title"]), "the test song was not heard before the stop"
        assert station.telnet("stream_off") == "OK"
        time.sleep(1)
        assert listen(station, 1) is None, "the mount still serves off air"
        assert now_playing(station) is None, "now-playing.json survives off air"
        station.push(f'annotate:title="{pick}",artist="test",subsonic_id="dj-{pick}":/var/sub-wave/{pick}.wav')
        time.sleep(5)
        assert now_playing(station) is None, "a song was announced off air"
        assert station.telnet("stream_on") == "OK"
        back = now_playing(station)
        assert back == song, f"now-playing came back as {back}, not {song}"
        time.sleep(1)
        title = icy_title(station)
        assert song["title"] in title, f"the mount says {title!r} after stream_on"
        heard = listen(station)
        assert is_song(heard, song["title"]), f"resumed on {heard} Hz, not {song['title']}"
        following = on_air_at(station, 4)
        assert following["subsonic_id"] == f"dj-{pick}", f"{following['subsonic_id']} followed, not the queued pick"
        heard = listen(station)
        assert is_song(heard, pick), f"the queued pick is on air but {heard} Hz was heard"
        report.append(f"{song['title']} resumed, {pick} followed")
    assert station.telnet("skip") == "OK"
    after = on_air_at(station, 4)
    assert is_song(listen(station), after["title"]), "nothing followed a skip"
    return "; ".join(report)


def micoff(station):
    restarted_without_mic(station)
    return offair(station)


def idlestop(station):
    song = on_air_at(station, 5)
    station.telnet("idle_on")
    time.sleep(1)
    station.telnet("stream_off")
    time.sleep(3)
    station.telnet("stream_on")
    time.sleep(3)
    heard = listen(station)
    assert heard == 0, f"{heard} Hz inside the idle pause"
    station.telnet("idle_off")
    time.sleep(2)
    heard = listen(station)
    assert is_song(heard, song["title"]), f"resumed on {heard} Hz, not {song['title']}"
    assert now_playing(station) == song
    return f"silent until idle_off, then {song['title']}"


def skip(station):
    for pause, resume in (("idle_on", "idle_off"), ("stream_off", "stream_on")):
        song = on_air_at(station, 4)
        station.telnet(pause)
        time.sleep(1)
        for command in ("skip", "fade_out 3"):
            answer = station.telnet(command)
            assert answer == "PAUSED", f"{command} after {pause} answered {answer!r}"
        time.sleep(4)
        station.telnet(resume)
        time.sleep(3)
        assert now_playing(station) == song, f"the track changed across {pause}"
        assert is_song(listen(station), song["title"]), f"{song['title']} did not resume after {resume}"
    song = on_air_at(station, 4)
    assert station.telnet("fade_out 6") == "OK"
    time.sleep(2)
    station.telnet("stream_off")
    time.sleep(6)
    station.telnet("stream_on")
    time.sleep(2)
    assert is_song(listen(station), song["title"]), "a fade cut short by stream_off muted or ended the track"
    assert now_playing(station) == song, "a fade cut short by stream_off still skipped"
    for command in ("skip", "fade_out 3"):
        before = now_playing(station)
        assert station.telnet(command) == "OK"
        station.wait(lambda _: now_playing(station) != before, f"the song after {command}", timeout=8)
        time.sleep(4)
    return "PAUSED while frozen, OK live"


def pollerror(station):
    channels = {"next.txt": "Queueing: ", "jingle-now.txt": "Queueing on-demand jingle: ", "say.txt": "DJ says: ",
                "intro.txt": "DJ talk-over: ", "sfx.txt": "DJ sound effect: "}
    # A folder in the file's place is a read that raises.
    for name in channels:
        (station.state / name).mkdir()
    time.sleep(3)
    for name in channels:
        failures = station.log_lines(f"{name} poll failed")
        assert len(failures) == 1, f"{name}: {len(failures)} failures logged over 3 s"
        (station.state / name).rmdir()
    for name in channels:
        tmp = station.state / f"{name}.tmp"
        tmp.write_text("/var/sub-wave/song_3.wav\n")
        tmp.replace(station.state / name)
    time.sleep(3)
    left = [name for name in channels if (station.state / name).exists()]
    assert not left, f"never taken after a failed read: {left}"
    for name, line in channels.items():
        assert len(station.log_lines(f"{line}/var/sub-wave/song_3.wav")) == 1, f"{name} was not taken once"
    return "every channel recovered, one log line each"


def undeletable(station):
    def taken(name):
        return len(station.log_lines(f"DJ sound effect: /var/sub-wave/{name}.wav"))
    time.sleep(4)
    assert taken("song_1") == 1, f"taken {taken('song_1')} times"
    assert len(station.log_lines("could not delete /var/sub-wave/sfx.txt")) == 1
    station.stuck.write_text("/var/sub-wave/song_2.wav\n")  # in place: the mount holds the inode
    time.sleep(3)
    assert (taken("song_1"), taken("song_2")) == (1, 1), f"then {taken('song_1')} and {taken('song_2')}"
    # The same words written again are a new handoff.
    station.stuck.write_text("/var/sub-wave/song_2.wav\n")
    time.sleep(3)
    assert taken("song_2") == 2, f"a rewrite was taken {taken('song_2') - 1} times"
    return "taken once per write"


CASES = {
    "offair": ("Stop stream, then Start stream, resumes the programme", offair),
    "micoff": ("the same without the live mic", micoff),
    "idlestop": ("Stop and Start stream inside an idle pause", idlestop),
    "skip": ("skip and fade while the programme is frozen", skip),
    "pollerror": ("a failed handoff read stops no poll", pollerror),
    "undeletable": ("an undeletable handoff is not repeated", undeletable),
}


class StuckStation(rig.Station):
    """sfx.txt as a bind mount: readable, and not even root can unlink it."""
    def __init__(self, image, radio_liq):
        self.stuck = Path(tempfile.mkdtemp(prefix="subwave-off-air-")) / "sfx.txt"
        self.stuck.write_text("/var/sub-wave/song_1.wav\n")
        super().__init__(image, radio_liq, extra_mounts=["-v", f"{self.stuck}:/var/sub-wave/sfx.txt"])


def run(image, case, radio_liq):
    station = (StuckStation if case == "undeletable" else rig.Station)(image, radio_liq)
    try:
        deadline = time.monotonic() + 60
        while not now_playing(station):
            assert time.monotonic() < deadline, "the first song never aired"
            time.sleep(0.3)
        before = len(station.guard_switches())
        result = CASES[case][1](station)
        switches = station.guard_switches()[before:] if case != "micoff" else station.guard_switches()[-1:]
        if case == "micoff":  # its own restart selects the source again: only the last choice counts
            switches = [line for line in switches if "emergency" in line]
        return ("FAIL", f"{result}; dead-air guard switched: {switches}") if switches else ("PASS", result)
    except AssertionError as err:
        return "FAIL", str(err)
    finally:
        station.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image")
    parser.add_argument("--case", action="append", choices=list(CASES),
                        help="run only this case (repeatable); every case by default")
    parser.add_argument("--radio-liq", help="mount this radio.liq over the image's own")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is required to hear the mount")
    cases = args.case or list(CASES)
    with ThreadPoolExecutor(len(cases)) as pool:
        results = list(pool.map(lambda case: run(args.image, case, args.radio_liq), cases))
    for case, (verdict, detail) in zip(cases, results):
        print(f"{verdict} {case}: {CASES[case][0]} ({detail})")
    sys.exit(any(verdict == "FAIL" for verdict, _ in results))


if __name__ == "__main__":
    main()
