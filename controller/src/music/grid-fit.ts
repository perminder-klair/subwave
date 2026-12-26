// The whole-track beat grid's FIT: from the beat and downbeat times a
// whole-track grid stores (music/whole-beat-grid.ts, Beat This!) to tempo
// segments, a bar line and the quality figures the trust rules read
// (fitted-grid-policy.ts). Pure: no database, no settings, no audio.
//
// Why a fit. The whole-track grid (#2496) stores the raw Beat This!
// timestamps and leaves every reading of them to the controller (music/mix.ts
// `stableGridPulse` and friends, window by window). A mix planner needs the
// whole-track reading: tempo segments, the bar line, and the quality figures a
// grid policy trusts or refuses on. Computing it here from stored timestamps
// reads every grid already measured, with no analyzer change and no schema
// version. Nothing on air reads it yet (fitted-grid.ts computes it on read);
// the Hybrid BPM check reads its tempo (fitGridTempo).
//
// The fit is pinned to the microsecond on the segments against a frozen set of
// beat lists and the answers a Python reference fit gave for them
// (scripts/fixtures/grid-fit-parity.json, checked by grid-fit-parity.ts), so
// a change to the code below shows up as a parity difference. That is why the
// code keeps the reference's arithmetic exactly: the same greedy tracker (a
// segment starts at a detected beat, predicts the next from its own
// least-squares line refitted on every hit, takes a beat within
// GRID_TOLERANCE_MS of a grid line, closes after GRID_BREAK_AFTER misses), the
// same fold of a grid fitted at a divisor of the beat, the same merge of a
// segment the beat came back on (each part keeping its own beat indices; a
// join whose line misses its beats refused), the same downbeat placement, and
// the same tie-breaks as numpy's (np.unique sorts, argmax takes the first) and
// Python's (round() is half-to-even).
//
// The half-bar case (Beat This! reading beat 1 and beat 3 alternately) needs
// one more input the timestamps do not hold: where the track's biggest
// low-end change (the drop) lands, a bass measurement on the audio. The case
// is decided here, once (`halfBarSegment`): `halfBarDropLine` names the grid
// line the analyzer measures the drop over (analyze_worker.py half_bar_drop,
// the `halfBarDrop` a grid stores), and `placeHalfBar` applies the choice to
// it. A grid in that case without a drop (none measured yet) keeps the
// model's majority phase with `downbeatPhase: null`, and fitted-grid-policy.ts
// holds its bars (the cautious direction). A 2-beat fit of 4/4 material is the
// same case read the other way and is folded into it first (THE TWO-BEAT
// FOLD, below). The parity answers are taken before those steps.

export const GRID_TOLERANCE_MS = 25;
export const GRID_BREAK_AFTER = 4;
export const GRID_MIN_SEGMENT_BEATS = 8;
export const GRID_MIN_BEATS = 16;
export const GRID_MIN_COVERAGE = 0.5;
// Same tempo within this ratio: a later segment that also lands on an earlier
// one's grid continues it (the beat came back after a breakdown).
export const GRID_SAME_TEMPO = 0.002;
// At least this share of the steps between hits being one multiple m (2..4)
// folds a grid fitted at a divisor of the beat.
export const GRID_FOLD_SHARE = 0.6;
// Every tolerance test is widened by this: a distance exactly on the
// tolerance reads the same in this fit and the reference whatever the
// floating-point noise of their line fits.
export const GRID_TIE_EPS_S = 1e-6;

// One fitted segment, in seconds (the fit's internal shape).
interface FitSegment {
  anchor: number;
  period: number;
  lastK: number;
  hits: number;
  ts: number[];
  ks: number[];
  downbeat: number | null;
}

export interface GridFit {
  segments: Array<{ anchorS: number; periodS: number; lastK: number; hits: number; downbeatS: number | null }>;
  beatsPerBar: number | null;
  coverage: number;
  residualS: number | null;
  downbeatAgreement: number | null;
  downbeatHalfbar: number | null;
  mainSegment: number;
  // Read as 4/4 from a 2-beat fit (foldTwoBeatBars).
  twoBeatFolded?: boolean;
}

