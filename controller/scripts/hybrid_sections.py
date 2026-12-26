"""Experimental section onset coherence. Operates on already decoded audio."""
import math
import numpy as np


def section_scores(librosa, y, sr, request, source_sha):
    if not isinstance(request, dict) or request.get("source_sha") != source_sha:
        return None
    revision = request.get("revision")
    basic, grid = request.get("basic"), request.get("grid")
    if not isinstance(revision, str) or not revision or not all(
        isinstance(v, (float, int)) and math.isfinite(v) and 30 <= v <= 300 for v in (basic, grid)
    ) or sr != 22050:
        return None
    hop = 512
    mel = librosa.feature.melspectrogram(y=y, sr=sr, n_fft=2048, hop_length=hop)
    env = librosa.onset.onset_strength_multi(
        S=librosa.power_to_db(mel), sr=sr, hop_length=hop, channels=[0, 16, 40, 128], aggregate=np.mean
    )
    scores = []
    for start in range(0, int(len(y) / sr), 30):
        lo = round(start * sr / hop)
        hi = min(round((start + 30) * sr / hop), env.shape[1])
        if hi - lo < round(8 * sr / hop):
            continue
        chunk = env[:, lo:hi].astype(float)
        t = np.arange(hi - lo) * hop / sr
        pair = []
        for bpm in (basic, grid):
            z = 0.0
            for band in chunk:
                band = np.maximum(band - np.median(band), 0)
                z += abs(np.dot(band, np.exp(2j * np.pi * bpm / 60 * t))) / max(band.sum(), 1e-9)
            pair.append(float(z / len(chunk)))
        scores.append(pair)
    return {"sections": scores, "sectionSourceSha": source_sha, "sectionRevision": revision, "basic": basic, "grid": grid}
