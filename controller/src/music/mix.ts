// Pure mixing maths over {bpm, key} analysis pairs. Keep it import-free:
// callers resolve analysis (via library.get) and hand it in.

export interface Analysis {
  bpm: number | null;
  key: string | null;
  // Keys the track OPENS / ENDS in, from the measured per-region key ranges.
  // Optional; consumers fall back to the whole-window dominant `key`.
  keyStart?: string | null;
  keyEnd?: string | null;
  // Measured ending: 'fade' = winds down to silence, 'cold' = ends at level.
  // absent/null = no signal.
  ending?: 'fade' | 'cold' | null;
  // Whether the ENDING is sung. absent/null = unknown.
  vocalTail?: boolean | null;
}

// Duck-typed mirror of library-db's TrackKeyRange (no imports here).
export interface KeyRangeLike {
  startMs: number;
  endMs: number;
  tonic: string;
  mode: string;
}

// Camelot code for a tonic + mode, indexed by pitch class. Mirrors the analyze
// worker's tables, which spell tonics with sharps.
const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR_CAMELOT = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const MINOR_CAMELOT = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

export function camelotFor(tonic: string | null | undefined, mode: string | null | undefined): string | null {
  if (!tonic || !mode) return null;
  const pc = PITCH_NAMES.indexOf(tonic.trim().toUpperCase());
  if (pc < 0) return null;
  const m = mode.trim().toLowerCase();
  if (m === 'major') return MAJOR_CAMELOT[pc];
  if (m === 'minor') return MINOR_CAMELOT[pc];
  return null;
}

// The key the track opens in — the first measured range, else the fallback.
export function openingKeyFrom(
  ranges: KeyRangeLike[] | null | undefined,
  fallback: string | null,
): string | null {
  const first = ranges?.[0];
  return (first && camelotFor(first.tonic, first.mode)) ?? fallback;
}

// Slack for "the ranges reach the end": codecs pad/truncate and the duration is
// Subsonic's rounded seconds.
const ENDING_KEY_SLACK_MS = 5000;

// The key the track ends in — the last measured range, but only when the ranges
// cover the track's ending. The analysis window is leading-only (~40s), so on a
// longer track the last range is the key at ~40s and the fallback wins.
export function endingKeyFrom(
  ranges: KeyRangeLike[] | null | undefined,
  durationMs: number | null,
  fallback: string | null,
): string | null {
  const last = ranges && ranges.length ? ranges[ranges.length - 1] : null;
  if (!last || durationMs == null || !Number.isFinite(durationMs) || durationMs <= 0) return fallback;
  if (last.endMs < durationMs - ENDING_KEY_SLACK_MS) return fallback;
  return camelotFor(last.tonic, last.mode) ?? fallback;
}

// Target integrated loudness (streaming standard), operator-tunable via
// settings.loudness. The clamps are asymmetric on purpose: cutting a loud track
// is safe, boosting a quiet one can drive high-crest material into the
// broadcast limiter, so boost is capped by maxBoostDb AND by peak headroom.
export const LOUDNESS_TARGET_LUFS = -14;
export const LOUDNESS_MAX_BOOST_DB = 6;
export const LOUDNESS_CUT_CLAMP_DB = 12;
// Boost never pushes the measured sample peak past this ceiling, which matches
// radio.liq's brick-wall limiter threshold. Peak covers the analysis window
// only, so the limiter stays the backstop for later peaks.
export const LOUDNESS_PEAK_CEILING_DBFS = -1;

// dB gain toward the target, clamped. null when the track has no loudness
// measurement (→ unity gain). Rounded to 0.1 dB.
//
// A BOOST needs a known peak. Without one the headroom is unknown, and the
// boost cap alone lets a quiet-reading track go up by the whole maxBoostDb
// (12 dB at most) straight into the bus limiter, which is how a ReplayGain tag
// with no trackPeak, or a measurement with no peak_db, came to air distorted.
// So an unknown peak holds the boost at 0 dB; cuts never need one.
export function gainForLoudness(
  lufs: number | null | undefined,
  opts: { peakDb?: number | null; targetLufs?: number | null; maxBoostDb?: number | null } = {},
): number | null {
  if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return null;
  const target =
    typeof opts.targetLufs === 'number' && Number.isFinite(opts.targetLufs)
      ? opts.targetLufs
      : LOUDNESS_TARGET_LUFS;
  const maxBoost =
    typeof opts.maxBoostDb === 'number' && Number.isFinite(opts.maxBoostDb) && opts.maxBoostDb >= 0
      ? opts.maxBoostDb
      : LOUDNESS_MAX_BOOST_DB;
  const raw = target - lufs;
  let gain: number;
  if (raw > 0) {
    gain = boostNeedsPeak(raw, opts.peakDb)
      ? 0
      : Math.min(raw, maxBoost, Math.max(0, LOUDNESS_PEAK_CEILING_DBFS - (opts.peakDb as number)));
  } else {
    gain = Math.max(raw, -LOUDNESS_CUT_CLAMP_DB);
  }
  return Math.round(gain * 10) / 10;
}

