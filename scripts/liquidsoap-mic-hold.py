#!/usr/bin/env python3
"""A live mic's hold (S20) is undone however far the mixer has taken it.

Usage: python3 scripts/liquidsoap-mic-hold.py IMAGE [--case inflight ...] [--radio-liq PATH]

Runs radio.liq with the live mic built, against disposable tones in a
throwaway container, never live state. Telnet is published on 127.0.0.1 for
that container only. Holds are pushed through next.txt as queue.ts pushes
them (`subwave_kind="mic-hold"`, a silent WAV HOLD_SECONDS long).

  queued      a hold queued behind a song is still in dj_queue's visible list:
              `mic_hold_cancel` answers OK and the hold never airs.
  inflight    a cancel that lands before the mixer has polled the hold's
              next.txt write (queue.ts returns before it does) finds nothing to
              take out. It answers DEFERRED, the hold is skipped as it airs (a
              short gap, never the whole hold), it never reads as on air to
              `mic_status`, and the song after it plays in full. A hold the
              mixer has already taken as its next source takes the same path,
              though on 2.4.6 a local WAV leaves the visible list as it airs.
  onair       a hold on air: `mic_hold_end` of another id answers NOT_ON_AIR
              and leaves it, the cancel answers ON_AIR, and `mic_hold_end` of
              its own id answers OK and the next song starts at once.
  stray       a cancel for a hold that never arrives answers DEFERRED and
              changes nothing: the next hold pushed still airs as a break.

Every case also requires the dead-air guard (music_safety) not to switch.

--radio-liq mounts another radio.liq over the image's own, read-only, so one
image can run a script before and after a change.

Exit 0 when every case run passes. Requires Docker. No controller, ffmpeg or
external services.
"""
import argparse
import array
import json
import math
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import uuid
import wave

CROSSFADE = 2
SONG_SECONDS = 10
HOLD_SECONDS = 30
SONGS = {f"song_{i}": 220 + 30 * i for i in range(6)}


def tone(path, frequency, seconds, rate=44100):
    samples = array.array("h", (
        int(5000 * math.sin(2 * math.pi * frequency * i / rate))
        for i in range(rate * seconds)
    ))
    if sys.byteorder != "little":
        samples.byteswap()
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        audio.writeframes(samples.tobytes())


def silence(path, seconds, rate=8000):
    # queue.ts writeSilentWav's shape: 8 kHz mono, the mixer resamples.
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        audio.writeframes(b"\0\0" * rate * seconds)


