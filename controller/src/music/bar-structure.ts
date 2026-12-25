// The per-bar structure of a track (kick, bass, mids, level per bar), measured
// by the analyzer on the bar line DJ Hot Mix trusts: what counts as that line,
// when a track is due for a measurement, and the one way to read it back. The
// rows are library-db/bar-structure.ts, the measuring whole-beat-grid.ts, the
// rules that turn bars into hard kicks and full sections structure-policy.ts.
//
// The stamp. Bars are counted from a bar line, so a structure is only worth
// reading on the line it was measured on, and that line can move without the
// grid being measured again: a half-bar drop or an accepted kick shift moves
// it two beats, and a new version of the fit can move it anywhere. The stamp is
// therefore taken from the line itself: the grid's revision, and every segment
// as the seam planner reads it (hot-mix-side.ts, shifts applied). A reader
// passes the side it is about to plan on; a structure of any other line, or of
// a line no longer trusted, is not there for it.

import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { BAR_STRUCTURE_VERSION, barStructureSchema, type BarStructure } from '../schemas/beat-grid.js';
import { analysisRetryAllowed } from './analyze-capability.js';
import type { HotMixGridSide } from './hot-mix-side.js';
import type { SeamSide } from './hot-mix-seam.js';
import { barStructureRow, writeBarStructure, type BarStructureRow } from './library-db/bar-structure.js';
import { parseStoredPhase, type StoredPhase } from './percussion-phase-policy.js';

export interface TrustedBarLine { beatsPerBar: number; segments: SeamSide['segments']; stamp: string }

// The line a side's bars stand on, stamped, or null while Hot Mix does not
// trust its tempo and its bars.
export function trustedBarLine(gridRevision: string, side: HotMixGridSide): TrustedBarLine | null {
  if (!side.ok || !side.bars || side.side.beatsPerBar == null) return null;
  const { beatsPerBar, segments } = side.side;
  const line = segments.map((s) => [s.anchorMs, s.periodUs, s.beats, s.downbeatMs]);
  const stamp = createHash('sha256').update(JSON.stringify([BAR_STRUCTURE_VERSION, gridRevision, beatsPerBar, line])).digest('base64');
  return { beatsPerBar, segments, stamp };
}

// The line a track still wants its structure measured on, or null: no trusted
// line, already settled on it (measured, or unmeasurable), or failed as
// often on it as any analysis may (analysisRetryAllowed).
export function barStructureDue(trackId: string, gridRevision: string, side: HotMixGridSide): TrustedBarLine | null {
  const line = trustedBarLine(gridRevision, side);
  if (!line) return null;
  const row = barStructureRow(trackId);
  if (row?.stamp !== line.stamp) return line;
  return row.status === 'failed' && analysisRetryAllowed(row.attempts) ? line : null;
}

// The bars of a trusted line that still want their percussion phase
// (percussion-phase-policy.ts), or null: no bars on that line, already
// measured, or failed as often as any analysis may.
export function percussionPhaseDue(trackId: string, gridRevision: string, side: HotMixGridSide): { line: TrustedBarLine; bars: BarStructure } | null {
  const line = trustedBarLine(gridRevision, side);
  const row = line && barStructureRow(trackId);
  if (!row || row.stamp !== line.stamp || row.status !== 'ok' || !row.bars) return null;
  if (parseStoredPhase(row.phase) || (row.phaseAttempts > 0 && !analysisRetryAllowed(row.phaseAttempts))) return null;
  try {
    return { line, bars: barsOf(row.bars) };
  } catch {
    return null;
  }
}

// Whether the line with this stamp still wants its structure or its percussion
// phase: the two rules above on a stamp a reader remembers, bars not decoded.
export function barStructureOwed(trackId: string, stamp: string): boolean {
  const row = barStructureRow(trackId);
  if (row?.stamp !== stamp) return true;
  if (row.status === 'failed') return analysisRetryAllowed(row.attempts);
  return row.status === 'ok' && !!row.bars && !parseStoredPhase(row.phase) && (row.phaseAttempts === 0 || analysisRetryAllowed(row.phaseAttempts));
}

function barsOf(blob: NonNullable<BarStructureRow['bars']>): BarStructure {
  return barStructureSchema.parse(JSON.parse(inflateRawSync(blob).toString('utf8')));
}

export type BarStructureOutcome =
  | { status: 'ok'; bars: BarStructure }
  | { status: 'unmeasurable' | 'failed'; reason: string };

export function storeBarStructure(trackId: string, gridRevision: string, stamp: string, outcome: BarStructureOutcome): boolean {
  return writeBarStructure(trackId, gridRevision, {
    stamp, status: outcome.status,
    reason: outcome.status === 'ok' ? null : outcome.reason,
    bars: outcome.status === 'ok' ? deflateRawSync(JSON.stringify(outcome.bars)) : null,
  });
}

// `stamp` names the exact bars, so it is a safe memo key for anything derived
// from them. `phase` is the percussion phase measured in them, null until it is.
export type BarStructureRead =
  | { ok: true; stamp: string; bars: BarStructure; phase?: StoredPhase | null }
  | { ok: false; reason: string };

// The structure measured on this very side, or why there is none. Never throws.
export function readBarStructure(trackId: string, gridRevision: string, side: HotMixGridSide): BarStructureRead {
  const line = trustedBarLine(gridRevision, side);
  if (!line) return { ok: false, reason: 'bar line not trusted' };
  try {
    const row = barStructureRow(trackId);
    if (!row) return { ok: false, reason: 'bar structure not measured' };
    if (row.stamp !== line.stamp) return { ok: false, reason: 'bar structure measured on another bar line' };
    if (row.status !== 'ok' || !row.bars) return { ok: false, reason: `bar structure ${row.status} (${row.reason})` };
    return { ok: true, stamp: row.stamp, bars: barsOf(row.bars), phase: parseStoredPhase(row.phase) };
  } catch {
    return { ok: false, reason: 'bar structure unreadable' };
  }
}