// True when this gain would be a boost held back only because the peak is
// unknown — the case gainForLoudness answers with 0 dB. Exported so a caller
// can say why a quiet track was left where it was.
export function boostNeedsPeak(rawGainDb: number, peakDb: number | null | undefined): boolean {
  return rawGainDb > 0 && !(typeof peakDb === 'number' && Number.isFinite(peakDb));
}

// ReplayGain 2.0 reference level (EBU R128). A tag's trackGain is the dB offset
// that brings the track TO this reference, so the track's own integrated
// loudness is reference − trackGain.
export const REPLAYGAIN_REFERENCE_LUFS = -18;

// OpenSubsonic `replayGain` → the same {lufs, peakDb} shape the analyzer
// measures, and preferred over it when present (#998): the tag is a whole-file
// R128 scan, the measurement covers only the leading window. trackPeak is
// linear (1.0 = FS) → dBFS. null when there is no usable trackGain.
export function loudnessFromReplayGain(
  rg: unknown,
): { lufs: number; peakDb: number | null } | null {
  if (!rg || typeof rg !== 'object') return null;
  const gain = (rg as { trackGain?: unknown }).trackGain;
  if (typeof gain !== 'number' || !Number.isFinite(gain)) return null;
  const peak = (rg as { trackPeak?: unknown }).trackPeak;
  const peakDb =
    typeof peak === 'number' && Number.isFinite(peak) && peak > 0
      ? Math.round(20 * Math.log10(peak) * 100) / 100
      : null;
  return { lufs: Math.round((REPLAYGAIN_REFERENCE_LUFS - gain) * 100) / 100, peakDb };
}

// True when a track carries at least one measured value. Both null makes every
// consumer below a no-op.
function analysed(a: Analysis): boolean {
  return a.bpm != null || a.key != null;
}

// Broadcast crossfade bounds (seconds). Below the floor a transition reads as a
// hard cut.
export const CROSS_MIN_SECONDS = 6;
export const CROSS_MAX_SECONDS = 14;

// Octave-safe timing pulse (#1417): librosa doubles slow material, so halve any
// reading at or above OCTAVE_FOLD_BPM. Never multiply a low reading — that could
// turn a genuine slow bar into a half-bar. The stored BPM is untouched. The
// tagger's tempo word reads the same line (sound-line.ts taggerSoundWords).
export const OCTAVE_FOLD_BPM = 110;
function timingBpm(bpm: number | null): number | null {
  if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm <= 0) return null;
  let folded = bpm;
  while (folded >= OCTAVE_FOLD_BPM) folded /= 2;
  return folded;
}

// The tempo tiers bpmCompat scores: the difference as a share of the first
// tempo, below each line. At or past the last one two tempos are unrelated.
export const TEMPO_LOCKED_SHARE = 0.03;
export const TEMPO_NEAR_SHARE = 0.06;
export const TEMPO_LOOSE_SHARE = 0.12;

// How `b` sits against `a`: as written, at double time or at half time,
// whichever lands nearest (a tie keeps it as written). `factor` is what `b` is
// multiplied by, `playsAs` the tempo that gives, `share` its distance from `a`
// as a share of `a`. null when either tempo is unknown. The one measurement
// bpmCompat scores and the Library's Mixes ranking words (music/mix-fit.ts).
export interface TempoMatch { factor: 1 | 2 | 0.5; playsAs: number; share: number }
export function tempoMatch(a: number | null, b: number | null): TempoMatch | null {
  if (!a || !b || a <= 0 || b <= 0) return null;
  let best: TempoMatch = { factor: 1, playsAs: b, share: Math.abs(a - b) / a };
  for (const factor of [2, 0.5] as const) {
    const share = Math.abs(a - b * factor) / a;
    if (share < best.share) best = { factor, playsAs: b * factor, share };
  }
  return best;
}

// 0..1 — how close two tempos are, folding half/double time (70 ≈ 140).
export function bpmCompat(a: number | null, b: number | null): number {
  return tempoCompat(tempoMatch(a, b));
}

// bpmCompat's score for a measured match, for a caller that has one already.
export function tempoCompat(match: TempoMatch | null): number {
  if (!match) return 0;
  if (match.share < TEMPO_LOCKED_SHARE) return 1;
  if (match.share < TEMPO_NEAR_SHARE) return 0.6;
  if (match.share < TEMPO_LOOSE_SHARE) return 0.3;
  return 0;
}

