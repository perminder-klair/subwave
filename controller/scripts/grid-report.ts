// `npm run grid-report`: what the controller's fit (src/music/grid-fit.ts)
// makes of every stored whole-track beat grid, and what the trust rules
// (src/music/fitted-grid-policy.ts) would trust. Read-only: the library
// database is opened read-only and nothing is written anywhere, so it is safe
// on a running station. In a Docker install it runs inside the controller:
//   docker compose exec controller npm run grid-report -- <flags>
//
//   --limit <n>    at most n grids (ordered by track id);
//   --json         one JSON document (summary + one entry per track) instead
//                  of the text table;
//   --db <path>    another library database (default: library.db in the
//                  active station's state dir);
//   --bars-on-main-segment
//                  decide with the policy's main-segment case on (its
//                  `barsOnMainSegment` option, off by default). The counts
//                  name what the case adds either way;
//   --bars-from-kicks
//                  decide with the kick case on (`barsFromKicks`, off by
//                  default). The kick verdicts are counted either way.
//
// Per track: the stored tempo (tracks.bpm, the head analysis), the fitted
// tempo, the fit's residual, coverage and main-segment share, whether the
// tempo and the bars would be trusted, and why not. Then the library-wide
// counts. Only `ready` grids are read (a `sparse` grid has too few markers to
// fit), each through the same decoder and schema as every other reader
// (beat-grid-codec.ts parseStoredWholeBeatGrid).
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { fittedGridForRow, type FittedGridResult } from '../src/music/fitted-grid.js';
import { fittedGridDecision, type FittedGridDecision, type FittedGridPolicyOptions } from '../src/music/fitted-grid-policy.js';

export interface GridReportOptions {
  limit: number | null;
  json: boolean;
  db: string | null;
  policy: FittedGridPolicyOptions;
}

export interface GridReportTrack {
  trackId: string;
  artist: string | null;
  title: string | null;
  storedBpm: number | null;
  fittedBpm: number | null;
  residualMs: number | null;
  coverage: number | null;
  mainShare: number | null;
  beatsPerBar: number | null;
  // A 2-beat fit re-read as 4/4 in the half-bar case (grid-fit.ts, THE
  // TWO-BEAT FOLD).
  twoBeatFolded: boolean;
  // The kick case's verdict (with `barsFromKicks` on, whether or not this run
  // decided with it), and the accepted move in beats; null outside the case.
  kickVerdict: string | null;
  kickShift: number | null;
  miss: string | null;
  tempoTrusted: boolean;
  barsTrusted: boolean;
  held: string[];
}

export interface GridReportSummary {
  grids: number;
  fitted: number;
  missNoBeat: number;
  missNoSteadyGrid: number;
  unreadable: number;
  tempoTrusted: number;
  tempoRefined: number;
  barsTrusted: number;
  // Bars the main-segment case trusts (with its option on), whether or not
  // this run decided with it: off, these are held on coverage.
  barsOnMainSegment: number;
  barsHeldHalfBar: number;
  // 2-beat fits read as 4/4 in the half-bar case, and how many of them a
  // clear drop placed (bars trusted).
  twoBeatFolded: number;
  twoBeatFoldedPlaced: number;
  // The kick case's verdicts (with `barsFromKicks` on, either way).
  kicks: { accepted: number; moved: number; held: number; unconfirmed: number; unmeasured: number };
  // Tempo trusted and the stored tempo more than 1 % away from the fitted one.
  tempoDiffers: number;
}

export function parseGridReportArgs(args: readonly string[]): GridReportOptions {
  const value = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const limitText = value('--limit');
  const limit = limitText == null ? null : Number(limitText);
  if (limit != null && (!Number.isInteger(limit) || limit < 1)) throw new Error('--limit must be a positive whole number');
  const db = value('--db');
  if (args.includes('--db') && !db) throw new Error('--db needs a path');
  return {
    limit, json: args.includes('--json'), db: db ?? null,
    policy: { barsOnMainSegment: args.includes('--bars-on-main-segment'), barsFromKicks: args.includes('--bars-from-kicks') },
  };
}