// The fitted grid as integers: ms for times, µs for the period, the figures
// rounded as the reference rounds them.
export interface FittedGrid {
  bpm: number;
  beatsPerBar: number | null;
  segments: Array<{ anchorMs: number; periodUs: number; beats: number; downbeatMs: number | null }>;
  coverage: number;
  residualMs: number | null;
  downbeatAgreement: number | null;
  downbeatHalfbar: number | null;
  downbeatDropDb: number | null;
  downbeatPhase: 'drop' | 'majority' | null;
  mainShare: number | null;
  beatsDetected: number;
  decodedMs: number;
  // Present (true) only on a 2-beat fit re-read as 4/4 in the half-bar case
  // (foldTwoBeatBars).
  twoBeatFolded?: true;
  // The kicks measured on one segment's line (THE KICKS ON THE LINE, below),
  // present only when the stored measurement is on this fit's main segment.
  kickBeats?: { segment: number; hits: string };
}

// Python's round(): half to even.
export function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

// Python's round(x, n) for the reported figures. Python rounds the exact
// binary value half to even; the decimal shift here is exact for these
// magnitudes except at true ties, which the figures never hit in practice.
function roundTo(x: number, n: number): number {
  const m = 10 ** n;
  return roundHalfEven(x * m) / m;
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// numpy's unique + argmax: the most common value, the smallest on a tie, and
// its count.
function mode(xs: readonly number[]): { value: number; count: number } {
  const c = new Map<number, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  let value = NaN;
  let count = -1;
  for (const [v, n] of [...c.entries()].sort((a, b) => a[0] - b[0])) {
    if (n > count) { value = v; count = n; }
  }
  return { value, count };
}

// Least squares t = a + p*k (np.polyfit degree 1); p null under two points.
export function fitLine(ks: readonly number[], ts: readonly number[]): { a: number; p: number | null } {
  const n = ks.length;
  if (n < 2) return { a: ts[0], p: null };
  let sumK = 0;
  let sumT = 0;
  for (let i = 0; i < n; i++) { sumK += ks[i]; sumT += ts[i]; }
  return fitLineFrom(ks, ts, sumK, sumT);
}

// The same for a caller that grows its line a beat at a time and keeps the two
// sums, added in the same order: the same result to the last bit, for half the
// work of a refit per beat (a long mix holds the event loop on it).
export function fitLineFrom(ks: readonly number[], ts: readonly number[], sumK: number, sumT: number): { a: number; p: number | null } {
  const n = ks.length;
  const mk = sumK / n;
  const mt = sumT / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dk = ks[i] - mk;
    sxx += dk * dk;
    sxy += dk * (ts[i] - mt);
  }
  if (sxx === 0) return { a: ts[0], p: null };
  const p = sxy / sxx;
  return { a: mt - p * mk, p };
}

function foldSparseGrid(a: number, p: number, ks: number[], ts: number[], tol: number):
  { a: number; p: number; ks: number[]; ts: number[] } {
  const same = { a, p, ks, ts };
  if (ks.length < 3) return same;
  const steps = ks.slice(1).map((k, i) => k - ks[i]);
  const { value: m, count } = mode(steps);
  if (m < 2 || m > 4 || count / steps.length < GRID_FOLD_SHARE) return same;
  const phase = mode(ks.map((k) => ((k % m) + m) % m)).value;
  const keep = ks.map((k, i) => [k, ts[i]] as const).filter(([k]) => ((k % m) + m) % m === phase);
  if (keep.length < 2) return same;
  const k0 = keep[0][0];
  const nks = keep.map(([k]) => Math.floor((k - k0) / m));
  const nts = keep.map(([, t]) => t);
  const f1 = fitLine(nks, nts);
  if (!f1.p || f1.p <= 0) return same;
  const good = nks.map((k, i) => [k, nts[i]] as const).filter(([k, t]) => Math.abs(t - (f1.a + k * f1.p!)) <= tol + GRID_TIE_EPS_S);
  if (good.length < 2) return same;
  const f2 = fitLine(good.map(([k]) => k), good.map(([, t]) => t));
  // numpy's polyfit never returns None for two or more distinct points; keep
  // the first fit if this one degenerates.
  if (f2.p == null) return same;
  return { a: f2.a, p: f2.p, ks: good.map(([k]) => k), ts: good.map(([, t]) => t) };
}