// Parse a Camelot code like '8A' → { n: 8, letter: 'A' }.
export function parseCamelot(code: string | null): { n: number; letter: string } | null {
  if (!code) return null;
  const m = /^(\d{1,2})([AB])$/.exec(code.trim().toUpperCase());
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (n < 1 || n > 12) return null;
  return { n, letter: m[2] };
}

// Steps between two Camelot keys: the shorter way round the wheel, and one more
// to cross between major and minor. 0 is the same key; 1 is a neighbour on the
// wheel or the relative major/minor. null when either is not a Camelot code.
export function camelotSteps(a: string | null, b: string | null): number | null {
  const ka = parseCamelot(a);
  const kb = parseCamelot(b);
  if (!ka || !kb) return null;
  const d = Math.abs(ka.n - kb.n);
  return Math.min(d, 12 - d) + (ka.letter === kb.letter ? 0 : 1);
}

// 0..1 — harmonic compatibility on the Camelot wheel: same key, ±1 around the
// wheel, or relative major/minor (same number, other letter).
export function keyCompat(a: string | null, b: string | null): number {
  return stepsCompat(camelotSteps(a, b));
}

// keyCompat's score for a counted distance, for a caller that has one already.
export function stepsCompat(steps: number | null): number {
  if (steps === 0) return 1;
  if (steps === 1) return 0.8; // adjacent on the wheel, or relative major/minor
  return 0;
}

// Overall mix compatibility 0..1, tempo weighted a touch over key. Key compares
// the pair the seam meets: outgoing ENDING vs incoming OPENING, falling back to
// the whole-window dominant keys.
export function mixCompat(cur: Analysis, next: Analysis): number {
  const keys = seamKeys(cur, next);
  return weighCompat(bpmCompat(cur.bpm, next.bpm), keyCompat(keys.from, keys.to));
}

// mixCompat's weighting of its two parts: the one place the weights are written.
export function weighCompat(tempo: number, key: number): number {
  return 0.6 * tempo + 0.4 * key;
}

// The two keys mixCompat compares, for a caller that words the pair it scored.
export function seamKeys(cur: Analysis, next: Analysis): { from: string | null; to: string | null } {
  return { from: cur.keyEnd ?? cur.key, to: next.keyStart ?? next.key };
}

// Compatibility → cross-buffer SECONDS for the transition INTO `next`. null
// when EITHER track is un-analysed, so the caller omits the liq_cross_duration
// override and Liquidsoap keeps its startup crossfade_duration().
// `opts.energyDelta` is a small daypart nudge (roughly -0.08..+0.06).
export function crossSecondsFor(
  cur: Analysis,
  next: Analysis,
  opts: { energyDelta?: number; nextIntroMs?: number | null; maxSec?: number | null } = {},
): number | null {
  if (!analysed(cur) || !analysed(next)) return null;

  const comp = mixCompat(cur, next);
  let secs: number;
  if (comp >= 0.8) {
    // locked tempo + key → the shortest blend the range allows. 4 s is the
    // target, under the 6 s floor on purpose: it lands on the floor's first bar.
    secs = 4;
  } else if (comp >= 0.4) {
    // interpolate 8s (at 0.4) → 6s (at 0.8)
    secs = 8 - 2 * ((comp - 0.4) / 0.4);
  } else if (comp >= 0.1) {
    secs = 10; // loosely compatible → today's default
  } else {
    secs = 12; // clash → long wash to hide the seam
  }

  // Daypart nudge (±~0.5s): lower energy → longer, brisker → shorter.
  const energyDelta = opts.energyDelta ?? 0;
  secs += -energyDelta * 4;

  // The range the blend must land in. Upper bound is the operator's
  // settings.crossfadeDuration (opts.maxSec), else CROSS_MAX_SECONDS, and it
  // wins even below the audible floor.
  // The incoming fade.in spans the whole buffer, so a buffer longer than its
  // instrumental intro fades up over the first vocals: the intro length caps
  // the range too (absent → no cap), floored at CROSS_MIN_SECONDS so short
  // intros don't collapse most transitions to ~3s.
  const maxSec = typeof opts.maxSec === 'number' && opts.maxSec > 0 ? opts.maxSec : CROSS_MAX_SECONDS;
  const lo = Math.min(CROSS_MIN_SECONDS, maxSec);
  const introSec = typeof opts.nextIntroMs === 'number' && opts.nextIntroMs > 0
    ? opts.nextIntroMs / 1000
    : null;
  const hi = introSec != null ? Math.max(lo, Math.min(maxSec, Math.max(CROSS_MIN_SECONDS, introSec))) : maxSec;

  // Snap to whole bars of the OUTGOING track so fade.out spans a musical unit,
  // INSIDE the range. The snap used to run first and the clamp after it, which
  // took the length off the bar whenever the clamp moved it: the locked tier's
  // 4 s is under the 6 s floor, so every locked pair aired at exactly 6.0 s
  // whatever its tempo (3.2 bars at 128 BPM). A whole-bar snap that already
  // lands in the range is kept as it always was; otherwise the nearest half
  // bar in the range (snapWithin), else the clamped length unsnapped. A bar
  // that misses a bound by less than the quantise is taken AT the bound
  // (SNAP_EDGE_TOLERANCE_SEC).
  let out = Math.max(lo, Math.min(hi, secs));
  const curTimingBpm = timingBpm(cur.bpm);
  if (curTimingBpm != null) {
    const barSec = (4 * 60) / curTimingBpm;
    if (barSec > 0) {
      const whole = Math.max(1, Math.round(secs / barSec)) * barSec;
      if (whole >= 3 && whole <= 14 && whole >= lo - SNAP_EDGE_TOLERANCE_SEC && whole <= hi + SNAP_EDGE_TOLERANCE_SEC) {
        out = Math.max(lo, Math.min(hi, whole));
      }
      else out = snapWithin(out, barSec / 2, lo, hi) ?? out;
    }
  }
  // Quantise to 0.1s.
  return Math.round(out * 10) / 10;
}