function entryOf(row: { trackId: string; artist: string | null; title: string | null; bpm: number | null },
  fit: FittedGridResult, d: FittedGridDecision, kick: FittedGridDecision['kick']): GridReportTrack {
  const g = fit.ok ? fit.grid : null;
  return {
    trackId: row.trackId, artist: row.artist, title: row.title,
    storedBpm: row.bpm != null && Number.isFinite(row.bpm) && row.bpm > 0 ? row.bpm : null,
    fittedBpm: g?.bpm ?? null, residualMs: g?.residualMs ?? null, coverage: g?.coverage ?? null,
    mainShare: g?.mainShare ?? null, beatsPerBar: g?.beatsPerBar ?? null, twoBeatFolded: g?.twoBeatFolded === true,
    kickVerdict: kick?.verdict ?? null, kickShift: kick?.shift ?? null,
    miss: fit.ok ? null : fit.reason,
    tempoTrusted: d.bpm, barsTrusted: d.bars, held: d.held,
  };
}

// Reads every `ready` grid (up to the limit) from the database at `path`,
// opened read-only. Throws when the file or the grid table is missing.
export function gridReport(
  path: string,
  limit: number | null,
  policy: FittedGridPolicyOptions = {},
): { summary: GridReportSummary; tracks: GridReportTrack[] } {
  if (!existsSync(path)) throw new Error(`no database at ${path}`);
  const d = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const table = d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'whole_track_beat_grids'`).get();
    if (!table) throw new Error('no whole-track beat grids in this library (table whole_track_beat_grids absent)');
    const rows = d.prepare(`SELECT g.track_id AS trackId, g.revision, g.grid_json AS gridJson, g.grid_blob AS gridBlob,
        g.encoding_version AS encodingVersion, t.bpm, t.artist, t.title
      FROM whole_track_beat_grids g JOIN tracks t ON t.id = g.track_id
      WHERE g.status = 'ready' ORDER BY g.track_id LIMIT ?`).iterate(limit ?? -1) as Iterable<{
        trackId: string; revision: string; gridJson: string | null; gridBlob: Buffer | null; encodingVersion: number | null;
        bpm: number | null; artist: string | null; title: string | null;
      }>;
    const summary: GridReportSummary = {
      grids: 0, fitted: 0, missNoBeat: 0, missNoSteadyGrid: 0, unreadable: 0,
      tempoTrusted: 0, tempoRefined: 0, barsTrusted: 0, barsOnMainSegment: 0, barsHeldHalfBar: 0,
      twoBeatFolded: 0, twoBeatFoldedPlaced: 0, kicks: { accepted: 0, moved: 0, held: 0, unconfirmed: 0, unmeasured: 0 }, tempoDiffers: 0,
    };
    const tracks: GridReportTrack[] = [];
    for (const row of rows) {
      const fit = fittedGridForRow(row);
      const decision = fittedGridDecision(fit.ok ? fit.grid : null, row.bpm, policy);
      const onMain = policy.barsOnMainSegment === true
        ? decision.mainSegment
        : fittedGridDecision(fit.ok ? fit.grid : null, row.bpm, { ...policy, barsOnMainSegment: true }).mainSegment;
      const kick = policy.barsFromKicks === true
        ? decision.kick
        : fittedGridDecision(fit.ok ? fit.grid : null, row.bpm, { ...policy, barsFromKicks: true }).kick;
      const e = entryOf(row, fit, decision, kick);
      if (kick) {
        summary.kicks[kick.verdict]++;
        if (kick.shift) summary.kicks.moved++;
      }
      tracks.push(e);
      summary.grids++;
      if (fit.ok) summary.fitted++;
      else if (fit.reason === 'no-beat') summary.missNoBeat++;
      else if (fit.reason === 'no-steady-grid') summary.missNoSteadyGrid++;
      else summary.unreadable++;
      if (decision.bpm) summary.tempoTrusted++;
      if (decision.refined) summary.tempoRefined++;
      if (decision.bars) summary.barsTrusted++;
      if (onMain) summary.barsOnMainSegment++;
      if (decision.halfBarHeld) summary.barsHeldHalfBar++;
      if (e.twoBeatFolded) summary.twoBeatFolded++;
      if (e.twoBeatFolded && decision.bars) summary.twoBeatFoldedPlaced++;
      if (decision.bpm && e.storedBpm != null && e.fittedBpm != null && Math.abs(e.fittedBpm / e.storedBpm - 1) > 0.01) summary.tempoDiffers++;
    }
    return { summary, tracks };
  } finally {
    d.close();
  }
}

const num = (v: number | null, digits: number) => (v == null ? '-' : v.toFixed(digits));
const pct = (n: number, of: number) => (of ? `${((100 * n) / of).toFixed(1)} %` : '-');

export function formatGridReport(
  r: { summary: GridReportSummary; tracks: GridReportTrack[] },
  policy: FittedGridPolicyOptions = {},
): string[] {
  const lines = ['track\tstored bpm\tfitted bpm\tresidual ms\tcoverage\tmain share\ttempo\tbars\twhy held'];
  for (const t of r.tracks) {
    const name = [t.artist, t.title].filter(Boolean).join(' - ') || t.trackId;
    lines.push([
      name, num(t.storedBpm, 2), t.miss ? `(${t.miss})` : num(t.fittedBpm, 2), num(t.residualMs, 1), num(t.coverage, 3),
      num(t.mainShare, 3), t.tempoTrusted ? 'trusted' : 'held', t.barsTrusted ? 'trusted' : 'held', t.held.join('; '),
    ].join('\t'));
  }
  const s = r.summary;
  lines.push(
    '',
    `grids read: ${s.grids}`,
    `fitted: ${s.fitted} (${pct(s.fitted, s.grids)}); no grid: ${s.missNoBeat} no-beat, ${s.missNoSteadyGrid} no-steady-grid, ${s.unreadable} unreadable`,
    `tempo trusted: ${s.tempoTrusted} (${pct(s.tempoTrusted, s.grids)}), ${s.tempoRefined} of them by refining the stored tempo`,
    `tempo trusted and more than 1 % from the stored tempo: ${s.tempoDiffers}`,
    `bars trusted: ${s.barsTrusted} (${pct(s.barsTrusted, s.grids)}); held in the half-bar case with no drop measured: ${s.barsHeldHalfBar}`,
    `2-beat fits read as 4/4 in the half-bar case: ${s.twoBeatFolded}, ${s.twoBeatFoldedPlaced} of them placed by a clear drop`,
    `bars from the kicks (--bars-from-kicks${policy.barsFromKicks === true ? '' : ', off'}): ${s.kicks.accepted} accepted (${s.kicks.moved} moved two beats), ` +
      `${s.kicks.held} held, ${s.kicks.unconfirmed} unconfirmed, ${s.kicks.unmeasured} with no kicks measured`,
    policy.barsOnMainSegment === true
      ? `bars on the main segment (--bars-on-main-segment): ${s.barsOnMainSegment} of those trusted; without it, ${s.barsTrusted - s.barsOnMainSegment}`
      : `bars on the main segment (--bars-on-main-segment, off): ${s.barsOnMainSegment} more would be trusted with it, ${s.barsTrusted + s.barsOnMainSegment} in all`,
  );
  return lines;
}

export async function main(argv: readonly string[], log: (line: string) => void = console.log): Promise<number> {
  try {
    const opts = parseGridReportArgs(argv);
    let path = opts.db;
    if (!path) {
      const { STATE_DIR } = await import('../src/config.js');
      path = `${STATE_DIR}/library.db`;
    }
    const report = gridReport(path, opts.limit, opts.policy);
    if (opts.json) log(JSON.stringify(report, null, 2));
    else for (const line of formatGridReport(report, opts.policy)) log(line);
    return 0;
  } catch (err) {
    log(`[grid-report] ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1]?.endsWith('grid-report.ts')) {
  process.exitCode = await main(process.argv.slice(2));
}
