"""Export a numerical pulse-ranking model from a prepared training-only NPZ."""
import argparse
import json
from pathlib import Path

from sklearn.ensemble import HistGradientBoostingClassifier


def export(model):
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
    return {"version": "librosa-pulse-shadow-v1", "features": int(model.n_features_in_),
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