// How far outside its range a bar multiple may fall and still be taken, at the
// bound. Every length is quantised to 0.1 s after the snap, so the stamp is
// already up to that far off the bar; judged to the nanosecond instead, a
// multiple a few hundredths past a bound was refused and the length fell a
// whole half bar away. At 120.1 BPM three half bars are 5.99 s, so a locked
// pair blended over 8.0 s where 120 BPM took 6.0, and at 119.9 five half bars
// are 10.01 s, so a washout under a 10 s ceiling took 8.0 s where 120 took
// 10.0: the commonest tempo sat on a 2 s cliff. The bound itself is never
// passed: the length is clamped onto it.
const SNAP_EDGE_TOLERANCE_SEC = 0.1;

// The multiple of `unitSec` inside [lo, hi] nearest `target`, the shorter on a
// tie, or null when the range holds none. A multiple within
// SNAP_EDGE_TOLERANCE_SEC of a bound counts, as the bound. The unit a caller passes for a
// fallback is HALF a bar of the octave-safe pulse: that pulse folds a tempo of
// 110 BPM and up to half-time, so its half bar is one whole bar of such a
// track and two beats of a slower one, never a fraction of a beat.
function snapWithin(target: number, unitSec: number, lo: number, hi: number): number | null {
  if (!(unitSec > 0) || !(hi >= lo)) return null;
  const eps = 1e-9;
  const first = Math.ceil((lo - SNAP_EDGE_TOLERANCE_SEC - eps) / unitSec);
  const last = Math.floor((hi + SNAP_EDGE_TOLERANCE_SEC + eps) / unitSec);
  if (first < 1 && last < 1) return null;
  let best: number | null = null;
  for (let n = Math.max(1, first); n <= last; n++) {
    const v = Math.max(lo, Math.min(hi, n * unitSec));
    if (best == null || Math.abs(v - target) < Math.abs(best - target) - eps) best = v;
  }
  return best;
}

interface GridTimes {
  durationMs: number;
  beatsMs: readonly number[];
  downbeatsMs: readonly number[];
}

interface GridWindow {
  crossSec: number;
  cueInSec?: number;
  cueOutSec?: number;
}

function gridWindow(grid: GridTimes, opts: GridWindow) {
  const endMs = opts.cueOutSec == null ? grid.durationMs : Math.round(opts.cueOutSec * 1000);
  const startMs = endMs - Math.round(opts.crossSec * 1000);
  const cueInMs = Math.round((opts.cueInSec ?? 0) * 1000);
  return endMs <= grid.durationMs && startMs >= cueInMs ? { endMs, startMs, cueInMs } : null;
}

