#!/usr/bin/env python3
"""Tests for how pocket_tts_worker.py serves the community model (#2671).

The real worker loop over its real protocol, with pocket_tts and scipy stubbed, so
no torch and no weights. Needs numpy (the PocketTTS venv has it). CI has no Python
runner, so run it by hand:

    python3 controller/scripts/pocket_tts_worker_test.py    (exit 0 = pass)
"""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
STUBS = {
    "pocket_tts/__init__.py": """
import numpy as np
class Model:
    sample_rate = 24000
    def __init__(self, community): self.has_voice_cloning = community
    def get_state_for_audio_prompt(self, key):
        if str(key).startswith("hf://kyutai/pocket-tts/"): raise RuntimeError("401 gated repo")
        return key
    def generate_audio(self, state, text): return np.zeros(2400, dtype=np.float32)
class TTSModel:
    @staticmethod
    def load_model(language=None, config=None, **_): return Model(config is not None)
""",
    "pocket_tts/utils/__init__.py": "",
    "pocket_tts/utils/utils.py": """
_ORIGINS_OF_PREDEFINED_VOICES = {
    "alba": "hf://kyutai/tts-voices/alba.wav", "lola": "hf://kyutai/pocket-tts/lola.mp3@rev",
}
""",
    "scipy/__init__.py": "",
    "scipy/io/__init__.py": "",
    "scipy/io/wavfile.py": "def write(path, rate, data): open(path, 'wb').close()",
    "yaml.py": "def safe_load(t): return {}\ndef safe_dump(d, **_): return ''",
    "huggingface_hub.py": """
import time
def snapshot_download(local_dir, allow_patterns, **_):
    time.sleep(1)
    for name in allow_patterns: open(local_dir + "/" + name, "w").close()
""",
}

with tempfile.TemporaryDirectory() as tmp:
    for name, body in STUBS.items():
        path = Path(tmp, "stubs", name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body)
    env = {
        **os.environ, "PYTHONPATH": str(Path(tmp, "stubs")), "PYTHONDONTWRITEBYTECODE": "1",
        "POCKET_TTS_MULTILINGUAL": "1", "POCKET_TTS_COMMUNITY_CACHE": str(Path(tmp, "cache")),
        "POCKET_TTS_VOICE": "alba",
    }
    worker = subprocess.Popen(
        [sys.executable, str(HERE / "pocket_tts_worker.py")], env=env, text=True,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )

    def read():
        line = worker.stdout.readline()
        assert line, f"the worker died: {worker.stderr.read()}"
        return json.loads(line)

    def ask(voice, profile="community-multilingual", language="hindi", ref=""):
        worker.stdin.write(json.dumps({
            "id": "1", "text": "hello", "voice": voice, "model_profile": profile,
            "model_language": language, "reference_wav": ref, "out": str(Path(tmp, "out.wav")),
        }) + "\n")
        worker.stdin.flush()
        return read()

    assert read().get("ready")
    first = ask("alba")
    assert not first["ok"] and "downloading" in first["error"], first
    official = ask("lola", "official", "english")
    assert official["ok"] and official["voice_used"] == "lola", official
    assert not ask("alba")["ok"], "the official line was served while the download still ran"
    print("  ✓ the first community line is refused at once, and official lines carry on")

    for _ in range(100):
        reply = ask("alba")
        if reply["ok"]:
            break
        subprocess.run([sys.executable, "-c", "import time; time.sleep(0.05)"], check=True)
    assert reply["ok"] and reply["voice_used"] == "alba" and not reply["fell_back"], reply
    print("  ✓ once it lands, the community model speaks")

    clip = Path(tmp, "clone.wav")
    clip.touch()
    clone = ask("alba", ref=str(clip))
    assert clone["ok"] and clone["voice_used"] == str(clip) and not clone["fell_back"], clone
    print("  ✓ a cloned voice that speaks is reported as the one used")

    gated = ask("lola")
    assert not gated["ok"] and "HF_TOKEN" in gated["error"], f"never another voice instead: {gated}"
    print("  ✓ a gated voice without a token is an error, not a swap")

    unknown = ask("alba", language="french")
    assert not unknown["ok"] and "unsupported" in unknown["error"], unknown
    print("  ✓ a language the model does not speak is refused")
    worker.stdin.close()
    worker.wait(10)
print("✓ pocket_tts_worker_test.py passed")
