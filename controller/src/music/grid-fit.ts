// Tempo-only adaptation of Lefuneste83/subwave's controller/src/music/grid-fit.ts
// (MIT, Copyright (c) 2026 Parminder Klair, see LICENSE). Blob 1f4c9d56f79789252acc87e3d1b2e6ba804b518e.
// Fit the verified #2496 beat times. Catalogue BPM never moves a beat or bar.
const GRID_TOLERANCE_MS = 25;
const GRID_BREAK_AFTER = 4;
const GRID_MIN_SEGMENT_BEATS = 8;
const GRID_MIN_BEATS = 16;
const GRID_MIN_COVERAGE = 0.5;
// Same tempo within this ratio: a later segment that also lands on an earlier
// one's grid continues it (the beat came back after a breakdown).
const GRID_SAME_TEMPO = 0.002;
// At least this share of the steps between hits being one multiple m (2..4)
// folds a grid fitted at a divisor of the beat.
const GRID_FOLD_SHARE = 0.6;
// Match the tolerance in the reference fitter.
// a distance exactly on the tolerance reads the same in both fits whatever
// the floating-point noise of their line fits.
const GRID_TIE_EPS_S = 1e-6;

// One fitted segment, in seconds (the analyzer's internal shape).
interface FitSegment {
  anchor: number;
  period: number;
  lastK: number;
  hits: number;
  ts: number[];
  ks: number[];
}

// Python's round(): half to even.
function roundHalfEven(x: number): number {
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
function fitLine(ks: readonly number[], ts: readonly number[]): { a: number; p: number | null } {
  const n = ks.length;
  if (n < 2) return { a: ts[0], p: null };
  let mk = 0;
  let mt = 0;
  for (let i = 0; i < n; i++) { mk += ks[i]; mt += ts[i]; }
  mk /= n;
  mt /= n;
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

function mergeResumedGrids(segs: FitSegment[], tol: number): FitSegment[] {
  let out: FitSegment[] = [];
  for (const s of segs) {
    let joined = false;
    for (let gi = out.length - 1; gi >= 0; gi--) {
      const g = out[gi];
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
        anchor: a, period: p, lastK: Math.max(g.lastK, kr + s.lastK), hits: g.hits + s.hits, ts, ks,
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

// A new segment starts after four consecutive misses. Index gaps permit
// skipped beats without slowing the fit. The longest span sets the tempo.
export function fitGridTempo(beatsMs: readonly number[], durationMs: number) {
  const tolS = GRID_TOLERANCE_MS / 1000;
  const b = beatsMs.map(ms => ms / 1000);
  const n = b.length;
  if (durationMs <= 0 || n < GRID_MIN_BEATS) return null;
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
    let lastK = 0;
    let lastHit = i;
    let misses = 0;
    for (let j = i + 1; j < n; j++) {
      const tj = b[j];
      const k = roundHalfEven((tj - a) / p);
      if (k > lastK && Math.abs(tj - (a + k * p)) <= tolS + GRID_TIE_EPS_S) {
        ks.push(k);
        ts.push(tj);
        lastK = k;
        lastHit = j;
        misses = 0;
        if (ks.length >= 4) {
          const f = fitLine(ks, ts);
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
      segs.push({ anchor: a, period: p, lastK, hits: ks.length, ts, ks });
    }
    i = lastHit > start ? lastHit + 1 : start + 1;
  }
  segs = mergeResumedGrids(segs, tolS);

  const hits = segs.reduce((sum, s) => sum + s.hits, 0);
  if (!segs.length || hits / n < GRID_MIN_COVERAGE) return null;
  const segments = segs.map(s => {
    const periodUs = roundHalfEven(s.period * 1_000_000);
    return { bpm: 60_000_000 / periodUs, spanMs: s.lastK * periodUs / 1000 };
  });
  const main = segments.reduce((a, s) => s.spanMs > a.spanMs ? s : a);
  const bpm = roundTo(main.bpm, 2);
  const steadyMs = segments.reduce((sum, s) => sum + (Math.abs(s.bpm / bpm - 1) <= .04 ? s.spanMs : 0), 0);
  return {
    bpm, coverage: roundTo(hits / n, 3), steadyShare: Math.min(1, steadyMs / durationMs),
    segmentCount: segments.length, mainShare: main.spanMs / durationMs,
  };
}