// Move the fade start later by at most half a second or one beat.
export function downbeatCrossSeconds(
  grid: GridTimes,
  opts: GridWindow & { nextIntroMs: number | null; maxSec: number | null },
): number | null {
  const window = gridWindow(grid, opts);
  if (!window) return null;
  const { endMs, startMs: targetMs, cueInMs } = window;
  const downbeat = grid.downbeatsMs.find(ms => ms >= targetMs);
  if (downbeat == null || downbeat === targetMs || downbeat - targetMs > 500) return null;
  const crossSec = (endMs - downbeat) / 1000;
  const maxSec = opts.maxSec ?? CROSS_MAX_SECONDS;
  if (crossSec < Math.min(CROSS_MIN_SECONDS, maxSec) || crossSec > maxSec
    || (opts.nextIntroMs != null && endMs - downbeat > opts.nextIntroMs)) return null;

  // A marker on its own gives weak evidence. Require four consistent local
  // intervals on the portion of the recording that will actually air.
  const i = grid.beatsMs.indexOf(downbeat);
  if (i < 2 || i + 2 >= grid.beatsMs.length
    || grid.beatsMs[i - 2] < cueInMs || grid.beatsMs[i + 2] > endMs) return null;
  const intervals = grid.beatsMs.slice(i - 1, i + 3).map((ms, j) => ms - grid.beatsMs[i - 2 + j]);
  const shortest = Math.min(...intervals);
  if (shortest < 240 || Math.max(...intervals) > Math.min(1500, shortest * 1.35)
    || downbeat - targetMs > shortest) return null;
  return crossSec;
}

export function gridLoopTiming(grid: GridTimes, opts: GridWindow & { maxSec: number | null }) {
  const window = gridWindow(grid, opts);
  if (!window) return null;
  const { endMs, startMs } = window;
  const i = grid.downbeatsMs.findIndex(ms => ms >= startMs);
  if (i < 0 || i + 1 >= grid.downbeatsMs.length) return null;
  const first = grid.downbeatsMs[i];
  const next = grid.downbeatsMs[i + 1];
  const barMs = next - first;
  const seconds = (endMs - first) / 1000;
  const maxSec = opts.maxSec ?? CROSS_MAX_SECONDS;
  if (barMs < 1200 || barMs > 3400 || first - startMs > barMs || seconds < Math.min(8, maxSec)
    || seconds > maxSec || endMs - first < 2 * barMs) return null;
  const beats = grid.beatsMs.filter(ms => ms >= first && ms <= next);
  const intervals = beats.slice(1).map((ms, j) => ms - beats[j]);
  const shortest = Math.min(...intervals);
  if (intervals.length < 3 || shortest < 240 || Math.max(...intervals) > shortest * 1.35) return null;
  return { seconds, barSec: barMs / 1000 };
}

function stableGridPulse(beatsMs: readonly number[], startMs: number, endMs: number) {
  const beats = beatsMs.filter(ms => ms >= startMs && ms <= endMs);
  if (beats.length < 5) return null;
  const first = beats[0];
  const last = beats[beats.length - 1];
  const periodMs = (last - first) / (beats.length - 1);
  if (periodMs < 240 || periodMs > 1500 || first - startMs > periodMs || endMs - last > periodMs
    || beats.some((ms, i) => Math.abs(ms - first - i * periodMs) > 45)) return null;
  return { first, periodSec: periodMs / 1000 };
}

export function gridChopTiming(grid: GridTimes, opts: GridWindow) {
  const window = gridWindow(grid, opts);
  if (!window) return null;
  const { endMs, startMs } = window;
  const pulse = stableGridPulse(grid.beatsMs, startMs, Math.min(startMs + 10000, endMs));
  if (!pulse || pulse.periodSec < 0.25 || pulse.periodSec > 0.75) return null;
  return { seconds: opts.crossSec, periodSec: pulse.periodSec, beatBeforeEndSec: (endMs - pulse.first) / 1000 };
}

export function gridWashoutTiming(grid: GridTimes, opts: GridWindow) {
  const window = gridWindow(grid, opts);
  if (!window) return null;
  const pulse = stableGridPulse(grid.beatsMs, window.startMs, window.endMs);
  return pulse ? { seconds: opts.crossSec, delaySec: washoutSubdivision(pulse.periodSec) } : null;
}

// Keep early exits close to the existing cutoff and inside source coverage.
export function gridEarlyExitSec(grid: GridTimes, cueOutSec: number, cueInSec: number, minPlaySec: number) {
  const limitMs = cueOutSec * 1000;
  if (limitMs >= grid.durationMs) return null;
  const after = grid.downbeatsMs.findIndex(ms => ms > limitMs);
  const beat = after < 0 ? grid.downbeatsMs.at(-1) : grid.downbeatsMs[after - 1];
  if (beat == null || beat === limitMs || limitMs - beat > 500 || beat / 1000 - cueInSec < minPlaySec) return null;
  const pulse = stableGridPulse(grid.beatsMs, Math.max(cueInSec * 1000, beat - 2000),
    Math.min(grid.durationMs, beat + 2000));
  return pulse && limitMs - beat <= pulse.periodSec * 1000 ? beat / 1000 : null;
}