function mergeResumedGrids(segs: FitSegment[], tol: number, joinAcrossMusic = false): FitSegment[] {
  let out: FitSegment[] = [];
  for (const s of segs) {
    let joined = false;
    // A join drops fewer beats, at any tempo, than the two parts it joins
    // hold: more is the music itself with its line moved, not a breakdown.
    let between = 0;
    for (let gi = out.length - 1; gi >= 0; gi--) {
      const g = out[gi];
      if (gi < out.length - 1) between += out[gi + 1].hits;
      if (!joinAcrossMusic && between >= g.hits + s.hits) continue;
      if (Math.abs(s.period / g.period - 1) > GRID_SAME_TEMPO) continue;
      const k = (s.anchor - g.anchor) / g.period;
      const kr = roundHalfEven(k);
      if (Math.abs(s.anchor - (g.anchor + kr * g.period)) > tol + GRID_TIE_EPS_S) continue;
      const ts = [...g.ts, ...s.ts];
      const ks = [...g.ks, ...s.ks.map((sk) => kr + sk)];
      const { a, p } = fitLine(ks, ts);
      if (!p || p <= 0) continue;
      if (median(ts.map((t, i) => Math.abs(t - (a + ks[i] * p)))) > tol + GRID_TIE_EPS_S) continue;
      const merged: FitSegment = {
        anchor: a, period: p, lastK: Math.max(...ks), hits: g.hits + s.hits, ts, ks, downbeat: null,
      };
      // Everything after g inside the merged span was the lost beat.
      out = [...out.slice(0, gi), merged];
      joined = true;
      break;
    }
    if (!joined) out.push(s);
  }
  return out;
}

// Each downbeat that sits on a segment's grid, as [segment index, beat index],
// in time order.
function placeDownbeats(
  segs: ReadonlyArray<{ anchorS: number; periodS: number; lastK: number }>,
  downbeats: readonly number[] | null,
  tolS: number,
): Array<[number, number]> {
  const db = [...(downbeats ?? [])].sort((x, y) => x - y);
  const placed: Array<[number, number]> = [];
  segs.forEach((s, si) => {
    const lo = s.anchorS - tolS - GRID_TIE_EPS_S;
    const hi = s.anchorS + s.lastK * s.periodS + tolS + GRID_TIE_EPS_S;
    for (const d of db) {
      if (d < lo || d > hi) continue;
      const k = roundHalfEven((d - s.anchorS) / s.periodS);
      if (Math.abs(d - (s.anchorS + k * s.periodS)) <= tolS + GRID_TIE_EPS_S) placed.push([si, k]);
    }
  });
  return placed;
}

function downbeatHalfbar(ks: readonly number[], bpb: number): number | null {
  if (bpb !== 4 || !ks.length) return null;
  const c = [0, 0, 0, 0];
  for (const k of ks) c[((k % bpb) + bpb) % bpb]++;
  let phi = 0;
  for (let q = 1; q < bpb; q++) if (c[q] > c[phi]) phi = q;
  return (c[phi] + c[(phi + 2) % bpb]) / ks.length;
}

