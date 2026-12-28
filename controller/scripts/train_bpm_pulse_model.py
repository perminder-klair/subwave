"""Export a numerical pulse-ranking model from a prepared training-only NPZ.

Provenance of the shipped model (`bpm_pulse_model.json`, "librosa-pulse-v1",
111 features, 120 trees), as far as the repository can tell it:

- What it does: `bpm_pulse.score_pulse` ranks alternative metrical pulses
  (`FACTORS`) for an eligible Suspect BPM proposal. The runtime is pure Python
  (`model_score` walks the exported trees); scikit-learn is never installed in
  the analyzer image and is needed only here, offline.
- Data: one row per (track, candidate pulse), built with `bpm_pulse.score_pulse`'s
  own feature vector (6 context values, 9 Head/Tail/stored edge values, 48
  band coherences and autocorrelations from `pulse_features`, and those 48 less
  the base candidate's). `y` is 1 for the candidate the reference tempo agreed
  with. The rows come from the artist-grouped training portion (800 of 1,000
  tracks) of the contributor's Rekordbox comparison on their own library
  (PR #2618 and `docs/internals/bpm-acoustic-refinement.md`). Neither the audio,
  the Rekordbox export nor the NPZ is in the repository, so the shipped model
  cannot be rebuilt from it; the exact label rule lives with that data too.
- scikit-learn version: NOT recorded for the shipped model. `export()` reads
  private `HistGradientBoostingClassifier` internals (`_predictors`, the
  predictor `nodes` record fields, `_baseline_prediction`), which scikit-learn
  may change in any release, so it fails loudly below on a version whose
  internals differ, and every model it writes from now on carries the version
  that trained it (`trainedWith`). Pin that version when retraining.

To retrain: build an NPZ with arrays `X` (n x 111, float, in exactly the
feature order `score_pulse` assembles) and `y` (n, 0/1) from training data
only, keeping each artist's tracks on one side of any held-out split, then

    pip install "scikit-learn==<version>" numpy
    python controller/scripts/train_bpm_pulse_model.py train.npz controller/scripts/bpm_pulse_model.json

and bump `VERSION` in `bpm_pulse.py` (and the "version" written here) when
the features or labels change meaning. Re-run `bpm_pulse_test.py` and compare
the held-out agreement before shipping a new model.
"""
import argparse
import json
from pathlib import Path

import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier


def export(model):
    if not hasattr(model, "_predictors") or not hasattr(model, "_baseline_prediction"):
        raise RuntimeError(f"scikit-learn {sklearn.__version__} lacks the internals this exporter reads")
    trees = []
    for iteration in model._predictors:
        nodes = iteration[0].nodes
        tree = []
        for n in nodes:
            if n["is_categorical"]:
                raise ValueError("Categorical splits are unsupported")
            tree.append([float(n["value"]), int(n["feature_idx"]), float(n["num_threshold"]),
                         int(n["left"]), int(n["right"]), bool(n["is_leaf"]), bool(n["missing_go_to_left"])])
        trees.append(tree)
    return {"version": "librosa-pulse-v1", "trainedWith": f"scikit-learn {sklearn.__version__}",
            "features": int(model.n_features_in_),
            "baseline": float(model._baseline_prediction[0, 0]), "trees": trees}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("training_npz", help="Training-only arrays X and y")
    parser.add_argument("output")
    args = parser.parse_args()
    import numpy as np
    with np.load(args.training_npz, allow_pickle=False) as data:
        model = HistGradientBoostingClassifier(max_iter=120, max_leaf_nodes=5, min_samples_leaf=40,
                                               l2_regularization=5, random_state=7).fit(data["X"], data["y"])
    Path(args.output).write_text(json.dumps(export(model), separators=(",", ":")))
