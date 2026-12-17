"""Exploratory pulse features from the spectrogram used by the Track pass."""
import numpy as np
import librosa
from scipy.signal import fftconvolve

def pulse_track_with_bands(librosa, samples, sr):
    # Match librosa's onset_strength(y=..., aggregate=np.median) defaults.
    mel = librosa.feature.melspectrogram(y=samples, sr=sr, n_fft=2048, hop_length=512)
    spectrum = librosa.power_to_db(np.abs(mel))
    envelope = librosa.onset.onset_strength(S=spectrum, sr=sr, hop_length=512, aggregate=np.median)
    tempo, frames = librosa.beat.beat_track(onset_envelope=envelope, sr=sr)
    peaks = np.maximum.reduce([envelope[np.clip(frames + i, 0, len(envelope)-1)] for i in (-1,0,1)])
    pairs = peaks[:len(peaks)//2*2].reshape(-1,2)
    accent = 0.0
    if len(pairs) >= 12:
        contrast = (pairs[:,0]-pairs[:,1]) / np.maximum(pairs.sum(axis=1), 1e-8)
        accent = round(abs(float(np.median(contrast))), 3)
    bands = librosa.onset.onset_strength_multi(S=spectrum, sr=sr, hop_length=512,
                                               channels=[0,16,40,128], aggregate=np.mean)
    return tempo, frames, accent, np.maximum(bands, 0)

def pulse_features(bands, sr, candidates):
    fps = sr / 512
    feats = {}
    for env in bands:
        env = env.astype(float)
        env /= max(float(np.mean(env)), 1e-8)
        centred = env-env.mean()
        ac = fftconvolve(centred, centred[::-1], mode='full')[len(env)-1:]
        ac /= max(ac[0], 1e-8)
        chunks = [env[i:i+round(16*fps)] for i in range(0,len(env)-round(8*fps),round(16*fps))]
        for fac, bpm in candidates:
            freq = bpm/60
            vals = []
            for mult in (1,.5,2,1/3,2/3,1.5,3,4/3):
                coh = []
                for chunk in chunks:
                    t = np.arange(len(chunk))/fps
                    coh.append(abs(np.dot(chunk,np.exp(2j*np.pi*freq*mult*t)))/max(chunk.sum(),1e-8))
                vals.append(float(np.mean(coh)) if coh else 0)
                lag = fps/(freq*mult)
                vals.append(float(np.interp(lag,np.arange(len(ac)),ac)) if lag<len(ac) else 0)
            feats[str(fac)] = feats.get(str(fac), []) + vals
    return feats

# Evidence is transient and only returned when the controller requests shadow mode.
# Three float32 onset bands at 22050/512 Hz, bounded to the worker's 900s limit.
import base64
import json
import math
import zlib
from functools import lru_cache
from pathlib import Path

MAX_FRAMES = 40000
VERSION = "librosa-pulse-shadow-v1"
FACTORS = (1, .5, 2, 2/3, 1.5, .75, 4/3)


def pack_bands(bands, sr):
    if sr != 22050 or bands.ndim != 2 or bands.shape[0] != 3 or bands.shape[1] > MAX_FRAMES:
        return None
    return base64.b64encode(zlib.compress(bands.astype("<f4").tobytes(), 3)).decode("ascii")


def unpack_bands(encoded):
    if not isinstance(encoded, str) or len(encoded) > 700000:
        raise ValueError("invalid pulse evidence")
    compressed = base64.b64decode(encoded, validate=True)
    decoder = zlib.decompressobj()
    data = decoder.decompress(compressed, 3 * MAX_FRAMES * 4 + 1)
    if not decoder.eof or decoder.unused_data or len(data) % 12 or not data:
        raise ValueError("invalid pulse evidence")
    bands = np.frombuffer(data, dtype="<f4").reshape(3, -1)
    if not np.all(np.isfinite(bands)) or np.any(bands < 0):
        raise ValueError("invalid pulse bands")
    return bands


@lru_cache(maxsize=1)
def pulse_model():
    return json.loads(Path(__file__).with_name("bpm_pulse_model.json").read_text())


def model_score(features, model):
    if len(features) != model["features"]:
        raise ValueError("invalid pulse feature count")
    score = model["baseline"]
    for tree in model["trees"]:
        index = 0
        while not tree[index][5]:
            _, feature, threshold, left, right, _, _ = tree[index]
            index = left if features[feature] <= threshold else right
        score += tree[index][0]
    return 1 / (1 + math.exp(-max(-700, min(700, score))))


def positive(value):
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) and value > 0 else None


def score_pulse(encoded, context):
    """Score a live controller proposal without changing the proposal or reading audio."""
    bands = unpack_bands(encoded)
    p = positive(context.get("base"))
    if not p or not 30 <= p <= 300:
        raise ValueError("invalid pulse baseline")
    h, t, stored, vanilla = (positive(context.get(k)) for k in ("head", "tail", "stored", "vanilla"))
    candidates = []
    for factor in FACTORS:
        bpm = p * factor
        if not 30 <= bpm <= 300:
            continue
        matching = [x for x in (h, t, stored, vanilla) if x and abs(x / bpm - 1) <= .015]
        if factor != 1 and matching:
            bpm = min(matching, key=lambda x: abs(x - bpm))
        candidates.append((factor, round(bpm, 3)))
    features = pulse_features(bands, 22050, candidates)
    base = features[str(candidates[0][0])]
    model = pulse_model()
    scores = []
    for factor, bpm in candidates:
        f = features[str(factor)]
        x = [math.log2(factor), bpm / 120, p / 120, positive(context.get("support")) or 0,
             positive(context.get("headAccent")) or 0, positive(context.get("tailAccent")) or 0]
        for edge in (h, t, stored):
            x.extend([float(bool(edge)), abs(math.log2(bpm / edge)) if edge else 2,
                      abs(math.log2(p / edge)) if edge else 2])
        x.extend(f)
        x.extend(u-v for u,v in zip(f, base))
        scores.append((bpm, model_score(x, model)))
    baseline = scores[0][1]
    best_bpm, best_score = max(scores, key=lambda pair: pair[1])
    margin = best_score - baseline
    return {"version": VERSION, "bpm": best_bpm if margin >= .6 and best_score >= .5 else p,
            "margin": margin, "switched": bool(margin >= .6 and best_score >= .5 and best_bpm != p)}