// The fit: beat and downbeat times in SECONDS. Null with too few beats or a
// pulse the segments hold under GRID_MIN_COVERAGE of.
export function fitGrid(
  beats: readonly number[],
  downbeats: readonly number[] | null,
  tolS = GRID_TOLERANCE_MS / 1000,
  joinAcrossMusic = false,
): GridFit | null {
  const b = [...beats].sort((x, y) => x - y);
  const n = b.length;
  if (n < GRID_MIN_BEATS) return null;
  let segs: FitSegment[] = [];
  let i = 0;
  while (i < n - 1) {
    const start = i;
    const head: number[] = [];
    for (let j = i; j < Math.min(n, i + 9) - 1; j++) {
      const d = b[j + 1] - b[j];
      if (d > 0) head.push(d);
    }
    if (!head.length) { i += 1; continue; }
    let a = b[i];
    let p = median(head);
    let ks = [0];
    let ts = [b[i]];
    let sumK = 0;
    let sumT = b[i];
    let lastK = 0;
    let lastHit = i;
    let misses = 0;
    for (let j = i + 1; j < n; j++) {
      const tj = b[j];
      const k = roundHalfEven((tj - a) / p);
      if (k > lastK && Math.abs(tj - (a + k * p)) <= tolS + GRID_TIE_EPS_S) {
        ks.push(k);
        ts.push(tj);
        sumK += k;
        sumT += tj;
        lastK = k;
        lastHit = j;
        misses = 0;
        if (ks.length >= 4) {
          const f = fitLineFrom(ks, ts, sumK, sumT);
          if (f.p && f.p > 0) { a = f.a; p = f.p; }
        }
      } else {
        misses += 1;
        if (misses >= GRID_BREAK_AFTER) break;
      }
    }
    if (ks.length >= GRID_MIN_SEGMENT_BEATS) {
      const f = fitLine(ks, ts);
      if (f.p && f.p > 0) { a = f.a; p = f.p; }
      ({ a, p, ks, ts } = foldSparseGrid(a, p, ks, ts, tolS));
      lastK = ks[ks.length - 1];
      segs.push({ anchor: a, period: p, lastK, hits: ks.length, ts, ks, downbeat: null });
    }
    i = lastHit > start ? lastHit + 1 : start + 1;
  }
  segs = mergeResumedGrids(segs, tolS, joinAcrossMusic);
  const residuals: number[] = [];
  for (const s of segs) {
    for (const t of s.ts) residuals.push(Math.abs(t - (s.anchor + roundHalfEven((t - s.anchor) / s.period) * s.period)));
  }
  const hitsAll = segs.reduce((x, s) => x + s.hits, 0);
  if (!segs.length || hitsAll / n < GRID_MIN_COVERAGE) return null;

  // Downbeats on each segment's grid.
  const placed = placeDownbeats(segs.map((s) => ({ anchorS: s.anchor, periodS: s.period, lastK: s.lastK })), downbeats, tolS);
  let bpb: number | null = null;
  let agreement: number | null = null;
  if (placed.length >= 2) {
    const spacings: number[] = [];
    for (let q = 1; q < placed.length; q++) {
      const [s1, k1] = placed[q - 1];
      const [s2, k2] = placed[q];
      if (s1 === s2 && k2 - k1 >= 2 && k2 - k1 <= 7) spacings.push(k2 - k1);
    }
    if (spacings.length) bpb = mode(spacings).value;
  }
  if (bpb) {
    let hitTotal = 0;
    segs.forEach((s, si) => {
      const mods = placed.filter(([sj]) => sj === si).map(([, k]) => ((k % bpb!) + bpb!) % bpb!);
      if (!mods.length) { s.downbeat = null; return; }
      const { value: phase, count } = mode(mods);
      hitTotal += count;
      s.downbeat = s.anchor + phase * s.period;
    });
    agreement = hitTotal / placed.length;
  }
  let mainSi = 0;
  for (let q = 1; q < segs.length; q++) if (segs[q].lastK > segs[mainSi].lastK) mainSi = q;
  const halfbar = bpb ? downbeatHalfbar(placed.filter(([sj]) => sj === mainSi).map(([, k]) => k), bpb) : null;
  return {
    segments: segs.map((s) => ({ anchorS: s.anchor, periodS: s.period, lastK: s.lastK, hits: s.hits, downbeatS: s.downbeat })),
    beatsPerBar: bpb,
    coverage: hitsAll / n,
    residualS: residuals.length ? median(residuals) : null,
    downbeatAgreement: agreement,
    downbeatHalfbar: halfbar,
    mainSegment: mainSi,
  };
}

// The integer shape (FittedGrid), integers in ms (the period to the µs), the
// main tempo from the segment spanning the most time.
export function gridAnswer(fit: GridFit, beatsDetected: number, decodedS: number): FittedGrid {
  const segs = fit.segments.map((s) => ({
    anchorMs: roundHalfEven(s.anchorS * 1000),
    periodUs: roundHalfEven(s.periodS * 1_000_000),
    beats: s.lastK + 1,
    downbeatMs: s.downbeatS == null ? null : roundHalfEven(s.downbeatS * 1000),
  }));
  let main = segs[0];
  for (const s of segs) if ((s.beats - 1) * s.periodUs > (main.beats - 1) * main.periodUs) main = s;
  const mainSpanUs = (main.beats - 1) * main.periodUs;
  return {
    bpm: roundTo(60_000_000 / main.periodUs, 2),
    beatsPerBar: fit.beatsPerBar,
    segments: segs,
    coverage: roundTo(fit.coverage, 3),
    residualMs: fit.residualS == null ? null : roundTo(fit.residualS * 1000, 1),
    downbeatAgreement: fit.downbeatAgreement == null ? null : roundTo(fit.downbeatAgreement, 3),
    downbeatHalfbar: fit.downbeatHalfbar == null ? null : roundTo(fit.downbeatHalfbar, 3),
    downbeatDropDb: null,
    downbeatPhase: null,
    mainShare: decodedS > 0 ? roundTo(mainSpanUs / 1_000_000 / decodedS, 3) : null,
    beatsDetected,
    decodedMs: roundHalfEven(decodedS * 1000),
    ...(fit.twoBeatFolded ? { twoBeatFolded: true as const } : {}),
  };
}