class Station:
    def __init__(self, image, radio_liq=None, extra_mounts=()):
        base = Path(tempfile.mkdtemp(prefix="subwave-mic-hold-"))
        self.base, self.image = base, image
        self.state = base / "state"
        for d in (self.state, self.state / "mic-hold"):
            d.mkdir(mode=0o777)
            d.chmod(0o777)
        for name, freq in SONGS.items():
            tone(self.state / f"{name}.wav", freq, SONG_SECONDS)
        (self.state / "auto.m3u").write_text("".join(
            f'annotate:title="{n}",artist="test",subsonic_id="{n}":/var/sub-wave/{n}.wav\n' for n in SONGS))
        for key, value in {"crossfade": str(CROSSFADE), "jingle_ratio": "0", "archive_enabled": "false",
                           "opus_enabled": "false", "aac_enabled": "false", "flac_enabled": "false",
                           "mic_enabled": "true", "mic_password": secrets.token_hex(24)}.items():
            (self.state / f"liquidsoap_{key}.txt").write_text(value)
        self.name = f"subwave-mic-hold-test-{uuid.uuid4().hex[:10]}"
        mounts = ["-v", f"{self.state}:/var/sub-wave", *extra_mounts]
        if radio_liq:
            mounts += ["-v", f"{Path(radio_liq).resolve()}:/etc/liquidsoap/radio.liq:ro"]
        subprocess.run(["docker", "run", "-d", "--name", self.name, "--memory", "512m",
                        "-p", "127.0.0.1::1234", *mounts, "-e", "TZ=UTC", image],
                       check=True, capture_output=True, timeout=60)
        out = subprocess.check_output(["docker", "port", self.name, "1234/tcp"], text=True)
        self.port = int(out.strip().splitlines()[0].rsplit(":", 1)[1])
        self.events = []  # (monotonic time, "song"|"hold", name), in air order
        self._last_song = None
        self._last_hold = None
        self.on_air_seen = set()  # hold ids mic_status ever reported on air

    def telnet(self, command):
        deadline = time.monotonic() + 30
        while True:
            try:
                with socket.create_connection(("127.0.0.1", self.port), 2) as conn:
                    conn.sendall(f"{command}\nquit\n".encode())
                    data = b""
                    while chunk := conn.recv(4096):
                        data += chunk
                return data.decode().split("\nEND")[0].strip()
            except OSError:
                if time.monotonic() > deadline:
                    raise
                time.sleep(0.5)

    def push(self, uri, wait=True):
        """One URI into next.txt, once the mixer has taken the one before (and,
        with `wait`, this one too)."""
        target = self.state / "next.txt"
        deadline = time.monotonic() + 10
        while target.exists():
            if time.monotonic() > deadline:
                raise AssertionError("the mixer never took next.txt")
            time.sleep(0.1)
        tmp = self.state / "next.txt.tmp"
        tmp.write_text(uri + "\n")
        tmp.replace(target)
        while wait and target.exists():
            if time.monotonic() > deadline:
                raise AssertionError("the mixer never took next.txt")
            time.sleep(0.1)

    def push_hold(self, wait=True):
        hold = secrets.token_hex(8)
        silence(self.state / "mic-hold" / f"{hold}.wav", HOLD_SECONDS + CROSSFADE + 3)
        self.push(wait=wait, uri=f'annotate:subwave_kind="mic-hold",subwave_mic_id="{hold}",liq_cross_duration="1.50":'
                  f'/var/sub-wave/mic-hold/{hold}.wav')
        return hold

    def push_song(self, name):
        self.push(f'annotate:title="{name}",artist="test",subsonic_id="dj-{name}":/var/sub-wave/{name}.wav')

    def _read(self, name):
        try:
            return json.loads((self.state / name).read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            return None

    def poll(self):
        now = time.monotonic()
        song = self._read("now-playing.json")
        key = song and (song.get("subsonic_id"), song.get("timestamp"))
        if key and key != self._last_song:
            self._last_song = key
            self.events.append((now, "song", key[0]))
        hold = self._read("mic-hold-playing.json")
        key = hold and (hold.get("holdId"), hold.get("startedAt"))
        if key and key != self._last_hold:
            self._last_hold = key
            self.events.append((now, "hold", key[0]))
        try:
            status = json.loads(self.telnet("mic_status"))
        except json.JSONDecodeError:  # a booting mixer can close telnet unanswered
            status = {}
        if status.get("holdOnAir"):
            self.on_air_seen.add(status.get("holdId"))
        return status

    def watch(self, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            self.poll()
            time.sleep(0.1)

    def wait(self, pred, what, timeout=60):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status = self.poll()
            if pred(status):
                return
            time.sleep(0.1)
        raise AssertionError(f"timed out waiting for {what}; aired: {self.aired()}")

    def songs_since(self, mark):
        return [(t, name) for t, kind, name in self.events[mark:] if kind == "song"]

    def aired(self, start=0):
        return [f"{kind[0]}:{name}" for _, kind, name in self.events[start:]]

    def log_lines(self, needle):
        log = subprocess.run(["docker", "exec", self.name, "cat", "/var/log/liquidsoap/radio.log"],
                             capture_output=True, text=True, check=True).stdout
        return [line for line in log.splitlines() if needle in line]

    def guard_switches(self):
        return [line for line in self.log_lines("[music_safety:") if "Switch to" in line]

    def close(self):
        subprocess.run(["docker", "rm", "-f", self.name], capture_output=True)
        # The mixer's files are root's, so a container clears them too.
        subprocess.run(["docker", "run", "--rm", "--entrypoint", "rm", "-v", f"{self.base}:/rig", self.image,
                        "-rf", "/rig/state"], capture_output=True)
        try:
            self.base.rmdir()
        except OSError as err:
            print(f"left {self.base} behind: {err}", file=sys.stderr)


def a_song_starts(station):
    """Returns once a coast song has just started, so a push now lands mid-song."""
    mark = len(station.events)
    station.wait(lambda _: station.songs_since(mark), "a song to start")
    time.sleep(1)


def queued(station):
    a_song_starts(station)
    station.push_song("song_0")
    hold = station.push_hold()
    answer = station.telnet(f"mic_hold_cancel {hold}")
    assert answer == "OK", f"cancel of a queued hold answered {answer!r}"
    mark = len(station.events)
    station.watch(3 * (SONG_SECONDS - CROSSFADE))
    assert hold not in station.on_air_seen, "the cancelled hold aired"
    assert not [e for e in station.events[mark:] if e[1] == "hold"], f"a hold aired: {station.aired(mark)}"
    assert len(station.songs_since(mark)) >= 2, f"songs stopped: {station.aired(mark)}"
    return "OK, never aired"


def inflight(station):
    a_song_starts(station)
    before = station.songs_since(0)[-1]  # the song on air: the hold follows it
    hold = station.push_hold(wait=False)
    answer = station.telnet(f"mic_hold_cancel {hold}")
    assert answer == "DEFERRED", f"cancel of a hold not yet in dj_queue answered {answer!r}"
    mark = len(station.events)
    # The song on air ends, the hold starts and is skipped, then two songs.
    station.wait(lambda _: len(station.songs_since(mark)) >= 2, "two songs after the cancel",
                 timeout=4 * SONG_SECONDS + HOLD_SECONDS)
    assert hold not in station.on_air_seen, "mic_status reported the cancelled hold on air"
    assert station.log_lines(f"live mic hold {hold} was cancelled, skipping it"), "the mixer never logged the skip"
    (t0, s0) = before
    (t1, s1), (t2, _) = station.songs_since(mark)[:2]
    song = SONG_SECONDS - CROSSFADE
    gap = t1 - t0
    full = t2 - t1
    # Unskipped, the gap is the song plus the whole hold (HOLD_SECONDS more).
    # Skipped, it is the song plus the crossfade into the hold and a second.
    assert gap < song + CROSSFADE + 4, f"the hold was not skipped: {gap:.1f}s from {s0} to {s1}"
    assert full >= song - 1, f"the song after the hold was cut: {full:.1f}s"
    return f"DEFERRED; {s0} to {s1} took {gap:.1f}s (a song is {song}s, the hold {HOLD_SECONDS}s), the next song {full:.1f}s"


def onair(station):
    a_song_starts(station)
    hold = station.push_hold()
    station.wait(lambda s: s.get("holdOnAir") and s.get("holdId") == hold, "the hold on air",
                 timeout=2 * SONG_SECONDS)
    other = station.telnet("mic_hold_end 0000000000000000")
    assert other == "NOT_ON_AIR", f"end of another id answered {other!r}"
    time.sleep(2)
    assert station.poll().get("holdId") == hold and station.poll().get("holdOnAir"), "another id's end moved the hold"
    cancel = station.telnet(f"mic_hold_cancel {hold}")
    assert cancel == "ON_AIR", f"cancel of the hold on air answered {cancel!r}"
    mark = len(station.events)
    ended = time.monotonic()
    answer = station.telnet(f"mic_hold_end {hold}")
    assert answer == "OK", f"end answered {answer!r}"
    station.wait(lambda _: station.songs_since(mark), "the song after the hold", timeout=10)
    took = station.songs_since(mark)[0][0] - ended
    assert took < 3, f"the next song took {took:.1f}s"
    return f"NOT_ON_AIR, ON_AIR, OK; next song after {took:.1f}s"


def stray(station):
    a_song_starts(station)
    answer = station.telnet(f"mic_hold_cancel {secrets.token_hex(8)}")
    assert answer == "DEFERRED", f"a cancel for an unknown hold answered {answer!r}"
    hold = station.push_hold()
    station.wait(lambda s: s.get("holdOnAir") and s.get("holdId") == hold, "the next hold on air",
                 timeout=2 * SONG_SECONDS)
    time.sleep(CROSSFADE + 3)
    status = station.poll()
    assert status.get("holdOnAir") and status.get("holdId") == hold, "the hold was skipped"
    assert station.telnet(f"mic_hold_end {hold}") == "OK"
    return "DEFERRED; the next hold still airs as a break"


CASES = {
    "queued": ("a hold still in dj_queue is taken out and never airs", queued),
    "inflight": ("a hold cancelled before it reached dj_queue is skipped as it airs", inflight),
    "onair": ("a hold on air is ended only by its own id", onair),
    "stray": ("a cancel for a hold that never comes changes nothing", stray),
}


def run(image, case, radio_liq=None):
    station = Station(image, radio_liq)
    try:
        station.wait(lambda s: s.get("enabled") is True, "the mic to be built", timeout=90)
        a_song_starts(station)
        before = len(station.guard_switches())
        result = CASES[case][1](station)
        return result, station.guard_switches()[before:], station.aired()
    finally:
        station.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image")
    parser.add_argument("--case", action="append", choices=list(CASES),
                        help="run only this case (repeatable); every case by default")
    parser.add_argument("--radio-liq", help="mount this radio.liq over the image's own")
    parser.add_argument("--verbose", action="store_true", help="print each case's air order")
    args = parser.parse_args()
    failed = False
    for case, (label, fn) in CASES.items():
        if args.case and case not in args.case:
            continue
        try:
            result, switches, aired = run(args.image, case, args.radio_liq)
            ok = not switches
        except AssertionError as err:
            result, switches, aired, ok = f"FAILED: {err}", [], [], False
        failed |= not ok
        detail = result + (f"; dead-air guard switched: {switches}" if switches else "")
        print(("PASS " if ok else "FAIL ") + f"{case}: {label} ({detail})")
        if args.verbose:
            print("     " + " ".join(aired))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