// Exit canvas sized by a track's OWN measured ending, so unlike the pair-sized
// crossSecondsFor it can be stamped at annotation time (#749). null when the
// ending is unknown, so the caller leaves crossSec unset. `windDownSec` is
// duration − outro.startMs; a fade's canvas spans it, clamped 8..12 and
// bar-snapped.
//
// Tail-loudness shaping: below FADE_DROP_SHALLOW_DB the canvas trims toward its
// 8s floor, at/past FADE_DROP_DEEP_DB it keeps the full ride, linear between.
// Needs BOTH tailLufs and bodyLufs, else no shaping.
export const FADE_DROP_SHALLOW_DB = 3;
export const FADE_DROP_DEEP_DB = 12;

// Analysis.vocalTail from the measured tail vocal spans (absolute ms) and the
// wind-down start: the ending is "sung" when any span reaches into the
// wind-down, not merely to end-of-file, which false-negatives on exactly the
// fades this targets. null = not measured.
export function vocalTailFor(
  vocalRanges: Array<{ startMs: number; endMs: number }> | null | undefined,
  windDownStartMs: number | null | undefined,
): boolean | null {
  if (vocalRanges == null) return null;
  if (vocalRanges.length === 0) return false;
  if (typeof windDownStartMs !== 'number' || !Number.isFinite(windDownStartMs)) return null;
  return vocalRanges.some(r => r.endMs >= windDownStartMs);
}

// The audible-end path (`opts.audibleEnd`, from silence-trim.resolveAudibleEnd:
// the fade is cut where it stops being audible, transitions.fadeAudibleEnd).
// The canvas then spans the wind-down up to that cut, clamped 6..12, under the
// operator's ceiling and never longer than the track's playable span minus 1 s
// (endSec - cueIn - 1). NO sung-tail 8 s floor, NO tail-drop shaping and NO
// bar snap: those sized the overlap over a tail the cut has now removed, and
// pulling it longer would put the overlap back over the near-silent end the
// cut exists to drop (the operator's offline A/B approved exactly this).
// The cut, from silence-trim: its end (absolute file seconds, the cueOutSec
// the trim resolves) and the cue_in it was bounded by.
export interface AudibleEnd {
  endSec: number;
  cueInSec: number | null;
}

export const AUDIBLE_END_CROSS_MIN_SECONDS = 6;
export const AUDIBLE_END_CROSS_MAX_SECONDS = 12;

export function endingCrossSecondsFor(
  a: Analysis,
  windDownSec: number | null,
  opts: {
    maxSec?: number | null;
    tailLufs?: number | null;
    bodyLufs?: number | null;
    vocalTail?: boolean | null;
    audibleEnd?: AudibleEnd | null;
  } = {},
): number | null {
  const ending = a.ending;
  if (ending !== 'fade' && ending !== 'cold') return null;
  const maxSec = opts.maxSec;
  const ceil = typeof maxSec === 'number' && maxSec > 0 ? Math.min(maxSec, CROSS_MAX_SECONDS) : CROSS_MAX_SECONDS;
  const ae = opts.audibleEnd;
  if (ending === 'fade' && ae != null && Number.isFinite(ae.endSec)) {
    let d = windDownSec != null && Number.isFinite(windDownSec) ? windDownSec : 10;
    d = Math.max(AUDIBLE_END_CROSS_MIN_SECONDS, Math.min(AUDIBLE_END_CROSS_MAX_SECONDS, d));
    const bound = ae.endSec - (ae.cueInSec ?? 0) - 1;
    d = Math.min(ceil, bound, d);
    const rounded = Math.round(d * 10) / 10;
    // Quantised to 0.1 s like every canvas, but never rounded up past the bound.
    return rounded > bound ? Math.floor(d * 10) / 10 : rounded;
  }
  let secs: number;
  if (ending === 'fade') {
    secs = windDownSec != null && windDownSec > 0 ? windDownSec : 10;
    secs = Math.max(8, Math.min(12, secs));
    const { tailLufs, bodyLufs } = opts;
    if (
      typeof tailLufs === 'number' && Number.isFinite(tailLufs) &&
      typeof bodyLufs === 'number' && Number.isFinite(bodyLufs)
    ) {
      const drop = bodyLufs - tailLufs; // dB the tail sits below the body
      const t = Math.max(0, Math.min(1, (drop - FADE_DROP_SHALLOW_DB) / (FADE_DROP_DEEP_DB - FADE_DROP_SHALLOW_DB)));
      secs = 8 + (secs - 8) * t;
    }
    // A still-sung wind-down pulls to the 8s floor: a long overlap puts the
    // next track under a singing voice. Unknown (null/absent) changes nothing.
    if (opts.vocalTail === true) secs = 8;
  } else {
    secs = 4; // tight, intentional cut — same length as a locked beat-blend
  }
  // Beat-grid snap (same convention as the washout/loop canvases).
  const endingTimingBpm = timingBpm(a.bpm);
  if (endingTimingBpm != null) {
    const barSec = (4 * 60) / endingTimingBpm;
    const bars = Math.max(1, Math.round(secs / barSec));
    const snapped = bars * barSec;
    if (snapped >= 3 && snapped <= 14) secs = snapped;
  }
  secs = Math.max(Math.min(3, ceil), Math.min(ceil, secs));
  return Math.round(secs * 10) / 10;
}

