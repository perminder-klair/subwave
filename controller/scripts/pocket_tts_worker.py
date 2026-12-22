#!/usr/bin/env python3
"""
PocketTTS worker — line-protocol child process.

The Node side (controller/src/audio/pocketTts.ts) spawns this once and keeps
it alive: kyutai-labs/pocket-tts loads a ~100M-param model on first call and
caching it across requests turns ~6x real-time inference into the actual cost
per line. Protocol mirrors kokoro_worker.py and chatterbox_worker.py — one
JSON object per line over stdin/stdout.

Request:  {"id": "...", "text": "...", "voice": "alba",
           "model_language": "english",  # optional, defaults to English
           "reference_wav": "/path/to/ref.wav",  # optional, empty = built-in
           "out": "/path/to.wav"}
Response: {"id": "...", "ok": true,  "path": "/path/to.wav", "duration_s": 3.4}
       |  {"id": "...", "ok": false, "error": "..."}

Voice selection (issue #213):
  - "voice" only (built-in id like alba, anna, charles, estelle, giovanni,
    juergen, lola, rafael) → curated voice plays directly.
  - "reference_wav" set     → zero-shot cloning from the WAV. The base voice
    is still passed so the model has a speaker prior if the reference load
    fails — the worker logs the failure and falls back instead of erroring.

The model is bundled into the controller image only when it is built with
`--build-arg WITH_POCKETTTS=1` (see docker/Dockerfile.controller). Weights live
under the Hugging Face cache (HF_HOME), pre-warmed at image build time.
"""

import json
import os
import sys
import traceback

from pocket_tts_runtime import LanguageModelCache, SUPPORTED_LANGUAGES

DEFAULT_VOICE = os.environ.get("POCKET_TTS_VOICE", "alba")


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(msg):
    # Anything on stderr is captured by the Node parent as plain log lines.
    sys.stderr.write(f"[pocket-tts-worker] {msg}\n")
    sys.stderr.flush()


