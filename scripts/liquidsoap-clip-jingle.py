#!/usr/bin/env python3
"""A jingle must never air inside a rendered stem blend (#2799).

Usage: python3 scripts/liquidsoap-clip-jingle.py IMAGE [--case rotate ...] [--radio-liq PATH]

A blend is the outgoing song A, cut early, then the clip, then the incoming song
C from its cue-in. A jingle at either change stops a song and resumes it partway
in. Each case queues A, the clip and C, then an ordinary song D, as the
controller does (next.txt, the same stamps), and offers the mixer a jingle:

  rotate  the mixer's own rotate at ratio 1, due at every change.
  song    a press while A is on air.
  clip    a press while the clip is on air.
  beats   a press while A is on air, with the clip in two parts (the Stem Beats
          bundle: A, lead, entry), so there are three changes to keep shut.

What aired is timed from stream-clock.json, which radio.liq stamps on the final
mix: the time from one track's start to the next is the first one's length less
the seam, and a jingle between them adds its own length. Every change inside the
blend must have none, and the change into D must have it: the jingle waits, it
is not lost.

Runs radio.liq against disposable tones in throwaway containers, one per case
and all at once, never live state. Telnet is not used. --radio-liq mounts
another radio.liq over the image's own, read-only, so one image can run a script
before and after a change.

Exit 0 when every case run passes. Requires Docker. Takes about a minute.
"""
import argparse
import array
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid
import wave

CROSSFADE = 2
LEAD = 0.3
JINGLE_SECONDS = 5
SECONDS = {"coast": 6, "A": 8, "clip": 6, "lead": 5, "entry": 5, "C": 8, "D": 8}


def tone(path, frequency, seconds):
    samples = array.array("h", (
        int(5000 * math.sin(2 * math.pi * frequency * i / 44100))
        for i in range(44100 * seconds)
    ))
    if sys.byteorder != "little":
        samples.byteswap()
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
        audio.writeframes(samples.tobytes())


def uri(name, song=None, clip=False, blend_end=False):
    fields = [f'title="{song or name}"', 'artist="test"', f'subsonic_id="{song or name}"']
    if clip:
        fields.append('subwave_clip="1"')
    if clip or blend_end:
        fields += [f'liq_cross_duration="{LEAD}"', f'liq_clip_lead="{LEAD}"']
    return f"annotate:{','.join(fields)}:/var/sub-wave/{name}.wav"


class Station:
    def __init__(self, image, ratio, radio_liq=None):
        self.state = Path(tempfile.mkdtemp(prefix="subwave-clip-jingle-")) / "state"
        jingles = self.state / "jingles"
        for folder in (self.state, jingles):
            folder.mkdir(mode=0o777)
            folder.chmod(0o777)
        for i, (name, seconds) in enumerate(SECONDS.items()):
            tone(self.state / f"{name}.wav", 220 + 40 * i, seconds)
        tone(jingles / "jingle.wav", 900, JINGLE_SECONDS)
        (self.state / "auto.m3u").write_text(uri("coast") + "\n")
        (self.state / "jingles.m3u").write_text("/var/sub-wave/jingles/jingle.wav\n")
        for key, value in {"crossfade": str(CROSSFADE), "jingle_ratio": str(ratio), "archive_enabled": "false",
                           "opus_enabled": "false", "aac_enabled": "false", "flac_enabled": "false"}.items():
            (self.state / f"liquidsoap_{key}.txt").write_text(value)
        self.name = f"subwave-clip-jingle-test-{uuid.uuid4().hex[:10]}"
        mounts = ["-v", f"{self.state}:/var/sub-wave"]
        if radio_liq:
            mounts += ["-v", f"{Path(radio_liq).resolve()}:/etc/liquidsoap/radio.liq:ro"]
        subprocess.run(["docker", "run", "-d", "--name", self.name, "--memory", "512m",
                        *mounts, "-e", "TZ=UTC", image], check=True, capture_output=True, timeout=60)
        self.started = []  # (file name, start on the final mix in seconds), in air order

    def poll(self):
        try:
            clock = json.loads((self.state / "stream-clock.json").read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            return
        entry = (Path(clock["filename"]).stem, clock["startedAtMs"] / 1000)
        if entry[1] and entry not in self.started:
            self.started.append(entry)

    def wait(self, what, done, timeout=60):
        deadline = time.monotonic() + timeout
        while not done():
            if time.monotonic() > deadline:
                raise AssertionError(f"timed out waiting for {what}; aired {[n for n, _ in self.started]}")
            self.poll()
            time.sleep(0.05)

    def on_air(self, name):
        self.wait(f"{name} on air", lambda: any(n == name for n, _ in self.started))

    def hand(self, file, contents):
        """One handoff, as the controller writes it: atomic, then wait for the poll to take it."""
        tmp = self.state / f"{file}.tmp"
        tmp.write_text(contents)
        tmp.replace(self.state / file)
        self.wait(f"{file} taken", lambda: not (self.state / file).exists(), 10)

    def close(self):
        subprocess.run(["docker", "rm", "-f", self.name], capture_output=True)


CASES = {
    # name: (jingle ratio, the parts of the clip, press the jingle while this is on air)
    "rotate": (1, ["clip"], None),
    "song": (0, ["clip"], "A"),
    "clip": (0, ["clip"], "clip"),
    "beats": (0, ["lead", "entry"], "A"),
}


def run(image, case, radio_liq=None):
    ratio, parts, press = CASES[case]
    station = Station(image, ratio, radio_liq)
    try:
        station.on_air("coast")
        outgoing = uri("A", blend_end=True)
        # The lead carries the outgoing song's identity, the rest the incoming's.
        clips = [uri(p, song="A" if p == "lead" else "C", clip=True) for p in parts]
        if len(parts) > 1:
            station.hand("next.txt", json.dumps([outgoing, *clips]))
        else:
            for item in (outgoing, *clips):
                station.hand("next.txt", item)
        for name in ("C", "D"):
            station.hand("next.txt", uri(name))
        if press:
            station.on_air(press)
            station.hand("jingle-now.txt", "/var/sub-wave/jingles/jingle.wav")
        station.on_air("D")
        starts = dict(reversed(station.started))
        order = ["A", *parts, "C", "D"]
        found = []
        for name, following in zip(order, order[1:]):
            seam = CROSSFADE if name == "C" else LEAD
            extra = starts[following] - starts[name] - (SECONDS[name] - seam)
            # A clean seam lands within 0.1 s of zero; a jingle adds 5 s or more.
            found.append((f"{name}→{following}", extra, extra > JINGLE_SECONDS / 2))
        ok = [jingle for _, _, jingle in found] == [False] * (len(order) - 2) + [True]
        return ok, ", ".join(f"{seam} {'jingle' if jingle else 'none'} ({extra:+.2f}s)" for seam, extra, jingle in found)
    except AssertionError as err:
        return False, str(err)
    finally:
        station.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image")
    parser.add_argument("--case", action="append", choices=list(CASES),
                        help="run only this case (repeatable); every case by default")
    parser.add_argument("--radio-liq", help="mount this radio.liq over the image's own")
    args = parser.parse_args()
    cases = args.case or list(CASES)
    with ThreadPoolExecutor(len(cases)) as pool:
        results = list(pool.map(lambda case: run(args.image, case, args.radio_liq), cases))
    for case, (ok, detail) in zip(cases, results):
        print(f"{'PASS' if ok else 'FAIL'} {case}: {detail}")
    sys.exit(0 if all(ok for ok, _ in results) else 1)


if __name__ == "__main__":
    main()
