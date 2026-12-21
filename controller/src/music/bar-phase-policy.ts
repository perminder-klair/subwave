// Which beat starts the bar, read from where the kick comes back. Pure: it
// reads the per-beat kicks measured on a grid line (analyze_worker.py
// beat_kicks, stored on the grid as `kickBeats`) and answers; the trust rules
// (fitted-grid-policy.ts, the kick case, behind `barsFromKicks`) act on it.
//
// The yardstick. Take every place the kick comes back after a break: at least
// ENTRY_SIDE_BARS bars with at most one kick, a transition bar, then at least
// ENTRY_SIDE_BARS bars of four kicks. On the right bar line the transition bar
// holds four kicks (a clean entry). On a line two beats off it holds exactly
// two (a straddle); one beat off, three. A transition bar of 0 or 1 is the same
// clean entry seen one bar early, so only 2, 3 and 4 are counted. Exits mirror
// this but are noisy (producers drop the kick for the last two beats of a
// phrase), so only entries are read. Calibrated on a station's measured bar
// lines: it flags 0.8 % of the best lines (downbeat agreement >= 0.95) and
// more at every step down in confidence, and it matched all 28 bar lines its
// operator judged by ear.
//
// A phase is a bar line moved by k beats (0..3) from the line the kicks were
// grouped on. Its score is its clean entries, straddles and one-beat entries.
// Bar counts alone cannot tell the right line from one a beat LATE: on the
// late line the kick's first beat is the last beat of the bar before, which
// then counts one kick (still "quiet"), and the transition bar four. With the
// per-beat masks that case is told apart: a transition bar of four whose
// previous bar ends on a kick is a one-beat entry, not a clean one. The
// per-bar masks (4 bits, beat 0 = bit 0) let every phase be scored from one
// measurement: the bars of phase k are the beats regrouped from beat k of
// each run (the last bar of a run is left out, it has no next bar to borrow
// from).
//
// The rule. A phase wins when it has >= MIN_CLEAN clean entries, at least
// MARGIN times every other competing phase's clean entries, and at least
// MARGIN times its own straddles plus one-beat entries. Otherwise nothing is
// decided (held). Who competes:
//   - 'halfbar' (the model's downbeats split between beat 1 and beat 3, no
//     clear drop to place the line): the line as fitted and two beats on;
//   - 'phase' (downbeat agreement under the gate, not the half-bar case): all
//     four.
//
// A one-beat move is never trusted (TRUSTED_SHIFTS). The kicks may still pick
// a line one beat from the fitted one, but that verdict holds the bars rather
// than moving them: in a blind listening test the two-beat moves were heard
// right 10 of 10 times and the one-beat moves only 8 of 10, and a mix one beat
// off is worse than the plain beat mix a held track gets. `trustedShift` is
// the one place this is decided.

export const BAR_PHASE_RULE = {
  entrySideBars: 4,  // quiet bars before, full bars after the transition bar
  quietMaxKicks: 1,
  fullKicks: 4,
  minClean: 2,
  margin: 2,
} as const;

// The moves a kick verdict may make: confirm the line, or move it two beats.
export const TRUSTED_SHIFTS: readonly number[] = [0, 2];
export const trustedShift = (shift: number | null | undefined): boolean =>
  shift != null && TRUSTED_SHIFTS.includes(shift);

export type KickGroup = 'halfbar' | 'phase';

// The phases each group lets compete (header).
export const COMPETING: Record<KickGroup, readonly number[]> = {
  halfbar: [0, 2],
  phase: [0, 1, 2, 3],
};

// A run of whole bars: [start ms, bar length µs, bar count].
export type BarRun = [number, number, number];

export interface KickBars {
  runs: readonly BarRun[];
  // Per bar, a 4-bit mask of the beats carrying a kick (beat 0 = bit 0).
  beatKicks: readonly number[];
}

export interface PhaseScore {
  phase: number;
  clean: number;      // transition bar of 4
  straddle: number;   // of 2: the line two beats off
  oneBeat: number;    // of 3: one beat off
}

export interface BarPhaseVerdict {
  // The winning phase (beats to move the line by), or null: held.
  shift: number | null;
  // The phase the scores elect, trusted or not (null: none).
  winner: number | null;
  scores: PhaseScore[];
  why: string;
}

