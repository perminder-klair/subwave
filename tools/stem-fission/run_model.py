#!/usr/bin/env python3
"""Time Demucs and Stem Fission on one GPU, with CLAP loaded, and gate vocals.

Issue #2906: decide whether Stem Fission v1-Small can sit beside Demucs as an
opt-in for GPU stations. This asks the first question only: on a working GPU,
how long does each model take for one ANALYZE_SECONDS window (40 s), how much
VRAM does it hold with CLAP loaded, and what does the existing vocal gate
(`vocal_ranges_from_rms`) make of the vocal stem each one returns?

It runs the real worker path: `VocalActivityDetector` (Demucs htdemucs) and
upstream's `StemSeparator` (`v1-Small`) on a 40 s window decoded the way the
analyzer decodes it, so the timings include the same load, and it loads the
worker's own `ClapEmbedder` first so the VRAM figures include CLAP.

Run from a scratch venv that has the analyzer's pins (see README.md). Nothing
here runs on a station or in an image build.

  python run_model.py demucs --clips a.ogg b.ogg [--with-clap]
  python run_model.py stem-fission --clips a.ogg b.ogg [--with-clap]
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(REPO, "controller", "scripts"))

# Stem Fission's source, cloned at the pinned commit (README.md), and its
# weights directory. Set STEM_FISSION_SRC / STEM_FISSION_WEIGHTS to override.
SF_SRC = os.environ.get("STEM_FISSION_SRC", "/tmp/sf/stem-fission")
SF_WEIGHTS = os.environ.get("STEM_FISSION_WEIGHTS", "/tmp/sf/weights")


def load_window(path, seconds, sr):
    """Decode one analyzer window: stereo float32 at 44.1 kHz, up to 40 s."""
    import soundfile as sf

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav = tmp.name
    try:
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", path, "-t", str(seconds),
             "-ar", str(sr), "-ac", "2", "-c:a", "pcm_f32le", wav],
            check=True,
        )
        audio, _ = sf.read(wav, dtype="float32")
    finally:
        os.unlink(wav)
    return audio.T.copy()


def window_rms(vocals, mix, sr, hop):
    import numpy as np
    import librosa

    rms = librosa.feature.rms(y=vocals, frame_length=2048, hop_length=hop)[0]
    mix_rms = librosa.feature.rms(y=mix, frame_length=2048, hop_length=hop)[0]
    return rms, mix_rms


def measure(vocals, mix, sr, aw, head_floor, tail_floor, tail_min_loud):
    """The worker's own head and tail gates on a vocal stem (not a listener)."""
    import numpy as np

    hop = 512
    rms, mix_rms = window_rms(vocals, mix, sr, hop)
    frame_per_s = sr / hop
    head_frames = int(round(min(len(rms), 40 * frame_per_s)))
    tail_frames = int(round(min(len(rms), 20 * frame_per_s)))
    level = (
        20 * np.log10(max(float(np.percentile(rms, 90)), 1e-12) / max(float(np.percentile(mix_rms, 90)), 1e-12))
        if rms.size else -120.0
    )

    def sung_seconds(stem_rms, mix_r, mix_floor, min_loud):
        if stem_rms.size == 0:
            return 0.0
        if float(np.percentile(stem_rms, 90)) <= min_loud:
            return 0.0
        ranges = aw.vocal_ranges_from_rms(stem_rms, mix_r, sr, hop, mix_floor)
        return round(sum(r["endMs"] - r["startMs"] for r in ranges) / 1000.0, 2)

    return {
        "head_sung_s": sung_seconds(rms[:head_frames], mix_rms[:head_frames], head_floor, 0.0),
        "tail_sung_s": sung_seconds(rms[len(rms) - tail_frames:], mix_rms[len(mix_rms) - tail_frames:], tail_floor, tail_min_loud),
        "vocal_level_db": round(float(level), 1),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("model", choices=["demucs", "stem-fission"])
    ap.add_argument("--clips", nargs="+", required=True, help="audio files to decode and separate")
    ap.add_argument("--device", default="cuda", help="torch device (default: cuda)")
    ap.add_argument("--with-clap", action="store_true", help="load the worker's CLAP embedder first, so VRAM includes it")
    args = ap.parse_args()

    os.environ.setdefault("ANALYZE_DEVICE", args.device)
    import torch
    import analyze_worker as aw

    if args.with_clap:
        embedder = aw.ClapEmbedder()
        embedder.load()
        torch.cuda.synchronize()
        print(json.dumps({"stage": "clap", "vram_mib": round(torch.cuda.memory_allocated() / 2**20)}), flush=True)

    if args.model == "demucs":
        detector = aw.VocalActivityDetector()
        detector.load()
        torch.cuda.synchronize()
        print(json.dumps({"stage": "demucs load", "vram_mib": round(torch.cuda.memory_allocated() / 2**20)}), flush=True)

        def separate(audio):
            return detector.separate(audio, device=args.device)
    else:
        if SF_SRC not in sys.path:
            sys.path.insert(0, SF_SRC)
        from stem_fission import StemSeparator

        separator = StemSeparator.from_pretrained("v1-Small", weights_dir=SF_WEIGHTS, device=args.device)
        torch.cuda.synchronize()
        print(json.dumps({"stage": "stem-fission load", "vram_mib": round(torch.cuda.memory_allocated() / 2**20)}), flush=True)
        # transformers loads CLAP through a meta-device context whose
        # torch.linspace patch is cached by torch's _device_constructors; clear
        # it so Stem Fission's `with audio.device` context puts linspace on the
        # card instead of the CPU ("Expected all tensors to be on the same
        # device"). Newer torch/transformers may not need this.
        from torch.utils._device import _device_constructors
        _device_constructors.cache_clear()

        def separate(audio):
            stems = separator.separate(torch.from_numpy(audio), aw.DEMUCS_SR)
            return {k: v.numpy() for k, v in stems.items()}

    for path in args.clips:
        audio = load_window(path, aw.ANALYZE_SECONDS, aw.DEMUCS_SR)
        torch.cuda.empty_cache()
        torch.cuda.reset_peak_memory_stats()
        t0 = time.perf_counter()
        stems = separate(audio)
        torch.cuda.synchronize()
        elapsed = time.perf_counter() - t0
        row = {
            "model": args.model,
            "clip": os.path.basename(path),
            "seconds": round(audio.shape[1] / aw.DEMUCS_SR, 1),
            "separate_s": round(elapsed, 2),
            "peak_mib": round(torch.cuda.max_memory_allocated() / 2**20),
        }
        row.update(
            measure(
                stems["vocals"].mean(axis=0),
                audio.mean(axis=0),
                aw.DEMUCS_SR,
                aw,
                aw.HEAD_VOCAL_MIX_FLOOR,
                aw.TAIL_VOCAL_MIX_FLOOR,
                aw.TAIL_VOCAL_MIN_LOUD,
            )
        )
        print(json.dumps(row), flush=True)


if __name__ == "__main__":
    main()
