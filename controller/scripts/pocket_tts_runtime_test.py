#!/usr/bin/env python3
"""Tests for the PocketTTS language-model cache (pocket_tts_runtime.py, #2667).

Pure stdlib, no torch and no model. `npm test` runs it through
analyzer-python.test.ts; on its own:

    python3 controller/scripts/pocket_tts_runtime_test.py    (exit 0 = pass)
"""

import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from pocket_tts_runtime import LanguageModelCache, MODEL_CACHE_SIZE  # noqa: E402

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
print("✓ pocket_tts_runtime_test.py passed")
