# Stem-aware transitions — research & design

*Research notes, July 2026. The saved stem cache and this first blend have since been replaced by Stem mixes (#2661, `internals/broadcast.md`). Status then: **Options A and B implemented.** A =
vocal-aware transitions (tail vocal ranges, sung-ending exit shaping,
chop-over-voice veto, never-talk-over-a-singer link gating). B = pair-aware
drain scheduling (`transitions.pairDrain`, the #749 fix), the stem cache
(`audio.stemCache`), and pre-rendered stem-blend seams
(`transitions.stemBlends`, v1 "beat carry" preset). This doc captures how
commercial real-time stem-separation DJ software works under the hood, what
SUB/WAVE has that maps onto it, and the design that was built.*

---

> **Update, December 2026 (#2661):** the v1 "beat carry" render, the stems it
> read from the cache and pick-time stems were removed. Stem mixes now separate
> two short windows per pair and render a tempo-matched Stem Blend; see
> `docs/internals/broadcast.md`, Stem mixes. What follows is the original record.

## TL;DR

**The commercial state of the art is real-time AI stem separation.** Leading
DJ apps split any song into vocals / drums / instruments on the fly and build
their mixing features on top: per-stem faders and EQ, instant
acapella/instrumental, and stem-aware automatic transitions. The hard
engineering — a compressed neural net running with near-zero latency on a
phone's neural accelerator — exists only because a human DJ can scratch or
seek anywhere at any moment.

**SUB/WAVE doesn't need the hard part.** A radio station knows its next track
minutes in advance and transitions happen at one known window, so separation
can run *offline, on just the transition windows*, on CPU, with a bigger and
better model than a phone can afford. Roughly half the required stack already
exists in this repo: Demucs ships in the heavy analyzer image, and DJ-mode
transitions already do ending analysis, beat/bar grids, BPM/key compatibility,
and six live transition effects. The missing piece was keeping the stems (Demucs
ran and then discarded everything except vocal-activity timestamps) and
a playback path for a pre-rendered blend; Option B built both.

**Sequence:** [Option A](#option-a--vocal-aware-transitions-shipped)
(vocal-aware crossfades + talk-over gating — small, reuses every existing pipe)
→ [Option B](#option-b--pre-rendered-stem-transitions-the-flagship) (pre-rendered
stem transitions — the flagship). Options C/D are documented as rejected.

---

## Part 1 — How the commercial apps do it, layer by layer

Real-time stem mixing isn't one model — it's a four-layer stack. Worth
separating because SUB/WAVE already has equivalents for two of the layers.

### Layer 1: Source separation

Splits any track into three-to-four stems — vocals, drums, bass,
instruments/harmonic — in real time, with no pre-processing or special
encoding (earlier approaches needed specially-mastered multi-track files).
The first generation shipped ports of open-source research models (Spleeter
lineage); current versions license proprietary separation models compressed
hard enough to run on phones — the vendors themselves describe fitting
high-resolution audio separation on-device in real time as the core technical
challenge. Separation quality typically auto-scales in tiers by device
hardware: recent neural-accelerator chips get the full model, older ones a
smaller variant.

### Layer 2: On-device inference optimization

Where most of the commercial engineering goes — and the layer a radio station
can skip entirely. Sample-accurate seeking and scratching means separation
must be computable at any playhead position instantly, so the models are
compiled for the phone's CPU + GPU + neural accelerator with near-zero
claimed latency.

### Layer 3: Musical analysis

- **Dynamic beat grids** that follow tempo fluctuations and interruptions, so
  stems from two decks stay aligned even on non-quantized music.
- Key detection, and time-stretch beat-matching that holds the playing
  track's BPM when the incoming tempo is close.

### Layer 4: Transition intelligence

- **Auto-mix transition-point selection** trained on recordings of human DJs:
  the best intro/outro points, fade durations, and live EQ moves.
- **Stem-aware transition presets** — automation curves binding stem gains +
  filters + effects to crossfader position; e.g. a "harmonic sustain" style
  preset holds the outgoing track's harmonic stem while the incoming track's
  beat takes over. These presets run automatically in auto-mix mode — exactly
  the hands-off radio scenario.

The product features all fall out of these layers: per-stem faders/EQ, instant
acapella/instrumental extraction, per-stem colored waveforms recomputed live,
and vocal-clash-free automatic transitions.

---

## Part 2 — What SUB/WAVE had before this work

Mapped from the codebase as of July 2026, before Options A and B were built. It
is the ground the options below are argued from, not a description of the code
today; [`internals/broadcast.md`](internals/broadcast.md) is that.

### Separation already ships (but discards its output)

- `subwave-analyzer-heavy` bakes **Demucs `htdemucs`** (`WITH_DEMUCS=1`,
  `demucs==4.0.1`, CPU torch 2.6.0) — see `docker/Dockerfile.analyzer`.
- `controller/scripts/analyze_worker.py` → `VocalActivityDetector`: runs the
  **full 4-stem separation**, keeps only the vocals stem's RMS envelope as
  `vocal_ranges` timestamps, and **discards the drums/bass/other audio
  entirely**. It also only sees the first `ANALYZE_SECONDS` (default 40s) of
  each track — the outro window (last 20s, decoded separately for
  `analyze_outro`) never gets a vocals pass.
- No stem audio is cached anywhere; `state/analyze-tmp/<id>.audio` is deleted
  after each track.

### Layer 3/4 equivalents largely exist

- Per-track BPM, key (Camelot compat math in `controller/src/music/mix.ts`:
  `bpmCompat`, `keyCompat`, `mixCompat`), beat/bar grids (`beats_json`,
  `bars_json`), LUFS normalization (`gainForLoudness`, −14 LUFS target).
- **Ending-aware exit canvas** — the Layer-4 transition-intelligence analog: `outro_json`
  (fade-vs-cold, tail LUFS/tempo/bars) → `endingCrossSecondsFor` stamps each
  DJ-mode track's own crossfade seconds (`queue.applyMixTransition`,
  `controller/src/broadcast/queue.ts`).
- **Six transition effects** — the stem-preset analog, minus stems:
  washout / loop (exit-side) and sweep / dissolve / blend / chop (entry-side),
  synthesized live per-frame inside `dj_transition` (`liquidsoap/radio.liq`),
  driven by per-track `annotate` flags (`liq_washout`, `liq_sweep`, …) built in
  `subsonic.getAnnotatedUri`. The DJ agent proposes the effect; `effectAllowedFor`
  disposes.
- **Liquidsoap 2.4.5** supports per-track cross duration (`liq_cross_duration`,
  already used on every track) and cue points (`liq_cue_out` already used for
  the length cap; `liq_cue_in` is currently unused). Both are applied at
  request resolution on 2.4.x, see the resolved design points below.

### Constraints to design within

- Analyzer runs on the **CPU by default**. A CUDA flavour
  (`subwave-analyzer-cuda`, `docker-compose.analyzer-gpu.yml`, and the AIO's
  CUDA builds; `docs/internals/infrastructure.md`) runs Demucs and CLAP on an
  NVIDIA GPU. Each worker is **single-request-at-a-time** (`StdioWorker` lock in
  `docker/analyzer/server.py`), and a sidecar pool holds `ANALYZE_CONCURRENCY`
  of them (1 by default, at most 8). 120s per-request budget
  (`ANALYZE_REQUEST_TIMEOUT_MS`), 6 GB memory cap, heavy image is amd64-only.
  *(Updated since the July 2026 notes, which predate the CUDA build.)*
- No scheduled background analysis — passes run via `npm run tag`,
  `npm run analyze`, or admin buttons, single-flight via pidfile lock.
- **The #749 problem** (`queue.ts`, `applyMixTransition` step 1): a *pair-sized*
  crossfade can't be stamped at annotate time because `liq_cross_duration`
  governs the stamped track's own end and the successor is unknown when the
  track is annotated. `crossSecondsFor` (the pair-adaptive blend) is computed
  but deliberately never applied. Any stem-transition design must solve this —
  Option B does, structurally.

---

## Part 3 — Options, ranked

### Option A — Vocal-aware transitions (SHIPPED)

Extends vocal detection to the **outro window**: the tail is already downloaded
and decoded for `analyze_outro`; the existing Demucs pass runs on it too
(~+50% separation time per track, heavy tier only). Tail vocal ranges are
stored inside `outro_json` (`outro.vocalRanges`, absolute ms, `[]` = measured
instrumental tail). As implemented:

1. **Sung-ending exit shaping** — `mixAnalysisFor` derives `Analysis.vocalTail`
   (any tail vocal span overlapping the measured wind-down); a sung fade pulls
   `endingCrossSecondsFor`'s canvas to its 8s floor instead of riding the full
   wind-down under the next track.
2. **Chop-over-voice veto** — `effectAllowedFor` vetoes the chop effect over a
   sung ending (stuttering a voice mid-word), alongside the existing
   chop-over-fade veto.
3. **Never talk over a singer** — `enforceIntroBudget` drops a DJ link outright
   when the incoming track's *measured* first vocal entry is under 2.5s (the
   old lenient guard existed only because the energy heuristic is noise down
   there); `introBudgetPhrase` tells the model to skip the line up front. The
   pool-picker candidate projection also gained the `instrumental` hint the
   agent path already had.
4. **Backfill** — `needsVocalIds` widens to head-analysed/tail-missing tracks,
   gated on the backend's `tail_vocal` capability flag (a stale analyzer image
   never causes churn). No ANALYSIS_VERSION bump.

Note the pair-level piece stays constrained by #749 (a pair-sized crossfade
can't be stamped at annotate time): vocal awareness enters via track-intrinsic
shaping, effect vetoes, and pick steering. Option B dissolves that constraint
properly.

### Option B — Pre-rendered stem transitions (the flagship)

When the DJ agent picks track B while A is still playing (minutes of lookahead),
kick off a render job on the analyzer:

1. **Get window stems** for A's tail (~30s) and B's head (~30s) — from the
   [stem cache](#the-stem-cache-analyzer-change) when present; on a miss,
   fetch the window (the byte-capped ranged download machinery exists —
   `downloadCapped` / worker `fetch_audio`) and separate it on the spot.
2. **Separate** any uncached window with Demucs 4-stem. ~60s of audio on CPU is
   roughly real-time-comparable with `htdemucs` — inside the 120s budget, and
   the lookahead absorbs it; with warm cache this step is skipped entirely and
   the job is a fast mix. (New worker op, reusing the already-loaded model
   from `VocalActivityDetector`; better: a single `transition-render` op that
   does separate + align + mix server-side and returns a WAV path on the shared
   volume, so no stem audio ever crosses a boundary.)
3. **Align** using the stored beat/bar grids. Gate on `bpmCompat` — only
   stem-mix when tempos are within a few percent or a clean half/double.
   (Rubberband micro-stretch is a later enhancement, not a prerequisite.)
4. **Render a blend** from a preset — e.g. *harmonic sustain* (hold A's "other"
   stem while B's drums enter), *beat carry* (A's drums loop under B's intro),
   *acapella out* (A's vocal rides alone over B's intro) — normalize to
   −14 LUFS, small overlap fades at the seams, write one WAV.
5. **Queue** through the existing single-writer (`queue.push` →
   `drainToLiquidsoap`): A with `liq_cue_out` at the blend start, the rendered
   clip as its own queue item, B with `liq_cue_in` past the pre-mixed head,
   near-zero `liq_cross_duration` at the clip seams. The clip must not fire
   now-playing as its own track (annotate it to carry B's metadata, or suppress
   and let B's cue-in metadata land).

Why this shape is right:

- **Skips Layer 2 entirely** — no real-time model, no latency
  engineering, and the model can be *better* than a phone's: current
  open-source SOTA (BS-RoFormer / Mel-Band RoFormer, ~11–12 dB vocal SDR vs
  htdemucs' ~9) is available via ZFTurbo's MSST repo as a future quality tier.
- **Structurally solves #749** — the render job runs after *both* tracks are
  known, so the pair-sized transition becomes a file and the
  annotate-time-successor-unknown problem disappears.
- **Degrades the house way** — any render failure/timeout falls back to the
  normal `dj_transition` path, exactly like TTS falls back to Piper. Gate on
  the heavy analyzer's capability flag + DJ mode + an admin toggle (the
  `archive_enabled` opt-in pattern).

Design points as RESOLVED in the implementation:

- `liq_cue_in` needed **no radio.liq change** — Liquidsoap 2.4.x reads both
  cue labels natively from `annotate:` at request resolution (an earlier
  draft of this doc wrongly assumed a `cue_cut` edit was required).
- Rendered *clips* are single-use seam artifacts — not cached; swept after
  an hour like TTS WAVs (`broadcast/stem-blend.ts cleanupOldClips`).
- Preset selection is v1-deterministic (data-gated "beat carry" only); the
  agent-proposed `transition:`-style choice is a future increment.
- The enabling architecture is the **pair-aware drain** (`transitions.pairDrain`,
  `broadcast/drain-policy.ts`): picks are held unsent until their successor
  is known (deadline-picked ~120s before the on-air track's effective end,
  hard fallback at ~45s), which is also what finally applies the pair-sized
  `crossSecondsFor` — closing #749 for every DJ-mode seam, blended or not.

### Stem-seam validation

The worker's `blendStartSec` is the actual clip start. The controller's
`outCueSec` is the outgoing playback cut, one 0.3-second overlap later;
the incoming cue is one overlap before the worker's hand-off point.
Queue recovery migrates the former `stemBlend.blendStartSec` field to
`outCueSec` without changing its persisted value.

The cue correction (#1775) depends on the mixer's buffer-sizing fix (#1774).
Without that mixer fix,
station crossfades of 0 or 0.1 seconds can shorten a clip seam below its
0.3-second stamp, so compensating for 0.3 seconds still leaves a stutter.

`bash scripts/stem-seam-test.sh` renders synthetic tracks and a synthetic
clip through the production annotation writers (cues applied at request
resolution, as on air), `dj_transition` and `cross` wiring. It lifts mixer code directly from `liquidsoap/radio.liq`
and checks 0, 0.1 and the mixer default, including an ordinary predecessor
whose duration stamp can affect a broken mixer's buffers. It checks both
buffer sizes and beat intervals.

`cross` buffers whole frames (20ms on 2.4.5), so a seam stamped 0.3s can
overlap by 0.28s, and by how much depends on where the track's end falls
in a frame. With cues that assume exactly 0.3s, each clip seam was off by
up to one frame: one ~20ms beat interval at each seam, heard as a flam
where the clip takes over. The outgoing track and the clip therefore
carry the cue lead as `liq_clip_lead`; `cross_stamps` buffers those seams
`clip_seam_slack` (0.1s) past the lead, and `dj_transition` delays the
incoming side by whatever was buffered beyond it, so the clip starts
exactly one lead before X's cut whatever the frame phase. Both fades run over
the lead from the clip's entry, so the seam holds unity level. On Liquidsoap
2.4.6 the harness holds the beat grid to 5ms (`SEAM_TOLERANCE_MS`) at every
frame phase it sweeps: X -> clip 0.2ms and clip -> Y 0.1ms (2.9ms before the
cue-in landing fix below) at predecessor
trims of 0, 1, 44, 221, 441, 661 and 881 samples, station crossfades 0, 0.1
and the default. Buffer sizes may sit one frame under the stamp or up to the
slack over it; a buffer past lead + slack + one frame is left unaligned and
logged. **On 2.4.5 the delay is not sample-accurate**: `blank()` counts the
partial first frame of a transition that starts mid-frame as a whole one, so
the clip enters early by the unused part of that frame — 20/19/15/10ms at
trims 1/44/221/441, 0.2ms only where X starts on a frame boundary. That is
the same 2.4.5 partial-frame family as savonet/liquidsoap#5296, and 2.4.6
fixes both (a standalone `blank(duration=0.08)` after a track ending
mid-frame gives 67.0ms of silence on 2.4.5, 80.0ms on 2.4.6). Before the cue-in
landing fix the clip -> Y seam sat 2.9ms off on both versions. A mixer without the alignment ignores the key and
keeps the old frame residual.

#### Cue-in landing (#2003)

With the frame residual gone, the clip -> Y seam still sat 126 samples
(2.86 ms) off at every frame phase, on 2.4.5 and 2.4.6. That is not the
mixer: Liquidsoap 2.4.x applies `liq_cue_in` once, at request resolution,
through the ffmpeg decoder (priority 10, above native flac/mad), which drops
every packet before the cue and emits the first one at or after it **whole**.
Y starts on the next codec-frame boundary: `ceil(cue·sr / block)·block −
cue·sr` samples late, 0 to one block. The harness cue 11.7 s happens to land
126 samples before a boundary on 4096, 4608 and 1152 grids alike; real files
land anywhere up to ~93 ms (4096-sample FLAC). The clip's tail is Y's own head
stems, so the seam crossfades near-identical audio: 2.86 ms is a comb filter
(notches near 172, 517, 862 Hz; a 165 Hz pad dipped ~24 dB mid-crossfade),
tens of ms a flam. The 5 ms beat grid saw neither.

The fix runs on the controller side and is applied by the mixer.
`music/cue-landing.ts` runs `ffprobe` on the packets around Y's cue (the local
file, else the `format=raw` stream) when a stem seam's Y drains, and
`getAnnotatedUri` stamps the result as `liq_clip_cue_late` (6 dp). In
`dj_transition`, at clip -> Y only (the outgoing side is the clip), the
aligned lead becomes `liq_clip_lead − late`, so Y waits `late` longer and its
first sample meets the clip at the same instant of Y. A negative `late` (an
MP3 that lands early, below) lengthens the lead instead, and Y waits less. The
reader accepts `−(clip_seam_slack − frame) < late < min(lead, 0.15 s)` and logs
anything else; the writer stops at −0.06 s (`CUE_EARLY_MAX_SEC`). Without a stamp the
URI and the seam are unchanged. Codecs that were not validated, a probe
failure and a timeout all mean no stamp. The probe waits at most 2 s, and
only out of the runway left past the drain's commit reserve
(`drain-policy.cueProbeBudgetMs`), so it never delays Y's handoff into that
reserve.

`bash scripts/stem-seam-test.sh cuein` measures it. It encodes one
non-periodic reference into every format below, renders
`annotate:liq_cue_in="c",liq_cue_out="c+2.5"` with no transition (no
`cue_cut`) at 10 cues (four exactly on codec-frame boundaries, one 1 ms past
one), cross-correlates each render against the source PCM, and compares the
result with the controller's probe through `controller/scripts/cue-landing-cli.ts`.
"Needed" is where Y really starts on the analyzer's decode timeline
(soundfile when it opens the file, else the ffmpeg pre-decode, as
`analyze_worker` does), which is the timeline the clip's stems come from.
`CUEIN_FILES=/a.flac:/b.mp3` adds real library files, and `CUEIN_FORMATS`
narrows the matrix. Results on `savonet/liquidsoap:v2.4.6`, 44.1 kHz output:

| Format (encoder) | Liquidsoap decoder | Where Y starts (10 cues) | `CODEC_RULES` |
| --- | --- | --- | --- |
| FLAC: libsndfile (4096), ffmpeg default (4608), `-frame_size` 4096 / 1152 | ffmpeg | First packet with pts ≥ cue, exact (0.0 samples) at every cue incl. boundaries | `flac` |
| FLAC 48 kHz (resampled to 44.1 kHz) | ffmpeg | Same rule, within 0.4 samples (measured at 44.1 kHz) | `flac` |
| FLAC named `.mp3` (what `proto_subhttp` saves a non-local download as) | ffmpeg (content sniffed) | Same as FLAC, exact | `flac` |
| ALAC in M4A | ffmpeg | First packet with pts ≥ cue, exact | `alac` |
| AAC-LC in M4A | ffmpeg | First packet with pts **>** cue: a packet exactly on the cue is dropped too (1024 samples at 10.24/20.48/40.96 s); exact elsewhere | `aac` (exclusive boundary) |
| MP3 LAME CBR 320 / V0 (Xing/LAME header) | ffmpeg | Packet rule minus `start_time` (the 1105-sample LAME delay): pts count it, the gapless analyzer decode does not, and Liquidsoap does not skip it after a seek. 9 of 10 cues land **early** (−1105…−277 samples), 40.961 s lands 2.9 late | `mp3` (start_time subtracted; early stamped negative, #2077) |
| MP3 without Xing header | ffmpeg | `start_time` 0, and the analyzer keeps the delay too: packet rule exact | `mp3` |
| Ogg Vorbis, Ogg Opus | native ogg | −8641…+8770 samples off, not predictable from packets | none |
| WAV (pcm_s16le) | ffmpeg | 0 or ~4052 samples, not the packet rule | none |

Every codec with a rule is predicted within 1 sample at every cue (CUEIN
PASS). With the static FFmpeg 5.1.1 `ffprobe`, standing in for the controller
image's Debian 12 build, all the `flac`/`alac`/`aac`/`mp3` predictions are
identical. On **2.4.5** everything matches except AAC on an exact boundary:
2.4.5 keeps that packet, so the run fails on those three cues. 2.4.5 is
report-only, as for the clip delay. After a seek an MP3 also starts with up
to 748 (CBR) / 1375 (V0) samples of decoded silence (the bit reservoir,
savonet/liquidsoap#3971). FLAC, ALAC and AAC start with none.

**An MP3 Y lands early, and the lead absorbs it (#2077).** It lands early by
the encoder delay less the frame offset (at most 1105 samples, 25 ms), and
delaying Y cannot fix that. The clip seam already buffers `clip_seam_slack`
(0.1 s) past the lead, so Y has room to start sooner. The stamp is negative,
`seam_lead` grows by it, and Y waits less (0.0578 s instead of 0.08 s for the
harness's −979 samples). The fades follow `d − b_delay` on both sides, so they
stretch with it and still end together. The extra overlap stays inside the
clip's last two bars, which are all four Y stems at full gain. A mixer that
predates the change reads a negative stamp as out of range, logs it and
aligns on the cue, which is the old behaviour. The reservoir silence above
sits at the very start of Y's fade-in, where the clip is still near full
level. The harness's seam cue (11.7 s) opens with 0 (CBR) and 156 (V0) samples
of it, so the seam run does not cover the 748 / 1375-sample worst case.
A decoder-priority change (e.g. native libFLAC, which seeks sample-accurately)
or a Liquidsoap image bump changes these rules, so re-run `cuein` for either.

The stem-seam run itself now also checks **sample-level placement at
clip -> Y**. It cross-correlates the last pure second of the clip and the
first pure second of Y (outside the crossfade buffer, first-differenced so the
click grid and not a pad period wins) against `y.flac`, and fails when the two
Y-timeline mappings differ by more than `SEAM_PLACEMENT_SAMPLES` (default 2).
By default Y is rendered three times: as `y.flac` (126 samples late), as
`y-3600.flac` (3600-sample blocks, 2430 samples = 55 ms late), so an error
that only shows at large offsets is caught too, and as `y.mp3` (LAME CBR 320,
979 samples early). `STEM_SEAM_Y_FORMATS` adds `mp3-v0`. Before the fix the
check fails at +126 and +2430 samples on every trim and station crossfade.
After the fix, on 2.4.6, all 42 controller renders (trims 0, 1, 44, 221, 441,
661, 881 × station crossfades 0, 0.1, default × both Y encodings) place Y
**+1 sample** from the clip, and the beat grid holds X -> clip 0.2 ms and
clip -> Y 0.1 ms (it was 2.9 ms). With the pre-fix mixer
(`STEM_SEAM_RADIO_REF=7cb507f`) the same 42 renders fail placement at +126 and
+2430 samples (clip -> Y beat error 2.9 and 55.1 ms). On **2.4.5** the
compensation is frame-quantized, the same `blank()` partial-frame limit as the
clip delay: Y still sits +126 (`y.flac`) and +666 (`y-3600.flac`, 2430 mod
882) samples off. That is report-only, like X -> clip there.

Before #2077 an MP3 Y got no stamp and sat −979 samples (−22.2 ms) off at
every trim and station crossfade, with a 22.1 ms beat error. With the
negative stamp, on 2.4.6, all 84 controller renders (the 7 trims × 3 station
crossfades × `flac`, `flac-3600`, `mp3`, `mp3-v0`) place Y **+1 sample** from
the clip, with X -> clip 0.2 ms and clip -> Y 0.1 ms on the beat grid. The FLAC
results are unchanged. `cuein` still passes, and every early MP3 landing
(−277…−1105 samples) is now stamped at its measured value.

To test against another commit's mixer, run
`STEM_SEAM_RADIO_REF=<commit-sha> bash scripts/stem-seam-test.sh`, which reads
`radio.liq` from that commit without checking it out. The output identifies the exact mixer SHA and
keeps the rendered scripts, WAVs and logs under `scripts/.fx-render/stemseam/`.
Controller dependencies and Python with numpy and soundfile are required;
Liquidsoap defaults to the production `savonet/liquidsoap:v2.4.6` image.

### The stem cache (analyzer change)

The separation cost mostly disappears if the analyzer stops throwing its work
away. Two facts make this cheap:

1. **The head stems are already computed.** When vocal detection runs at tag
   time (heavy tier), Demucs produces all four stems for the first 40s — the
   track's *head*, exactly the window Option B needs from the incoming track —
   and then discards everything except the vocals RMS envelope. Writing those
   stems to disk as a side effect of the existing pass is near-zero extra
   compute.
2. **The tail audio is already downloaded.** Outro analysis decodes the last
   ~20s of every complete file; running Demucs on that window too is an
   incremental step (~+50% separation time per track, heavy tier only, and
   only on complete downloads — the same rule outro analysis follows).

With both windows cached, the pick-time render drops from "separate two
windows, then mix" (~a minute of CPU) to "mix cached stems" (seconds), and the
single-in-flight analyzer worker stops being a contention concern — the heavy
step moved into the one-time analysis pass.

**What we deliberately do NOT keep: the raw download.** It's byte-capped at
12 MiB (often incomplete), Navidrome can serve it again anytime, and fetching
is the cheap step. `state/analyze-tmp/<id>.audio` keeps its delete-after-track
behaviour. Stems only.

**Disk math** (why the cache is capped/opt-in, not unconditional):

| Storage | Per track (2 windows × 4 stems, ~60s) | 5k-track library |
| --- | --- | --- |
| Raw WAV | ~42 MB | ~210 GB — no |
| FLAC | ~25 MB | ~125 GB — no |
| Opus 160–192k per stem | ~6–8 MB | ~30–40 GB — viable opt-in |

Lossy stems are fine here: they get remixed and re-encoded to the stream codec
anyway.

**Recommended shape:** an LRU cache under `state/stems/<id>/`, size-capped in
settings. Populated two ways: opportunistically at tag time (head stems free,
tail stems the +50% increment, gated on the same heavy-tier opt-in as vocal
detection) and lazily on first use (a cache miss at render time separates on
the spot and stores the result). A radio station replays a mood-shaped subset
of the library heavily, so even a few-GB cache hits constantly. Backfill works
like the existing `--vocal` backfill: already-analyzed tracks get stems on a
re-analysis pass or lazily on first use.

*As built:* the render stayed cache-hit-only, and "lazily on first use" never
shipped in that form: a separation at render time cannot fit the render's
window (the seam renders the moment its successor is picked, about a minute
before the drain's hard fallback). The tag-time half became the stem backfill
(`tracks.stems_at`, ranked by `music/stem-priority.ts`). The first-use half is
**pick-time stems** (`transitions.pickTimeStems`, opt-in, #2197): after a pair
is sent, the drain separates the missing windows of the track it now holds
(`broadcast/pick-stems.ts`). That cannot serve the seam into the track, which
has already rendered, but its tail has the outgoing track's whole runtime to
land before the seam out of it, and its head is cached for its next pick. A
full cache takes these writes a bounded way over its budget, and the hourly
sweep evicts the lowest-priority dirs to make room, the dirs of tracks still
in the queue last (a pick that has not aired yet scores below any dir that
has), so the cache turns over to what the station plays rather than stopping
where the backfill filled it.

The cache changes the render job's *cost*, not its existence — the blend is a
pair artifact and the pair is only known at pick time.

### Option C — Live per-stem buses in Liquidsoap (rejected)

The commercial apps' actual architecture: pre-separate whole tracks, cache 4 stems per song,
play 4 sample-aligned sources per deck with stem-gain automation in
`dj_transition`. Rejected: 4× library disk, full-file separation cost, fragile
multi-queue sample alignment in Liquidsoap — for no audible benefit over
Option B in a non-interactive stream.

### Option D — Real-time separation on the live bus (rejected)

The capability that only exists because a human can scratch. CPU-only
Docker can't do it, and radio lookahead makes it pointless.

---

## Naming note

Commercial vendors hold patents and trademarks around real-time stem-mixing
features. This implementation is a materially different approach —
open-source, server-side, offline-rendered — and the feature carries its own
names throughout ("stem blends", "pair-aware transitions"). Keep commercial
product names out of UI copy and docs.

---

## Sources (technical)

- [Demucs (facebookresearch)](https://github.com/facebookresearch/demucs)
- [HT-Demucs ONNX/CPU benchmarks](https://stemsplit.io/blog/htdemucs-ft-onnx-export)
- [Demucs on Apple Silicon MLX (34× real-time)](https://medium.com/@andradeolivier/i-ported-demucs-to-apple-silicon-it-separates-a-7-minute-song-in-12-seconds-6c4e5cffb5c3)
- [BS-RoFormer paper](https://arxiv.org/pdf/2309.02612) · [Mel-Band RoFormer paper](https://arxiv.org/abs/2310.01809)
- [ZFTurbo — Music Source Separation Training (SOTA models & benchmarks)](https://github.com/ZFTurbo/Music-Source-Separation-Training)
