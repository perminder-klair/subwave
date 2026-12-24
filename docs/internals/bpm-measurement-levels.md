# BPM measurement levels

| Level | Measurements | Status |
| --- | --- | --- |
| Basic Librosa | Track only, using the original Librosa opening-window measurement for the catalogue BPM | Fallback for new and existing recordings |
| Full Librosa | Independent Head, Track and Tail measurements using the improved Librosa analysis | Current scan and tagging path |
| Hybrid | Librosa measurements combined with Beat This evidence | Reserved for future work; existing research remains separate |

Head and Tail describe the opening and ending windows. Track is the catalogue tempo. A missing Head or Tail does not invalidate a qualified Track. When Full Librosa cannot qualify Track during fresh tagging or an existing-library upgrade, the original Basic Librosa measurement is the first fallback. Its source remains recorded as `legacy-head`.

If Basic Librosa also has no reading, an existing qualified Track is retained. When no Track exists, the valid catalogue BPM is retained as a labelled `catalogue` baseline. These baselines remain eligible for explicit remeasurement. Batch undo restores the previous readings and source.

These names describe measurement levels. They do not introduce a user setting or enable Hybrid selection. Beat This remains opt-in.

Fresh tagging can use a labelled estimate if neither measurement succeeds. The last resort is a nominal 120 BPM. Existing recordings with no usable reading or valid baseline stay unavailable. No Suitable Beat lists these cases. Advanced remeasurement can retry them.

Fallback previews retain their source through approval. Incomplete remeasurement preserves unrelated pending suggestions. Undo restores the previous readings and source.