// DJ transition effects, applied by broadcast/queue.ts. A track's
// `liq_cross_duration` governs the crossfade at its own END, so a washout
// (which rides the track that ends) can be given a canvas while a sweep (the
// transition INTO the pick) cannot — the previous track's stamp is already sent.

export const WASHOUT_CROSS_TARGET_SECONDS = 12;

// Snapped to whole bars of the flagged track's octave-safe pulse inside
// [8, min(14, admin ceiling)], or to half bars when no whole bar fits.
// Unknown BPM → 10s. No incoming-intro cap: the
// next track isn't known when this one is annotated.
export function washoutCrossSecondsFor(a: Analysis, maxSec: number | null = null): number {
  const ceil = typeof maxSec === 'number' && maxSec > 0 ? Math.min(maxSec, CROSS_MAX_SECONDS) : CROSS_MAX_SECONDS;
  const lo = Math.min(8, ceil);
  let secs = 10;
  const washoutTimingBpm = timingBpm(a.bpm);
  if (washoutTimingBpm != null) {
    const barSec = (4 * 60) / washoutTimingBpm;
    const bars = Math.max(1, Math.round(WASHOUT_CROSS_TARGET_SECONDS / barSec));
    secs = bars * barSec;
    // Snapped INSIDE the range: under the default 10 s station crossfade the
    // 12 s target always overshot the ceiling, and the clamp put every washout
    // on exactly 10.0 s, off the bar (5.3 bars at 128 BPM). The nearest half
    // bar under the ceiling instead (crossSecondsFor's snapWithin).
    if (secs < lo - SNAP_EDGE_TOLERANCE_SEC || secs > ceil + SNAP_EDGE_TOLERANCE_SEC) {
      const clamped = Math.max(lo, Math.min(ceil, secs));
      secs = snapWithin(clamped, barSec / 2, lo, ceil) ?? clamped;
    }
  }
  secs = Math.max(lo, Math.min(ceil, secs));
  return Math.round(secs * 10) / 10;
}

// Comb tap spacing for the washout tail — a dotted eighth of the octave-safe
// pulse, HALVED into the audible-echo range. Unknown BPM → 0.30s (radio.liq's
// own fallback). Halve, never clamp: a clamped tap is no longer a subdivision
// of anything and the comb drifts against the tail it echoes.
export function washoutDelayFor(bpm: number | null): number {
  const folded = timingBpm(bpm);
  if (folded == null) return 0.3;
  return Math.round(washoutSubdivision(60 / folded) * 100) / 100;
}

function washoutSubdivision(beatSec: number): number {
  let tap = 0.75 * beatSec;
  while (tap > 0.45) tap = tap / 2;
  while (tap < 0.18) tap = tap * 2;
  return tap;
}

// One bar (4 beats, 4/4) of the octave-safe pulse, halved/doubled into a
// 1.2–3.4s window (whole beat multiples either way, so the loop repeats in
// time). Unknown BPM → 2.0s, radio.liq's own fallback.
export function loopBarFor(bpm: number | null): number {
  const folded = timingBpm(bpm);
  if (folded == null) return 2.0;
  let bar = (4 * 60) / folded;
  while (bar > 3.4) bar = bar / 2;
  while (bar < 1.2) bar = bar * 2;
  return Math.round(bar * 100) / 100;
}

export const LOOP_CROSS_TARGET_SECONDS = 12;