// The kick counts of every transition bar (2, 3 or 4) of the entries in a
// per-bar kick list (header, the yardstick). With the bars' masks, a
// transition bar of four whose previous bar ends on a kick (bit 3) is the line
// a beat late: LATE_ENTRY.
export const LATE_ENTRY = -1;
export function entryTransitions(kicks: readonly number[], masks?: readonly number[]): number[] {
  const { entrySideBars: n, quietMaxKicks, fullKicks } = BAR_PHASE_RULE;
  const out: number[] = [];
  const all = (a: number, b: number, ok: (v: number) => boolean) => {
    for (let j = a; j <= b; j++) if (j < 0 || j >= kicks.length || !ok(kicks[j])) return false;
    return true;
  };
  for (let i = n; i < kicks.length - n; i++) {
    if (all(i - n, i - 1, (v) => v <= quietMaxKicks) && all(i + 1, i + n, (v) => v >= fullKicks)) {
      const t = Math.min(fullKicks, kicks[i]);
      if (t === fullKicks && masks && (masks[i - 1] & 8)) out.push(LATE_ENTRY);
      else if (t >= 2) out.push(t);
    }
  }
  return out;
}

export const popcount4 = (m: number) => ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1));

// The per-bar masks of phase k (header): the beats regrouped from beat k of
// each run, concatenated over the runs.
export function phaseBarMasks(beatKicks: readonly number[], runs: readonly BarRun[], k: number): number[] {
  const out: number[] = [];
  let at = 0;
  for (const [, , count] of runs) {
    const masks = beatKicks.slice(at, at + count);
    at += count;
    if (k === 0) {
      out.push(...masks);
      continue;
    }
    for (let j = 0; j + 1 < masks.length; j++) {
      // Beats k..3 of bar j, then beats 0..k-1 of bar j+1.
      out.push((masks[j] >> k) | ((masks[j + 1] & ((1 << k) - 1)) << (4 - k)));
    }
  }
  return out;
}

function scoreOf(phase: number, transitions: readonly number[]): PhaseScore {
  let clean = 0;
  let straddle = 0;
  let oneBeat = 0;
  for (const t of transitions) {
    if (t === 4) clean += 1;
    else if (t === 3 || t === LATE_ENTRY) oneBeat += 1;
    else if (t === 2) straddle += 1;
  }
  return { phase, clean, straddle, oneBeat };
}

// Every competing phase's score.
export function scorePhases(bars: KickBars, group: KickGroup): PhaseScore[] {
  return COMPETING[group].map((k) => {
    const m = phaseBarMasks(bars.beatKicks, bars.runs, k);
    return scoreOf(k, entryTransitions(m.map(popcount4), m));
  });
}

// The winning phase of a set of scores (header, the rule), or null.
export function winningPhase(scores: readonly PhaseScore[]): number | null {
  const { minClean, margin } = BAR_PHASE_RULE;
  for (const s of scores) {
    if (s.clean < minClean) continue;
    if (s.clean < margin * (s.straddle + s.oneBeat)) continue;
    if (scores.some((o) => o.phase !== s.phase && s.clean < margin * o.clean)) continue;
    return s.phase;
  }
  return null;
}

// The bar line the kicks choose for bars grouped on a line of `group`
// (header). `shift` is relative to that line.
export function resolveBarPhase(bars: KickBars | null | undefined, group: KickGroup): BarPhaseVerdict {
  if (!bars || !bars.beatKicks.length) return { shift: null, winner: null, scores: [], why: 'no kick measurement' };
  const scores = scorePhases(bars, group);
  const won = winningPhase(scores);
  const total = scores.reduce((n, s) => n + s.clean + s.straddle + s.oneBeat, 0);
  if (won != null && !trustedShift(won)) {
    return { shift: null, winner: won, scores,
      why: `the kicks put the line one beat ${won === 1 ? 'later' : 'earlier'}: a one-beat move is not trusted` };
  }
  const why = won != null
    ? (won === 0 ? 'the kicks confirm the line' : `the kicks put the line ${won} beats later`)
    : total === 0 ? 'no kick entry' : 'the kick entries do not agree on one line';
  return { shift: won, winner: won, scores, why };
}

// The whole bars of a per-beat kick string ("1"/"0" per beat of one line,
// beat 0 at `startMs`, `periodUs` apart), grouped from beat `first`: one run.
export function kickBarsOf(hits: string, first: number, startMs: number, periodUs: number): KickBars {
  const beatKicks: number[] = [];
  for (let j = first; j + 3 < hits.length; j += 4) {
    let m = 0;
    for (let b = 0; b < 4; b++) if (hits[j + b] === '1') m |= 1 << b;
    beatKicks.push(m);
  }
  return { runs: [[Math.round(startMs + (first * periodUs) / 1000), periodUs * 4, beatKicks.length]], beatKicks };
}

// The scores as one short report cell: `+0 c3 s0 o1 | +2 c0 s3 o1`.
export function formatScores(scores: readonly PhaseScore[]): string {
  return scores.map((s) => `+${s.phase} c${s.clean} s${s.straddle} o${s.oneBeat}`).join(' | ');
}
