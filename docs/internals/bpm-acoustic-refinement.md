# BPM acoustic refinement

Suspect BPM previews score already-eligible librosa proposals against alternative pulse ratios. Existing manual decisions and protected grids retain their existing handling. The preview does not write catalogue values. Apply, individual review and undo remain explicit actions.

The Track pass shares its mel spectrogram with the onset band calculation. The worker returns bounded, compressed onset bands to the controller. A second request scores candidate pulses without fetching or decoding the audio again. The bands are transient and are never saved in the review row. If evidence or scoring is unavailable, the ordinary proposal is retained.

A sufficiently strong score improvement can change Track and rescale a corroborating Head or Tail subdivision while preserving local drift. Unrelated edges are retained. The score margin is a model score difference and has no calibrated probability interpretation. Genuine tempo changes can still be missed.

The numerical model was trained on an artist-grouped training portion of a Rekordbox comparison. It uses onset bands, proposed and stored tempos, measured edges, accents and Track support. The independent comparison was frozen before its Rekordbox export was received. Within 2% on duration-aligned pairs, Track agreement rose from 406/489 to 421/489, Head from 343/400 to 350/400, and Tail from 349/486 to 354/486. No previously agreeing paired readings were lost. Only 16 switched tracks passed duration alignment, so broader validation remains useful.

The preview exposes the refinement version, previous Track proposal and score margin. Job counters report scored, refined and failed scores. The trainer in `controller/scripts/train_bpm_pulse_model.py` exports the numerical model from training-only `X` and `y` arrays in an NPZ. Private audio and reference data are not included. Its header records what is known of the shipped model's provenance (the scikit-learn version that trained it was not recorded) and how to retrain.