def main():
    try:
        from pocket_tts import TTSModel
        import scipy.io.wavfile as wavfile
        from voice_level import level, target_from_env
    except Exception as e:
        emit({"id": None, "ok": False, "fatal": True, "error": f"import failed: {e}"})
        sys.exit(1)

    voice_states = {}

    def clear_voice_states(language):
        stale = [key for key in voice_states if key[0] == language]
        for key in stale:
            del voice_states[key]

    def load_model(language):
        log(f"loading TTSModel language={language}")
        return TTSModel.load_model(language=language)

    model_cache = LanguageModelCache(load_model, on_evict=clear_voice_states)

    try:
        default_model = model_cache.get("english")
    except Exception as e:
        emit({"id": None, "ok": False, "fatal": True, "error": f"model load failed: {e}"})
        sys.exit(1)

    # Voice cloning lives behind the GATED kyutai/pocket-tts weights. Loaded
    # without an HF token (the default for an image built with no credentials —
    # issue #238), pocket-tts silently falls back to the open
    # "without-voice-cloning" weights and sets has_voice_cloning=False. In that
    # mode get_state_for_audio_prompt(<a .wav path>) raises VOICE_CLONING_
    # UNSUPPORTED, so a persona's cloned reference can never take effect — it
    # silently reverts to a built-in voice. Detect the capability once up front
    # so we can (a) advertise it in the ready message and (b) short-circuit
    # clone requests with a precise reason instead of a generic stack trace.
    default_voice_cloning = bool(getattr(default_model, "has_voice_cloning", True))
    del default_model  # the cache owns it, so an eviction really frees it
    if default_voice_cloning:
        log("voice cloning available")
    else:
        log(
            "voice cloning UNAVAILABLE — loaded without the gated kyutai/pocket-tts "
            "weights. Built-in voices work; cloned .wav references will fall back to "
            "a built-in voice. Set HF_TOKEN (and accept the model terms on Hugging "
            "Face) to enable cloning."
        )

    # get_state_for_audio_prompt() loads the speaker embedding. Cache it by
    # both model language and voice so a state created for one model is never
    # reused with another. Reference paths and built-in ids are separate keys.
    def voice_state(language, key):
        state_key = (language, key)
        st = voice_states.get(state_key)
        if st is None:
            model = model_cache.get(language)
            st = model.get_state_for_audio_prompt(key)
            voice_states[state_key] = st
        return st

    log("ready")
    emit({"id": None, "ready": True, "voice_cloning": default_voice_cloning})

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
            model_language = (req.get("model_language") or "english").strip().lower()
            if model_language not in SUPPORTED_LANGUAGES:
                raise ValueError(
                    f"unsupported PocketTTS model language {model_language!r}; "
                    f"choose one of: {', '.join(SUPPORTED_LANGUAGES)}"
                )
            # Released first: the previous request's model may be the one evicted.
            model = state = None
            model = model_cache.get(model_language)
            has_voice_cloning = bool(getattr(model, "has_voice_cloning", True))
            ref = (req.get("reference_wav") or "").strip()
            out = req.get("out")
            if not out:
                raise ValueError("missing 'out' path")

            # Resolve the speaker state, tracking whether the operator's chosen
            # voice/clone was actually honoured. fell_back=True means the
            # rendered audio is NOT the requested voice; the controller logs
            # that loudly and surfaces it in /debug so a silently-substituted
            # voice (issue #238) is visible instead of looking like a no-op.
            state = None
            fell_back = False
            fell_back_reason = None
            voice_used = voice
            if ref:
                # Prefer a reference WAV when one is supplied — but cloning needs
                # the gated weights (see has_voice_cloning above). Short-circuit
                # with a precise reason rather than letting get_state_for_audio_
                # prompt() raise VOICE_CLONING_UNSUPPORTED.
                if not has_voice_cloning:
                    fell_back = True
                    fell_back_reason = (
                        "voice cloning unavailable (model loaded without cloning "
                        "weights; set HF_TOKEN to enable)"
                    )
                    log(f"reference_wav {ref!r} ignored: {fell_back_reason}; using {voice!r}")
                elif not os.path.exists(ref):
                    fell_back = True
                    fell_back_reason = f"reference_wav not found: {ref}"
                    log(f"{fell_back_reason}; falling back to {voice!r}")
                else:
                    try:
                        state = voice_state(model_language, ref)
                        voice_used = ref
                    except Exception as e:
                        fell_back = True
                        fell_back_reason = f"reference_wav failed: {e}"
                        log(f"reference_wav {ref!r} failed ({e}); falling back to {voice!r}")
            if state is None:
                try:
                    state = voice_state(model_language, voice)
                    voice_used = voice
                except Exception as e:
                    # Unknown / unfetchable voice id — fall back to the default
                    # rather than 500 the request, mirroring how chatterbox
                    # falls back to its built-in voice when a reference is
                    # missing. Record it so the substitution stays visible.
                    if not fell_back:
                        fell_back = True
                        fell_back_reason = f"voice {voice!r} failed: {e}"
                    log(f"voice {voice!r} failed ({e}); using default {DEFAULT_VOICE!r}")
                    voice = DEFAULT_VOICE
                    state = voice_state(model_language, voice)
                    voice_used = voice

            audio = model.generate_audio(state, text)
            # generate_audio returns a torch tensor; coerce to a numpy float32
            # array in roughly [-1, 1].
            if hasattr(audio, "numpy"):
                audio = audio.numpy()
            import numpy as np
            audio = np.asarray(audio, dtype=np.float32)
            # Loudness. PocketTTS is the operator's chosen on-air voice and was
            # perceived quiet on the (ducked) music bed, so we drive it
            # deliberately hot: voice_level.level() RMS-normalizes to a high
            # target and soft-limits the peaks that pushes up, adding a touch of
            # presence where a hard clip would distort. POCKET_TTS_TARGET_RMS
            # tunes it without a code change (0.245 linear ≈ -12.2 dBFS RMS,
            # ~+2 dB over the old -14.3).
            target_rms = target_from_env("POCKET_TTS_TARGET_RMS", 0.245, log)
            audio = level(audio, target_rms)
            # Save as 16-bit PCM (matches the other engines' output format).
            audio_i16 = (audio * 32767.0).astype(np.int16)
            sample_rate = int(getattr(model, "sample_rate", 24000))
            wavfile.write(out, sample_rate, audio_i16)

            duration = float(len(audio)) / float(sample_rate)
            emit({
                "id": req_id, "ok": True, "path": out,
                "duration_s": round(duration, 3),
                "voice_used": voice_used,
                "fell_back": fell_back,
                "fell_back_reason": fell_back_reason,
            })
        except Exception as e:
            log(f"request failed: {e}\n{traceback.format_exc()}")
            emit({"id": req_id, "ok": False, "error": str(e)})


if __name__ == "__main__":
    main()
