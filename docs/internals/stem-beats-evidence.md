# Stem Beats closing evidence

Policy 3 timing remains the readiness contract. Fresh cue preparation may add
`outgoingEvidence` to the same JSON. The worker uses the waveform already
decoded for fitting. No second decode or fit is requested for this evidence.
The controller validates timing first and validates the optional block
independently. Old workers can return timing alone. Old readers ignore the
block and older writers may remove it when rewriting a row.

Version 1 uses `mono-k-3s-v1`. Continuous K weighting is applied to a float64
copy of the 22,050 Hz mono signal. Three-second trailing windows end at sample
66,150 and every 11,025 samples thereafter. Levels and differences are integer
tenths of the mono proxy, with a floor of −1000. This is distinct from the
channel-preserving historical loudness series. It does not establish audible
percussion or transition suitability.

Each outgoing entry binds its ordered index and complete timing identity to
its origin. E is the existing phrase end. L is the last grid beat at or before
E. F is the fitted rhythmic endpoint of a natural-finish candidate only.
Ordinary cues have no separate F. The latest completed point must be less than
half a second old and have eight preceding points. A usable probe stores its
clock index, level, signed four-second change, ordered maximum drop and floor
contact. Tail decline uses complete windows starting at or after F and ending
at or before E, with at least two points. Missing anchors, bounds, history,
short intervals and unavailable measurements have explicit reasons.

The source fingerprint and duration bind the worker block to the verified grid.
The controller adds and checks the grid revision when storing or reading it.
Raw indices are remapped after timing validation filters rejected cues.
Duplicates, changed timing, incompatible versions and invalid blocks are
ignored. Evidence never makes a cue ready, changes a phrase end or affects
planning. A feature failure leaves timing and a trustworthy F intact.

A valid cache hit does not run cue fitting or level measurement. Existing
source verification remains in place. There is no automatic legacy backfill.
The extra work on fresh fits is one full-source K-weighted pass and compact
reductions for the outgoing cues. Temporary arrays are released after
reduction. Runtime and memory depend on source length and the analyzer host.
