# BPM acoustic shadow

The experimental scorer runs only during Suspect BPM previews when the controller has `BPM_ACOUSTIC_SHADOW=true`. It is off by default. It never changes the proposed BPM, eligibility, review reason, apply or undo behaviour.

The Track pass shares its mel spectrogram with the onset band calculation. The worker returns bounded, compressed onset bands to the controller. Once the controller has made its normal proposal, a second worker request scores candidate pulses from those bands without fetching or decoding the audio again. The bands are transient and are never saved in the review row.

The preview stores the diagnostic result in `acousticShadow`. The review API exposes `shadowStatus`, `shadowVersion`, `shadowMargin`, `shadowTrack`, `shadowHead` and `shadowTail`. The preview job reports scored, switched and failed counts. A failed shadow score leaves the ordinary proposal intact. Older analyzers can return no evidence, which is reported as unavailable.

For a local Compose run, add the following to an untracked Compose override and rebuild the controller and analyzer from this worktree.

```yaml
services:
  controller:
    environment:
      BPM_ACOUSTIC_SHADOW: "true"
```

The model is trained on the artist-grouped training portion of the owner's fresh Rekordbox comparison. It ranks pulse ratios using three onset bands, the proposed and stored tempos, measured edges, accents and Track support. The score margin is a model score difference and has no calibrated probability interpretation. The edge rescaling is exploratory and may obscure genuine local tempo changes.

The numerical model is stored as JSON. `controller/scripts/train_bpm_pulse_model.py` exports it from a training-only NPZ containing `X` and `y`. The private comparison data and feature extraction scripts remain outside the repository. Keep the model and its provenance local until the owner approves sharing it.

The model and its thresholds need additional independent validation before any shadow result can affect a proposal. No manual review is promoted by this experiment.