// Why fitGrid found no grid for these detections. Too few
// to fit (`no-beat`, fitGrid's own GRID_MIN_BEATS test), else no constant
// tempo held GRID_MIN_COVERAGE of them (`no-steady-grid`): mostly played music
// whose tempo drifts a few BPM, its beats leaving a line held to the
// tolerance, rarely music with no pulse.
export type GridMissReason = 'no-beat' | 'no-steady-grid';
export function gridMissReason(beats: readonly unknown[]): GridMissReason {
  return beats.length < GRID_MIN_BEATS ? 'no-beat' : 'no-steady-grid';
}

// From a whole-track grid's timestamps (ms) to the fitted shape, or
// null when the fit finds no grid (gridMissReason says why).
export function fitWholeTrackGrid(g: {
  beatsMs: readonly number[]; downbeatsMs: readonly number[]; durationMs: number;
  halfBarDrop?: HalfBarDrop | null;
  kickBeats?: KickBeats | null;
}): FittedGrid | null {
  const fit = fitForBars(g);
  if (!fit) return null;
  const placed = g.halfBarDrop ? placeHalfBar(fit, g.halfBarDrop) : null;
  let ans = gridAnswer(fit, g.beatsMs.length, g.durationMs / 1000);
  if (placed) ans = { ...ans, downbeatDropDb: placed.dropDb, downbeatPhase: placed.phase };
  const m = fit.segments[fit.mainSegment];
  if (g.kickBeats && m && sameKickLine(g.kickBeats, lineOf(m))) ans = { ...ans, kickBeats: { segment: fit.mainSegment, hits: g.kickBeats.hits } };
  return ans;
}

// The tempo reading the Hybrid BPM check compares a Basic Track BPM with
// (hybrid-track-observation.ts): the same fit, its longest segment's tempo and
// how much of the track runs at it. Catalogue BPM never moves a beat or bar.
// It keeps the join its limits were chosen on, which may drop more beats than
// the two parts hold (`joinAcrossMusic`): without it, about 4 % more grids pass
// those limits, mostly of played music whose tempo drifts.
export function fitGridTempo(beatsMs: readonly number[], durationMs: number) {
  const fit = durationMs > 0 ? fitGrid(beatsMs.map((ms) => ms / 1000), null, undefined, true) : null;
  if (!fit) return null;
  const segments = fit.segments.map((s) => {
    const periodUs = roundHalfEven(s.periodS * 1_000_000);
    return { bpm: 60_000_000 / periodUs, spanMs: s.lastK * periodUs / 1000 };
  });
  const main = segments.reduce((a, s) => s.spanMs > a.spanMs ? s : a);
  const bpm = roundTo(main.bpm, 2);
  const steadyMs = segments.reduce((sum, s) => sum + (Math.abs(s.bpm / bpm - 1) <= 0.04 ? s.spanMs : 0), 0);
  return {
    bpm, coverage: roundTo(fit.coverage, 3), steadyShare: Math.min(1, steadyMs / durationMs),
    segmentCount: segments.length, mainShare: main.spanMs / durationMs,
  };
}

// The drop for a grid in the half-bar case, measured on the audio: the beat
// where the biggest low-end change lands and its jump in dB (null: none found).
export interface HalfBarDrop { beatMs: number | null; jumpDb: number | null }

// The half-bar case's edges, the same values as fitted-grid-policy.ts's
// minDownbeatAgreement, minHalfbar and minDropDb.
const HALF_BAR_MAX_AGREEMENT = 0.75;
const HALF_BAR_MIN_SHARE = 0.9;
const HALF_BAR_MIN_DROP_DB = 15;

