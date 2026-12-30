# stem-fission

Evaluates [Stem Fission](https://github.com/facebookresearch/stem-fission) (Meta,
v1.0.0, MIT code and weights) as an opt-in GPU alternative to Demucs for the
analyzer (#2906). Nothing here runs on a station or in an image build.

Stem Fission `v1-Small` returns the same four stems as `htdemucs` (`vocals`,
`drums`, `bass`, `other`) at the input's length and sample rate, so it could
replace the one model `VocalActivityDetector.separate()` in
`controller/scripts/analyze_worker.py` calls. It is not shipped: the worker
still pins torch 2.7.1 and does not depend on torchcodec (see below), and the
vocal floors would need re-checking against its stem (#2237).

| File | Runs in | What it does |
| --- | --- | --- |
| `run_model.py` | eval venv (torch + demucs + stem-fission source) | times one 40 s window with Demucs or Stem Fission `v1-Small` on a GPU, reports peak VRAM with CLAP optionally loaded, and runs the worker's own head/tail vocal gates on each vocal stem |

## Setup

`run_model.py` runs against the analyzer's pins, so the numbers reflect the
heavy analyzer image rather than a different torch build. Tested with Python
3.13, CUDA torch 2.7.1 (the cu128 wheel), torchaudio 2.7.1, librosa 0.11.0,
soundfile 0.14.0, pyloudnorm 0.2.0, demucs 4.0.1, transformers 5.13.0.

```bash
uv venv -p 3.13 /tmp/sf/venv
uv pip install -p /tmp/sf/venv/bin/python \
  --index-url https://download.pytorch.org/whl/cu128 \
  --extra-index-url https://pypi.org/simple \
  torch==2.7.1 torchaudio==2.7.1 librosa==0.11.0 soundfile==0.14.0 \
  pyloudnorm==0.2.0 demucs==4.0.1 transformers==5.13.0

# Stem Fission's reference code, pinned
git clone https://github.com/facebookresearch/stem-fission.git /tmp/sf/stem-fission
git -C /tmp/sf/stem-fission checkout 68b464ecb92f6d6b60747e52a46279b77e401db5

# v1-Small weights (1.8 GB), fetched by hand since torchcodec is not installed
mkdir -p /tmp/sf/weights
for f in stem-fission-v1-Small-encoder-da2aaa09.pt \
         stem-fission-v1-Small-separator-967e9642.pt; do
  curl -sL -o "/tmp/sf/weights/$f" "https://huggingface.co/facebook/stem-fission/resolve/main/$f"
done
```

The weights are verified by `torch.hub.load_state_dict_from_url(check_hash=True)`
through the filename hash (`da2aaa09…`, `967e9642…`).

Point the script at the checkout and weights with `STEM_FISSION_SRC` and
`STEM_FISSION_WEIGHTS` if they are not at `/tmp/sf/stem-fission` and
`/tmp/sf/weights`.

```bash
STEM_FISSION_SRC=/tmp/sf/stem-fission \
STEM_FISSION_WEIGHTS=/tmp/sf/weights \
  /tmp/sf/venv/bin/python tools/stem-fission/run_model.py demucs --clips a.ogg b.ogg --with-clap
STEM_FISSION_SRC=/tmp/sf/stem-fission \
STEM_FISSION_WEIGHTS=/tmp/sf/weights \
  /tmp/sf/venv/bin/python tools/stem-fission/run_model.py stem-fission --clips a.ogg b.ogg
```

`--clips` takes audio files; each is decoded with ffmpeg to stereo float32 at
44.1 kHz and cut to `ANALYZE_SECONDS` (40 s), the same window the analyzer
separates. One JSON line per clip on stdout, plus one per model load with the
resident VRAM.

## Measurements (2026-12-30, RTX 2050 4 GB, driver 580, CUDA 13)

One 40 s window from the librosa sample set, real weights, warm model. Demucs
was timed with CLAP already loaded (589 MiB); Stem Fission runs out of memory
while CLAP is loaded on this 4 GB card, so its figures are without CLAP.

| Model | Resident after load (no CLAP) | Peak VRAM | Separate 40 s | vs Demucs |
| --- | --- | --- | --- | --- |
| `htdemucs` | — | 1,142 MiB with CLAP loaded | 2.7 s | 1× |
| `v1-Small` | 849 MiB | 2,976 MiB without CLAP | 19–20 s | ~7× slower |

With CLAP loaded first, `v1-Small` fails on this 4 GB card: 589 + 1,439 MiB
resident, then `torch.OutOfMemoryError` trying to allocate 402 MiB in the
separator (`3.41 GiB` in use of `3.68 GiB`).

`v1-Small` returns correct-length stems and agrees with Demucs on the vocal gate
across the eight librosa clips (Let's Go Fishin': head 18.7 s both, tail 12.8 s
both; instrumentals 0 s both; solo trumpet 0 s both, -78 dB vs -44 dB stem
level). One clip differs: the Hungarian Dance string orchestra has 2.9 s of
"head vocal" under Demucs and 0 s under Stem Fission. Both also gave -2.1 dB
vs -2.0 dB vocal level on Let's Go Fishin', the same as the issue measured.

## Verdict for #2906

- **Speed:** ~7× slower than Demucs on a GPU (20 s vs 2.7 s per 40 s window).
  A Stem Beats render separates two windows, so about 40 s instead of 5.5 s —
  inside the 115 s `STEM_BEATS_FULL_RENDER_SEC` budget, but a library vocal
  backfill is ~7× slower again.
- **Memory:** `v1-Small` needs ~3.0 GB VRAM on its own (the README's 4 GB is at
  bf16 + patch peaks) and does not run beside CLAP on a 4 GB card. On a 8 GB
  card it should fit; not tested.
- **Torch 2.7.1 + transformers 5.13:** Stem Fission runs on torch 2.7.1 with
  torchaudio 2.7.1 and no torchcodec once `stem_fission` is imported from
  source. One incompatibility: `transformers` loads CLAP under a meta-device
  context that patches `torch.linspace`, and torch caches that patched function
  in `torch.utils._device._device_constructors`. Afterwards Stem Fission's
  `with audio.device:` context misses `linspace`, which stays on CPU and fails
  with `Expected all tensors to be on the same device`. `run_model.py` clears
  that cache after the CLAP load; a worker change would need the same.
- **Calibration:** the vocal floors (head 0.15, tail 0.06) were tuned to
  Demucs bleed and the sample here is eight short clips. The next step in the
  issue (49-track set from #2237, listening to disagreements) has not been done;
  until it has, nothing should change in the worker and Demucs stays the only
  model.

## Licence

Stem Fission code and weights are MIT (weights' audio encoders derived from
PupuM2D, also MIT). Not added to `CREDITS.md` until/unless it ships.

## Not run here

- A listening test of the disagreements, and the 49-track Internet Archive set
  from #2237: labels there come from metadata, and nobody has heard the stems.
- Any card larger than this 4 GB one: VRAM and speed on 8 GB+ were not measured.
- `v1-Large` (7 GB VRAM, ~40× slower than Small per upstream).
