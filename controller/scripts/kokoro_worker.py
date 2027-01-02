#!/usr/bin/env python3
"""
Kokoro TTS worker — line-protocol child process.

The Node side (controller/src/audio/kokoro.js) spawns this once and keeps it alive,
because loading the ONNX model takes 2-5 seconds and we'd rather not eat that
on every DJ link. Protocol is one JSON object per line over stdin/stdout.

Request:  {"id": "<any>", "text": "...", "voice": "bm_george", "out": "/path/to.wav", "speed": 1.0}
Response: {"id": "<echoed>", "ok": true,  "path": "/path/to.wav", "duration_s": 3.4}
       |  {"id": "<echoed>", "ok": false, "error": "..."}

`lang` (optional) explicitly overrides the phonemizer language (e.g. "en-gb").
When provided, the voice's audio/timbre is preserved but the phonemes are
generated for the given language (e.g. a Japanese voice reading English text).
When absent, the language is auto-detected from the voice code prefix character.
"""

import json
import os
import sys
import traceback
from pathlib import Path

MODEL = os.environ.get("KOKORO_MODEL", "/opt/kokoro/models/kokoro-v1.0.onnx")
VOICES = os.environ.get("KOKORO_VOICES", "/opt/kokoro/models/voices-v1.0.bin")
DEFAULT_VOICE = os.environ.get("KOKORO_VOICE", "bm_george")


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(msg):
    # Anything on stderr is captured by the Node parent as plain log lines.
    sys.stderr.write(f"[kokoro-worker] {msg}\n")
    sys.stderr.flush()


class JapaneseG2P:
    """Adapt Misaki's phoneme+pitch output for kokoro-onnx v1.0."""

    def __init__(self, frontend):
        self.frontend = frontend

    def __call__(self, text):
        annotated, tokens = self.frontend(text)
        if len(annotated) % 2:
            raise ValueError("Japanese G2P returned mismatched phoneme and pitch lengths")
        return annotated[: len(annotated) // 2], tokens


def build_g2p(lang, espeak, japanese, chinese):
    """Build the phonemizer that actually understands ``lang``.

    espeak-ng can pronounce kana but has no morphological dictionary for
    context-dependent kanji readings; for those codepoints it falls back to
    spoken character descriptions. Misaki's native frontends carry the
    language-specific segmentation and dictionaries Kokoro expects.
    """
    if lang == "ja":
        # pyopenjtalk-plus ships the Open JTalk dictionary inside amd64 and
        # arm64 wheels, so kanji works offline without a first-use download.
        return JapaneseG2P(japanese.JAG2P(version="pyopenjtalk"))
    if lang == "cmn":
        return chinese.ZHG2P()
    return espeak.EspeakG2P(language=lang)


def load_kokoro(Kokoro, rt, model, voices):
    """The model on a session whose threads sleep between tasks.

    onnxruntime's intra-op threads spin while they wait for work by default,
    one per core, and on a render that spinning was most of the CPU: 45 s of
    CPU for an 8 s line on a 12-core box, 19 s with it off, the render faster
    and its audio bit-identical (the thread count is unchanged). The providers
    are chosen as kokoro-onnx 0.5.0's own constructor chooses them, which the
    Dockerfile pins.
    """
    import importlib.util

    providers = ["CPUExecutionProvider"]
    if importlib.util.find_spec("onnxruntime-gpu"):
        providers = rt.get_available_providers()
    if os.getenv("ONNX_PROVIDER"):
        providers = [os.getenv("ONNX_PROVIDER")]
    options = rt.SessionOptions()
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return Kokoro.from_session(rt.InferenceSession(model, options, providers=providers), voices)


def main():
    try:
        from kokoro_onnx import Kokoro
        import onnxruntime as rt
        import soundfile as sf
        import misaki
        from misaki import espeak, ja, zh
    except Exception as e:
        emit({"id": None, "ok": False, "fatal": True, "error": f"import failed: {e}"})
        sys.exit(1)

    log(f"loading model: {MODEL}")
    log(f"loading voices: {VOICES}")
    try:
        kokoro = load_kokoro(Kokoro, rt, MODEL, VOICES)
    except Exception as e:
        emit({"id": None, "ok": False, "fatal": True, "error": f"model load failed: {e}"})
        sys.exit(1)

    log("ready")
    emit({"id": None, "ready": True})

    # Voice-code prefix -> phonemizer language. Every value must EXACTLY match a
    # row in espeak-ng's voice table (`espeak-ng --voices`, Language column):
    # phonemizer's EspeakBackend validates against that list verbatim and raises
    # "language X is not supported by the espeak backend" for anything else. The
    # espeak-ng CLI *does* resolve bare aliases (`-v fr` works), which is exactly
    # why a wrong entry here looks fine until it reaches the backend. French is
    # the one language with no bare code — espeak-ng ships fr-fr/fr-be/fr-ch only
    # (#1213). Synced with KOKORO_LANGS in controller/src/settings/vocab.ts.
    lang_mapping = {
        "a": "en-us",
        "b": "en-gb",
        "e": "es",
        "i": "it",
        "f": "fr-fr",
        "h": "hi",
        "p": "pt-br",
        "j": "ja",
        "z": "cmn",
    }
    # Pre-#1213 settings.json / KOKORO_LANG values that espeak-ng would reject.
    # Rewritten rather than dropped, so an operator who picked French before the
    # fix keeps French instead of silently falling back to the voice's own lang.
    lang_aliases = {"fr": "fr-fr"}
    # EspeakG2P construction isn't free, and there are only a handful of
    # languages, so build each phonemizer once and reuse it across requests.
    g2p_cache = {}

    def _phonemize(voice_code, lang=None):
        """Return a cached language-aware phonemizer. When `lang` is explicitly
        provided use it directly (voice timbre, accent preserved); otherwise
        auto-detect from the voice code prefix character."""
        lang = lang_aliases.get(lang, lang)
        if not lang or lang not in lang_mapping.values():
            lang = lang_mapping.get(voice_code[0], "en-gb")  # british english fallback
        g2p = g2p_cache.get(lang)
        if g2p is None:
            g2p = build_g2p(lang, espeak, ja, zh)
            g2p_cache[lang] = g2p
        return g2p


    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            text = (req.get("text") or "").strip()
            if not text:
                raise ValueError("empty text")
            voice = req.get("voice") or DEFAULT_VOICE
            lang = (req.get("lang") or "").strip() or None
            speed = float(req.get("speed") or 1.0)
            out = req.get("out")
            if not out:
                raise ValueError("missing 'out' path")
            Path(out).parent.mkdir(parents=True, exist_ok=True)

            phonemes, _ = _phonemize(voice, lang)(text)

            samples, sample_rate = kokoro.create(phonemes, voice=voice, speed=speed, is_phonemes=True)
            sf.write(out, samples, sample_rate)

            duration = float(len(samples)) / float(sample_rate)
            emit({"id": req_id, "ok": True, "path": out, "duration_s": round(duration, 3)})
        except Exception as e:
            log(f"request failed: {e}\n{traceback.format_exc()}")
            emit({"id": req_id, "ok": False, "error": str(e)})


if __name__ == "__main__":
    main()
