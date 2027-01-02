# BPM measurement levels

| Level | Measurements | Status |
| --- | --- | --- |
| Basic Librosa | Track only, using the original Librosa opening-window measurement for the catalogue BPM | Fallback for new and existing recordings |
| Full Librosa | Independent Head, Track and Tail measurements using the improved Librosa analysis | Current scan and tagging path |
| Hybrid | Librosa measurements combined with Beat This evidence | Checks a Basic Track reading against a ready Beat This grid and suggests a change. Saves unasked only on an opt-in |

Head and Tail describe the opening and ending windows. Track is the catalogue tempo. A missing Head or Tail does not invalidate a qualified Track. When Full Librosa cannot qualify Track during fresh tagging or an existing-library upgrade, the original Basic Librosa measurement is the first fallback. Its source remains recorded as `legacy-head`.

If Basic Librosa also has no reading, an existing qualified Track is retained. When no Track exists, the valid catalogue BPM is retained as a labelled `catalogue` baseline. These baselines remain eligible for explicit remeasurement. Batch undo restores the previous readings and source.

These names describe measurement levels. Hybrid needs Beat Grids on, and both of its automatic saves are off by default ([Hybrid BPM](music.md#hybrid-bpm-checking-a-basic-reading-against-the-beat-grid)).

Fresh tagging can use a labelled estimate if neither measurement succeeds. Without usable evidence, fresh tagging leaves both BPM fields empty. A comparison failure still saves normal analysis such as key and intro, leaving BPM eligible for a later pass. Existing recordings with no usable reading or valid baseline stay unavailable. No Suitable Beat lists these cases. Advanced remeasurement can retry them.

Fallback previews retain their source through approval. Incomplete remeasurement preserves unrelated pending suggestions. Undo restores the previous readings and source.

Operator scans take undo priority over pick-time work. A restored recording is skipped by the queue until its saved state changes or the operator scans it again. Listening decisions, evidence and undo data follow adopted recording IDs.