// Like the washout canvas, but snapped to whole LOOPS (not bars) so the
// ride-out holds an integral repeat count, inside [8, ceiling] where one fits.
export function loopCrossSecondsFor(a: Analysis, maxSec: number | null = null): number {
  const ceil = typeof maxSec === 'number' && maxSec > 0 ? Math.min(maxSec, CROSS_MAX_SECONDS) : CROSS_MAX_SECONDS;
  const lo = Math.min(8, ceil);
  let secs = 10;
  if (a.bpm && a.bpm > 0) {
    const bar = loopBarFor(a.bpm);
    const loops = Math.max(3, Math.round(LOOP_CROSS_TARGET_SECONDS / bar));
    secs = loops * bar;
    // Whole loops INSIDE the range, as the washout: over the ceiling, the most
    // whole loops that fit under it (never fewer than three, never under the
    // floor), so the ride-out ends on a repeat instead of part-way through one
    // (10.0 s was 5.3 loops of a 1.88 s bar). With no such count the clamp
    // stands.
    if (secs > ceil) {
      const fit = Math.floor((ceil + SNAP_EDGE_TOLERANCE_SEC + 1e-9) / bar);
      if (fit >= 3 && fit * bar >= lo - SNAP_EDGE_TOLERANCE_SEC) secs = fit * bar;
    }
  }
  secs = Math.max(lo, Math.min(ceil, secs));
  return Math.round(secs * 10) / 10;
}

// Whether the measured pair supports the effect the agent proposed. Un-analysed
// tracks pass. The grid:
//   blend    rhythmic, for COMPATIBLE pairs
//   washout  rhythmic exit (always allowed; the queue's anti-streak ledger
//            rations it — there is no cooldown)
//   sweep    dramatic textural move across a clash
//   dissolve smooth textural move across a clash (reverb wash, hides the seam)
//   chop     percussive move across a clash (crossfader cut, on the beat)
//   loop     exit loop (always allowed here; the queue needs its own tempo)
export function effectAllowedFor(kind: 'sweep' | 'washout' | 'blend' | 'dissolve' | 'chop' | 'loop', cur: Analysis, next: Analysis): boolean {
  if (kind === 'washout') return true;
  // Editorial like the washout. The queue separately requires the flagged
  // track's own measured tempo (a loop needs a bar length).
  if (kind === 'loop') return true;
  // Over a measured fade-out the chop's stabs are stabs of near-silence, and
  // over a sung ending it stutters a voice mid-word. Checked before the
  // analysed() pass-through: both are measured independently of bpm/key.
  if (kind === 'chop' && cur.ending === 'fade') return false;
  if (kind === 'chop' && cur.vocalTail === true) return false;
  if (!analysed(cur) || !analysed(next)) return true;
  const compat = mixCompat(cur, next);
  // blend (spectral handover) needs a compatible pair; between clashing tracks
  // the complementary-band trade just exposes the clash. dissolve is its mirror:
  // beatless glue for a measurable clash.
  if (kind === 'blend') return compat >= 0.4;
  if (kind === 'dissolve') return compat < 0.4;
  // sweep and chop are gear-change moves, wrong between locked tracks.
  return compat < 0.6;
}

// Gate period for the chop — one beat of the OUTGOING track's octave-safe
// pulse, HALVED into the stab-audible range. Unknown BPM → 0.5s (radio.liq's
// own fallback). Unlike the washout's echo tap the chop cuts ON the beat, so
// the gate must open at each beat start. Halve, never clamp (see
// washoutDelayFor).
export function chopPeriodFor(bpm: number | null): number {
  const folded = timingBpm(bpm);
  if (folded == null) return 0.5;
  let period = 60 / folded;
  while (period > 0.75) period = period / 2;
  while (period < 0.25) period = period * 2;
  return Math.round(period * 100) / 100;
}

// A flourish to fire across the blend, or null (the common case). Caller still
// gates on djMode, sfx.enabled and a cooldown. Names are built-in SFX
// (broadcast/sfx.ts).
export function transitionSfxFor(
  cur: Analysis,
  next: Analysis,
): 'whoosh' | 'drum-roll' | null {
  if (cur.bpm == null || next.bpm == null || cur.bpm <= 0) return null;
  const ratio = next.bpm / cur.bpm;
  // Only meaningful upward jumps, and not a half/double-time artefact.
  if (ratio < 1.18 || ratio >= 1.9) return null;
  return ratio >= 1.4 ? 'drum-roll' : 'whoosh';
}

// Target for a short tempo/key run: nudges BPM with the daypart's energy
// direction, holding the current key. null when the current track is
// un-analysed (nothing to anchor to).
export function pickRunTarget(
  current: Analysis,
  energy: { speed: number; register?: string },
): Analysis | null {
  if (current.bpm == null && current.key == null) return null;
  const dir = energy.speed > 1.0 ? 1 : energy.speed < 1.0 ? -1 : 0;
  const delta = 6 * dir; // ~6 BPM per step in the run's direction
  const bpm = current.bpm != null ? Math.max(50, current.bpm + delta) : null;
  return { bpm, key: current.key };
}
