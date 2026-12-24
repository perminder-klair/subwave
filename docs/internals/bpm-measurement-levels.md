# BPM measurement levels

| Level | Measurements | Status |
| --- | --- | --- |
| Basic Librosa | Track only, using the original Librosa opening-window measurement for the catalogue BPM | Legacy measurement and fresh-tagging fallback |
| Full Librosa | Independent Head, Track and Tail measurements using the improved Librosa analysis | Current scan and tagging path |
| Hybrid | Librosa measurements combined with Beat This evidence | Reserved for future work; existing research remains separate |

Head and Tail describe the opening and ending windows. Track is the catalogue tempo. A missing Head or Tail does not invalidate a qualified Track. When Full Librosa cannot qualify Track during fresh tagging or an existing-library upgrade, the original Basic Librosa measurement is the first fallback. Its source remains recorded as `legacy-head`.

Existing deferred and unavailable results are eligible for the next upgrade scan. If Basic Librosa also has no reading, an existing qualified Track is retained. When no Track exists, the valid catalogue BPM is retained as a labelled `catalogue` baseline. These baselines remain eligible for explicit remeasurement. Batch undo restores the previous readings and source.

These names describe measurement levels. They do not introduce a user setting or enable Hybrid selection. Beat This remains opt-in.

## Station handover, 24 December 2026

The controller checkout now evaluates Basic Librosa even when a positive stored BPM falls outside 30–300. A valid fallback can be previewed and approved with its source intact. An upgrade can consume a matching fallback preview. Other pending suggestions survive incomplete remeasurement. Incomplete sources remain retryable. The existing scan policy already revisits unavailable rows with a missing Track.

All 35 focused BPM review tests and the controller typecheck passed. The running station still uses the previous build. After the scan finishes, rebuild the controller and repeat Scan & Upgrade BPM to check the remaining unavailable recordings. A valid Basic result for every recording is unconfirmed.