// The half-bar choice on the fit, in place: only in the half-bar case (4/4,
// agreement under 0.75, half-bar at or over 0.9, on the 3-place values), with
// a drop measured on the audio. A clear drop (jump >= 15 dB) at beat d
// after the majority bar line keeps it on d mod 4 = 0 or 3 and moves it two
// beats on 1 or 2 ('drop'); no clear drop keeps the majority ('majority').
// Null outside the case, and the fit untouched.
export function placeHalfBar(fit: GridFit, drop: HalfBarDrop): { phase: 'drop' | 'majority'; dropDb: number | null } | null {
  const m = halfBarSegment(fit);
  if (!m || m.downbeatS == null) return null;
  const majority = ((roundHalfEven((m.downbeatS - m.anchorS) / m.periodS) % 4) + 4) % 4;
  const dropDb = drop.jumpDb;
  if (!halfBarDropClear(drop) || drop.beatMs == null) return { phase: 'majority', dropDb };
  const dropK = roundHalfEven((drop.beatMs / 1000 - m.anchorS) / m.periodS);
  const d = (((dropK - majority) % 4) + 4) % 4;
  if (d === 1 || d === 2) m.downbeatS = m.anchorS + ((majority + 2) % 4) * m.periodS;
  return { phase: 'drop', dropDb };
}

// A drop clear enough to place the bar line: found, with a jump of at least
// 15 dB. A weaker one keeps the majority and the bars held: weak drops were
// where the blind listening tests found the wrong bar lines.
export function halfBarDropClear(drop: HalfBarDrop): boolean {
  return drop.beatMs != null && drop.jumpDb != null && drop.jumpDb >= HALF_BAR_MIN_DROP_DB;
}

// The fit's main segment when the grid is in the half-bar case (4/4,
// agreement under 0.75, half-bar at or over 0.9, on the 3-place values, a
// placed downbeat), else null. The one place the case is decided: the drop is
// asked for (halfBarDropLine) and applied (placeHalfBar) on the same answer.
function halfBarSegment(fit: GridFit): GridFit['segments'][number] | null {
  const agreement = fit.downbeatAgreement;
  const halfbar = fit.downbeatHalfbar;
  if (fit.beatsPerBar !== 4 || agreement == null || halfbar == null
    || roundTo(agreement, 3) >= HALF_BAR_MAX_AGREEMENT || roundTo(halfbar, 3) < HALF_BAR_MIN_SHARE) return null;
  const m = fit.segments[fit.mainSegment];
  return m && m.downbeatS != null ? m : null;
}

// The grid line the drop is measured over, for a whole-track grid in the
// half-bar case: the main segment's anchor and period in seconds and its last
// beat index, so the analyzer walks anchorS + periodS * k, k = 0 .. lastK, the
// beats placeHalfBar reads the drop against. Null outside the case (no drop
// is ever measured there) and when the fit finds no grid.
export interface HalfBarDropLine { anchorS: number; periodS: number; lastK: number }
export function halfBarDropLine(g: { beatsMs: readonly number[]; downbeatsMs: readonly number[] }): HalfBarDropLine | null {
  const fit = fitForBars(g);
  const m = fit ? halfBarSegment(fit) : null;
  return m ? { anchorS: m.anchorS, periodS: m.periodS, lastK: m.lastK } : null;
}

// THE TWO-BEAT FOLD. Beat This! reads some 4/4 tracks with its downbeats on
// beat 1 and beat 3 so evenly that the fit's most common downbeat spacing is
// two beats, and it settles on 2 beats a bar: the half-bar case read the other
// way. On a station's stored grids every such fit of a 4/4 club track,
// read in fours on its main segment, put 0.86 to 1.00 of its downbeats on one
// phase or the one two beats away, with spacings of 2 and 4 beats nearly tied
// (between one four for every two twos and one for one); its bar line then
// needs the drop like any half-bar grid. So a 2-beat fit is re-read as 4/4 (beats per bar 4, each
// segment's downbeat on its most common phase in fours, the agreement and
// half-bar share in fours) when, on that reading, it is in the half-bar case
// (agreement under 0.75, half-bar share at least 0.9: halfBarSegment's own
// edges) AND its main segment shows the four-beat bar: at least
// TWO_BEAT_FOLD_MIN_FOUR_SHARE of its 2- and 4-beat downbeat spacings are 4
// beats. A genuine 2/4 reading (every downbeat two beats on, no four) stays
// as fitted, and so does a 3/4 or any other metre (never 2 beats a bar). Across
// 75,040 stored grids, 6,708 fit at 2 beats a bar; 2,726 of them fold. Every
// one of the 4/4 club tracks above with a half-bar share of at least 0.9 had
// a four-beat share of 0.34 or more; the edge sits below it.
//
// A step after the fit, like placeHalfBar, so the reference parity is taken
// before it; fitForBars is the one entry both the drop's line
// (halfBarDropLine) and the fitted grid (fitWholeTrackGrid) read, so a folded
// grid asks for its drop and is placed by it like any half-bar grid.
export const TWO_BEAT_FOLD_MIN_FOUR_SHARE = 0.25;

