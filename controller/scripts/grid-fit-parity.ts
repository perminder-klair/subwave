// Checks the controller's grid fit (src/music/grid-fit.ts) against a corpus
// of beat lists with the answers a Python reference fit gave for them, and
// prints every difference. The committed corpus
// (scripts/fixtures/grid-fit-parity.json) is frozen: it is a regression
// oracle, so a change to the fit's arithmetic shows up here. `npm test --
// grid-fit` runs compareCase over it; by hand:
//
//   npx tsx scripts/grid-fit-parity.ts scripts/fixtures/grid-fit-parity.json [--show N]
//
// Exit 0 when every case matches: the same pulse found or not, the same
// segments to the µs (anchor, period, beats, downbeat), the same beats per
// bar, and the figures (bpm, coverage, residual, agreement, half-bar, main
// share) within their last reported digit.

import { readFileSync } from 'node:fs';
import { fitGrid, gridAnswer, type FittedGrid } from '../src/music/grid-fit.js';

export interface ParityCase {
  name: string;
  beats: number[];
  downbeats: number[] | null;
  durationS: number;
  expected: Record<string, unknown> | null;
}

const FIGURES: Array<[keyof FittedGrid, string, number]> = [
  ['bpm', 'bpm', 0.01],
  ['coverage', 'coverage', 0.001],
  ['residualMs', 'residual_ms', 0.1],
  ['downbeatAgreement', 'downbeat_agreement', 0.001],
  ['downbeatHalfbar', 'downbeat_halfbar', 0.001],
  ['mainShare', 'main_share', 0.001],
];

export function compareCase(c: ParityCase): string[] {
  const fit = fitGrid(c.beats, c.downbeats);
  const got = fit ? gridAnswer(fit, c.beats.length, c.durationS) : null;
  const exp = c.expected;
  if (!exp || !got) return !exp === !got ? [] : [`pulse: python ${exp ? 'found' : 'none'}, ts ${got ? 'found' : 'none'}`];
  const diffs: string[] = [];
  const segs = exp.segments as FittedGrid['segments'];
  if (JSON.stringify(segs) !== JSON.stringify(got.segments)) {
    diffs.push(`segments: python ${JSON.stringify(segs).slice(0, 300)} ts ${JSON.stringify(got.segments).slice(0, 300)}`);
  }
  if ((exp.beats_per_bar ?? null) !== got.beatsPerBar) diffs.push(`beatsPerBar: python ${exp.beats_per_bar} ts ${got.beatsPerBar}`);
  for (const [k, pk, tol] of FIGURES) {
    const a = exp[pk] as number | null;
    const b = got[k] as number | null;
    if ((a == null) !== (b == null) || (a != null && b != null && Math.abs(a - b) > tol + 1e-9)) {
      diffs.push(`${k}: python ${a} ts ${b}`);
    }
  }
  return diffs;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  const file = process.argv[2];
  const show = Number(process.argv[process.argv.indexOf('--show') + 1]) || 10;
  const { cases } = JSON.parse(readFileSync(file, 'utf8')) as { cases: ParityCase[] };
  let bad = 0;
  for (const c of cases) {
    const d = compareCase(c);
    if (d.length) {
      bad++;
      if (bad <= show) console.log(`✗ ${c.name}\n  ${d.join('\n  ')}`);
    }
  }
  console.log(`${cases.length - bad}/${cases.length} cases match`);
  process.exit(bad ? 1 : 0);
}
