# BPM acoustic refinement

Suspect BPM previews score librosa proposals against alternative pulse ratios. Existing manual decisions and protected grids retain their existing handling. The preview does not write catalogue values. Apply, individual review and undo remain explicit actions.

The Track pass shares its mel spectrogram with the onset band calculation. The worker returns bounded, compressed onset bands to the controller. A second request scores candidate pulses without fetching or decoding the audio again. The bands are transient and are never saved in the review row. If evidence or scoring is unavailable, the ordinary proposal is retained.

A sufficiently strong score improvement can change Track and rescale a corroborating Head or Tail subdivision while preserving local drift. Unrelated edges are retained. The score margin is a model score difference and has no calibrated probability interpretation. Genuine tempo changes can still be missed.

The numerical model was trained on an artist-grouped training portion of a Rekordbox comparison. It uses onset bands, proposed and stored tempos, measured edges, accents and Track support. The independent comparison was frozen before its Rekordbox export was received. Within 2% on duration-aligned pairs, Track agreement rose from 406/489 to 421/489, Head from 343/400 to 350/400, and Tail from 349/486 to 354/486. No previously agreeing paired readings were lost. Only 16 switched tracks passed duration alignment, so broader validation remains useful.

The preview exposes the refinement version, previous Track proposal and score margin. Job counters report scored, refined and failed scores. The trainer in `controller/scripts/train_bpm_pulse_model.py` exports the numerical model from training-only `X` and `y` arrays in an NPZ. Private audio and reference data are not included. Its header records what is known of the shipped model's provenance (the scikit-learn version that trained it was not recorded) and how to retrain.

## Station preview trial

A proposal awaiting review can qualify for bulk Apply when the leading pulse has a sufficient gap over the runner-up and passes the competing-tempo checks in `reviewTrack`. Its displayed margin measures that gap. Existing Head and Tail measurements are retained. A missing Head can use a measured opening distinct from the new Track and its common subdivisions. A missing Tail still falls back to the existing outro or Track. A vote to keep the stored Track does not remove the review.

For proposals already eligible before scoring, the analyzer checks the last 20 seconds of the musical exit against a longer or preceding window. It reuses the decoded recording. A strong onset peak supporting the previous estimate or its half blocks replacement. Stale placements and nonstandard window lengths skip this step.

These additional rules were explored on known examples. Validate them on independent recordings before wider deployment. Rebuild both the analyzer and controller and run a new preview to use them. Rebuilding alone leaves existing previews and catalogue readings intact.

## Library upgrades

Suspect BPM's Scan & upgrade measures outdated recordings, saves eligible
readings and queues uncertain readings for listening. Re-measure includes
current recordings. Scan history supports undo of the latest batch while
its saved values still match. Individual listening decisions remain protected.

Library analysis uses the same measurement path by default when Librosa V2
is enabled. A Head analysis triggers it; other facet-only passes leave BPMs
alone. Setting `ANALYZE_LIBROSA_TEMPO_V2=0` retains the legacy analysis path.
The latest automatic rules still need independent sample validation.
The ordinary Library pass can still use a capped download. Complete BPM
measurement requests the full recording when no complete staged file exists.
