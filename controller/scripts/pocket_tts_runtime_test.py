#!/usr/bin/env python3
"""Tests for the PocketTTS language-model cache (pocket_tts_runtime.py, #2667).

Pure stdlib, no torch and no model. CI has no Python runner, so run it by hand:

    python3 controller/scripts/pocket_tts_runtime_test.py    (exit 0 = pass)
"""

import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from pocket_tts_runtime import (  # noqa: E402
    BackgroundDownload, COMMUNITY_PROFILE, LanguageModelCache, MODEL_CACHE_SIZE, NotReady,
)

live, loads, evicted = set(), [], []
peak = 0


class Model:
    def __init__(self, language):
        global peak
        self.language = language
        live.add(language)
        loads.append(language)
        peak = max(peak, len(live))

    def __del__(self):
        live.discard(self.language)


def fresh():
    global peak
    loads.clear()
    evicted.clear()
    peak = 0
    return LanguageModelCache(Model, on_evict=evicted.append)


cache = fresh()
for language in ["english", "french", "spanish"] * 3:
    cache.get(language)
assert loads == ["english", "french", "spanish"], f"three languages must not reload: {loads}"
print("  ✓ three languages take turns without a reload")

cache.get("english")
cache.get("german")
assert evicted == ["french"], f"least recently used goes first: {evicted}"
assert peak == MODEL_CACHE_SIZE, f"room is made before loading, peak was {peak}"
print("  ✓ a fourth evicts the least recently used before it loads")

try:
    cache.get("klingon")
except ValueError:
    print("  ✓ an unknown language is refused")
else:
    raise AssertionError("an unknown language must be refused")

cache = fresh()
for key in ["english", COMMUNITY_PROFILE, "french", "german"]:
    cache.get(key)
assert peak == MODEL_CACHE_SIZE, f"the community model takes one place in the cache, peak was {peak}"
cache.get("spanish")
assert evicted == ["english", COMMUNITY_PROFILE], f"and leaves it like any other: {evicted}"
print("  ✓ the community model sits inside the same bound")

go, done, fetches = threading.Event(), [], []


def fetch():
    fetches.append(1)
    go.wait(5)
    if len(fetches) == 1:
        raise RuntimeError("no network")
    done.append(1)


def refusal():
    started = time.monotonic()
    try:
        download.require()
    except NotReady as e:
        assert time.monotonic() - started < 1, "a request must never wait for the download"
        return str(e)
    return None


download = BackgroundDownload(lambda: bool(done), fetch)
assert "downloading" in refusal()
assert "still downloading" in refusal() and len(fetches) == 1, "one download, however many ask"
go.set()
download.thread.join(5)
assert "no network" in refusal(), "a failure is reported, and tried again"
download.thread.join(5)
assert refusal() is None and len(fetches) == 2
print("  ✓ the download runs beside the requests, which are refused at once")
print("✓ pocket_tts_runtime_test.py passed")
