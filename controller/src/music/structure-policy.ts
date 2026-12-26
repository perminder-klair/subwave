// Where a track's main part starts and ends, from its measured bars
// (bar-structure.ts). Pure: the stored per-bar arrays in, bar numbers out
// (1-based, bar 1 = the first bar line of the track's own grid).
//
// Why: a DJ mixes the outgoing track out after its LAST hard kick, and brings
// the incoming one in N bars before its FIRST, its bass punched in on that
// kick. The points are rules, never stored, so a rule change re-reads nothing.
// Nothing on air reads them yet.
//
// The rules, validated by ear:
//   - a FULL bar is a full section: hard kick (kick >= HARD_KICK_DB), bass
//     present, mids (>= FULL_MID_DB) and a kick on at least FULL_MIN_KICKS
//     beats. Up to FILL_BARS non-full bars between two full ones are a fill and
//     count as full; three in a row break the run. A drum fill at the end of a
//     phrase is often two bars long (the kick dropped 7-11 dB): a one-bar
//     tolerance split such a track's main sections into runs of 14-15 bars,
//     none long enough to count, and put its first hard kick after the last
//     breakdown, minutes into the record.
//   - the full section starts at the first run of >= FULL_RUN_BARS full bars
//     (`fullSectionStart`) and ends at the last bar of the last such run
//     (`lastHardKick`). `firstFullPhrase` and `lastFullPhrase` are the same two
//     ends for runs of a single phrase (PHRASE_BARS): a shorter groove before
//     or after the full section that a phrase placement must not skip.
//   - the first hard kick is where the kick RETURNS: the bar after the last
//     dip (>= DIP_MIN_BARS consecutive bars with the kick below HARD_KICK_DB)
//     within the DIP_LOOKBACK_BARS bars before the full section; with no such
//     dip it is the full section's first bar. A 1-2 bar fill is no dip. On a
//     track whose kick lands before its mids fill out (a long build), this
//     puts the hard kick where a DJ hears it, not where the arrangement fills.
//   - intro = the bars before the first hard kick, outro = the bars after the
//     last one.
// Levels are dB against the track's own loud bars, stored as the 0.5 dB step at
// or below the measurement, so `>=` a threshold on that step is exact, and
// "bass above -12 dB" reads as a stored step >= -12.

export const HARD_KICK_DB = -4;
export const FULL_BASS_DB = -12;
export const FULL_MID_DB = -5.5;
export const FULL_MIN_KICKS = 3;
export const FULL_RUN_BARS = 16;
export const FILL_BARS = 2;
export const DIP_LOOKBACK_BARS = 24;
export const DIP_MIN_BARS = 4;
export const PHRASE_BARS = 8;

// The per-bar arrays the rules read (schemas/beat-grid.ts BarStructure).
export interface StructureRuleInput {
  kick: readonly number[];   // kick level, dB vs the loud bars
  kicks: readonly number[];  // beats of the bar with a kick hit
  bass: readonly number[];   // 40-120 Hz between the kicks, dB
  mid: readonly number[];    // 250 Hz-4 kHz, dB
}

export interface StructurePoints {
  bars: number;
  fullSectionStart: number | null;
  firstHardKick: number | null;
  lastHardKick: number | null;
  firstFullPhrase: number | null;
  lastFullPhrase: number | null;
  // Bars before the first hard kick, counted from the first bar of the trusted
  // line, not from the start of the audio: a line that starts late (a beatless
  // opening) makes the intro read shorter than it is.
  introBars: number | null;
  outroBars: number | null;
}

const barCount = (b: StructureRuleInput) => Math.min(b.kick.length, b.kicks.length, b.bass.length, b.mid.length);

// The bars that meet the full levels on their own, no fill tolerance. Index
// i = bar i + 1. A phrase exit reads them to tell an
// outro.
export function rawFullBars(b: StructureRuleInput): boolean[] {
  const n = barCount(b);
  const raw: boolean[] = [];
  for (let i = 0; i < n; i++) {
    raw.push(b.kick[i] >= HARD_KICK_DB && b.bass[i] >= FULL_BASS_DB && b.mid[i] >= FULL_MID_DB && b.kicks[i] >= FULL_MIN_KICKS);
  }
  return raw;
}

// Full-section bars, the fill tolerance applied: a gap of at most FILL_BARS
// non-full bars with a full bar on each side counts as full. Index i = bar i + 1.
export function fullBars(b: StructureRuleInput): boolean[] {
  const n = barCount(b);
  const raw = rawFullBars(b);
  const full = raw.slice();
  for (let i = 0; i < n;) {
    if (raw[i]) { i++; continue; }
    let j = i;
    while (j < n && !raw[j]) j++;
    if (i > 0 && j < n && j - i <= FILL_BARS) full.fill(true, i, j);
    i = j;
  }
  return full;
}

// Runs of >= `min` full bars, as [first, last] indices (0-based).
function fullRuns(full: readonly boolean[], min: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < full.length;) {
    if (!full[i]) { i++; continue; }
    let j = i;
    while (j < full.length && full[j]) j++;
    if (j - i >= min) runs.push([i, j - 1]);
    i = j;
  }
  return runs;
}

export function structurePoints(b: StructureRuleInput): StructurePoints {
  const n = barCount(b);
  const full = fullBars(b);
  const runs = fullRuns(full, FULL_RUN_BARS);
  if (!runs.length) {
    return { bars: n, fullSectionStart: null, firstHardKick: null, lastHardKick: null, firstFullPhrase: null, lastFullPhrase: null, introBars: null, outroBars: null };
  }
  const main = runs[0][0];
  // The dips (kick below the hard level) in the look-back window, as runs.
  const dips: Array<[number, number]> = [];
  for (let i = Math.max(0, main - DIP_LOOKBACK_BARS); i < main; i++) {
    if (!(b.kick[i] < HARD_KICK_DB)) continue;
    const last = dips[dips.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else dips.push([i, i]);
  }
  const real = dips.filter(([a, z]) => z - a + 1 >= DIP_MIN_BARS);
  const first = real.length ? real[real.length - 1][1] + 1 : main;
  const last = runs[runs.length - 1][1];
  const phrases = fullRuns(full, PHRASE_BARS);
  return {
    bars: n,
    fullSectionStart: main + 1,
    firstHardKick: first + 1,
    lastHardKick: last + 1,
    firstFullPhrase: phrases[0][0] + 1,
    lastFullPhrase: phrases[phrases.length - 1][1] + 1,
    introBars: first,
    outroBars: n - 1 - last,
  };
}

// Where bar `bar` (1-based) starts, ms, through the stored runs
// ([startMs, barUs, count]: `count` equal bars from `startMs`). null outside.
export function barStartMs(runs: ReadonlyArray<readonly [number, number, number]>, bar: number): number | null {
  if (!Number.isInteger(bar) || bar < 1) return null;
  let i = bar - 1;
  for (const [start, barUs, count] of runs) {
    if (i < count) return start + (i * barUs) / 1000;
    i -= count;
  }
  return null;
}