// The 2-beat fit re-read as 4/4 in place (header), or left alone. True when
// folded.
export function foldTwoBeatBars(fit: GridFit, downbeats: readonly number[] | null, tolS = GRID_TOLERANCE_MS / 1000): boolean {
  if (fit.beatsPerBar !== 2) return false;
  const placed = placeDownbeats(fit.segments, downbeats, tolS);
  if (!placed.length) return false;
  const mainKs = placed.filter(([si]) => si === fit.mainSegment).map(([, k]) => k);
  let twos = 0;
  let fours = 0;
  for (let q = 1; q < mainKs.length; q++) {
    const step = mainKs[q] - mainKs[q - 1];
    if (step === 2) twos++;
    else if (step === 4) fours++;
  }
  if (twos + fours === 0 || fours / (twos + fours) < TWO_BEAT_FOLD_MIN_FOUR_SHARE) return false;
  const halfbar = downbeatHalfbar(mainKs, 4);
  let hitTotal = 0;
  const phases = fit.segments.map((_, si) => {
    const mods = placed.filter(([sj]) => sj === si).map(([, k]) => ((k % 4) + 4) % 4);
    if (!mods.length) return null;
    const { value, count } = mode(mods);
    hitTotal += count;
    return value;
  });
  const agreement = hitTotal / placed.length;
  if (halfbar == null || roundTo(agreement, 3) >= HALF_BAR_MAX_AGREEMENT || roundTo(halfbar, 3) < HALF_BAR_MIN_SHARE) return false;
  fit.segments.forEach((sg, si) => {
    const ph = phases[si];
    sg.downbeatS = ph == null ? null : sg.anchorS + ph * sg.periodS;
  });
  fit.beatsPerBar = 4;
  fit.downbeatAgreement = agreement;
  fit.downbeatHalfbar = halfbar;
  fit.twoBeatFolded = true;
  return true;
}

// The fit the bars are read from: fitGrid, then the two-beat fold (header).
function fitForBars(g: { beatsMs: readonly number[]; downbeatsMs: readonly number[] }): GridFit | null {
  const downbeats = g.downbeatsMs.map((ms) => ms / 1000);
  const fit = fitGrid(g.beatsMs.map((ms) => ms / 1000), downbeats);
  if (fit) foldTwoBeatBars(fit, downbeats);
  return fit;
}

// THE KICKS ON THE LINE. Where the bars are held only for their downbeat
// phase, the beat the kick comes back on after a break can say which beat
// starts the bar (bar-phase-policy.ts). The analyzer measures it with the
// drop, on the same line (analyze_worker.py beat_kicks): the fit's main
// segment, one "1" or "0" per beat k = 0 .. lastK. The grid stores it as
// `kickBeats`, with the line it was measured on (anchor in ms and period in
// µs, rounded as gridAnswer rounds them), and the fit carries it only while
// its main segment is still that line: a fit that moved reads no kicks.
export interface KickBeats { anchorMs: number; periodUs: number; hits: string }

// The line any evidence is measured over: the fit's main segment, or null
// when the fit finds no grid.
export function mainSegmentLine(g: { beatsMs: readonly number[]; downbeatsMs: readonly number[] }): HalfBarDropLine | null {
  const fit = fitForBars(g);
  const m = fit ? fit.segments[fit.mainSegment] : null;
  return m ? { anchorS: m.anchorS, periodS: m.periodS, lastK: m.lastK } : null;
}

// A line as the grid stores it with its kicks.
export function kickLineOf(line: HalfBarDropLine): { anchorMs: number; periodUs: number; beats: number } {
  return { anchorMs: roundHalfEven(line.anchorS * 1000), periodUs: roundHalfEven(line.periodS * 1_000_000), beats: line.lastK + 1 };
}

const lineOf = (m: GridFit['segments'][number]): HalfBarDropLine => ({ anchorS: m.anchorS, periodS: m.periodS, lastK: m.lastK });

// Whether stored kicks were measured on this line.
export function sameKickLine(kicks: KickBeats, line: HalfBarDropLine): boolean {
  const l = kickLineOf(line);
  return kicks.anchorMs === l.anchorMs && kicks.periodUs === l.periodUs && kicks.hits.length === l.beats;
}
