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

A cache read returns timing immediately. The required pair path does not
request enrichment. Fresh fits add one full-source K-weighted pass and compact
reductions for the outgoing cues. Temporary arrays are released after
reduction. Runtime and memory depend on source length and the analyzer host.

After the normal queued grid/cue pass and any enabled Hybrid pass report idle,
the existing watcher may enrich one visible track, first upcoming then current.
It requires whole-track grids and stem mixes, a next occurrence, a current
policy 3 row with usable outgoing cues and no current evidence. It respects
programme and track pause, quiet/background pause, tagger, bulk, BPM review,
backfill, active render, served-source restrictions, refresh flags, the
15-minute/128 MiB limits and analyzer occupancy or required-grid priority.
The queue and these gates are checked again before dispatch and persistence.
At least 90 seconds of finite airtime after crossfade is required. This is an
admission screen, not a guarantee of idle time. There is no production host
pressure probe in the watcher.

The negotiated outgoing-only facet replays the same fit and retains closing
energy from the same decode. Its origin describes the replay, not proven
historical provenance. The complete ordered usable outgoing list must match
the stored timing. No incoming data is replaced. A short SQLite claim
coordinates controllers sharing a library; an evidence-only conditional update
checks the original row, grid, source and ownership. Claims expire after 60
seconds on crash or uncertain release. Separate libraries do not share claims.

All phases share a 10-second caller deadline. Transient failures cool down
the attempted snapshot for at least 30 minutes. Stable mismatches and
unavailable evidence are suppressed for 24 hours, with bounded in-memory
state; a changed snapshot can be reconsidered. A confirmed
decode failure cools down only that recording, even if the queue moved. Partial
PCM is never used. A transport timeout or error with unknown release stops
further optional dispatch and retains the claim until expiry. A local child
exit proves retirement of that child. A sidecar must acknowledge completion
of the exact request on the admitting server process. Status checks are
single-flight and at least 30 seconds apart. A different replica or boot ID
cannot prove release, so loss of the admitting process can leave enrichment
quarantined for the controller lifetime. Explicit pre-admission rejection
does not quarantine. Required jobs may still encounter contention after
admission. No playback deadline is extended and no library sweep is performed.

Required selected-pair work reserves the next available analyzer turn while
waiting within its original deadline. Each waiter releases its own reservation
on cancellation or completion. The wait rechecks adjacency and the saved row,
including for tail repair. Ordinary queued work defers on slot contention
without recording a track failure or imposing a cooldown. An admitted
enrichment may finish its current request, but its write is discarded if
required work or a closed gate makes it stale.
