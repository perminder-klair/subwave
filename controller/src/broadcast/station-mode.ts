// The station mode (subwave-pro#25, shape in schemas/station-mode.ts): the one
// place the controller decides whether the AI may act on air by itself.
//
// `aiOnAir()` is that decision. Two gates decide by it and nothing else should:
//   * queue.pickGateClosed(), the one gate every empty-slot pick path asks, so
//     no auto-pick, no deadline pick, and no pick cycle (which carries the
//     link cadence, the session roll and the show handoff);
//   * voice-policy.autoVoiceAllowed(), the one gate for autonomous talk: the
//     talk tick's rows, the segment director, skills on their cron, programme
//     beats, links and request intros.
// The queue also reads it to report the auto-pick and auto-link switches as
// they act on air (queue.effectiveAutoPick), which decides nothing.
// Manual operator actions never ask either (the existing rule), and jingles,
// the coast and listener requests are outside both: jingles keep rotating, the
// fallback playlist still plays when the queue runs dry, and a matched request
// still queues itself until the request inbox (S5, subwave-pro#99) lands.
//
// Why its own state file rather than a settings field: it carries a change
// record (when, why, from where) a console reads from GET /dj/mode for its
// "the mode changed without you" banner (the public GET /state carries the
// mode without that record), it is switched by an on-air route a token with the
// `air` scope will be allowed to call (S6), never by the admin settings write,
// and a backup restore must not flip a live station into Manual or out of it.
//
// Absent or unreadable file: Auto, with no change record, so a station that
// never sets the mode behaves exactly as before.
//
// Auto-return (S19) switches back to Auto through setStationMode, as a hand
// switch does, with reason `auto-return`; its clock is auto-return-policy.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from '../config.js';
import {
  STATION_MODES, STATION_MODE_REASONS, STATION_MODE_VIA,
  type StationMode, type StationModeAutoReturn, type StationModePublic, type StationModeReason, type StationModeVia,
  type StationModeView,
} from '../schemas/station-mode.js';
import { autoReturnMinutes } from './auto-return-policy.js';
import { writeFileAtomic } from '../util/atomic-file.js';

export const STATION_MODE_FILE = join(STATE_DIR, 'station-mode.json');

/** Until Assist exists (subwave-pro#103), `assist` runs as Manual. */
export const ASSIST_AVAILABLE = false;

interface ModeRecord {
  mode: StationMode;
  changedAt?: string;
  reason?: StationModeReason;
  via?: StationModeVia;
}

const DEFAULT_RECORD: ModeRecord = { mode: 'auto' };

let _record: ModeRecord | null = null;
let _writes: Promise<unknown> = Promise.resolve();
const listeners = new Set<(next: StationModeView, prev: StationModeView) => void>();

// The auto-return clock (S19) lives with the queue, which owns what is queued;
// it registers itself here so every view of the mode carries it without this
// module importing the queue. Until it does (tests, boot), only the minutes.
let autoReturnSource: () => StationModeAutoReturn = () => ({ minutes: autoReturnMinutes() });

export function setAutoReturnSource(fn: () => StationModeAutoReturn): void {
  autoReturnSource = fn;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined;

/** Lenient read of the file's contents: an unknown mode is no record at all
 *  (Auto), and an unknown reason or surface is dropped rather than guessed. */
export function parseModeRecord(raw: string): ModeRecord {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return DEFAULT_RECORD;
  }
  const mode = oneOf(STATION_MODES, m?.mode);
  if (!mode) return DEFAULT_RECORD;
  const at = typeof m.changedAt === 'string' && Number.isFinite(Date.parse(m.changedAt)) ? m.changedAt : undefined;
  return {
    mode,
    changedAt: at,
    reason: oneOf(STATION_MODE_REASONS, m.reason),
    via: oneOf(STATION_MODE_VIA, m.via),
  };
}

function record(): ModeRecord {
  if (_record) return _record;
  try {
    _record = parseModeRecord(readFileSync(STATION_MODE_FILE, 'utf8'));
  } catch {
    _record = DEFAULT_RECORD; // never set: Auto, as the station always was
  }
  return _record;
}

/** What the mode does on air: Assist answers as Manual until it exists. */
export function runsAs(mode: StationMode): 'auto' | 'manual' {
  if (mode === 'auto') return 'auto';
  if (mode === 'assist' && ASSIST_AVAILABLE) return 'auto';
  return 'manual';
}

/** May the AI act on air by itself: pick, link, talk on its schedule? */
export function aiOnAir(): boolean {
  return runsAs(record().mode) === 'auto';
}

/** Show only keeps scheduled and generated speech, but has no music or music fallback. */
export function showOnlyOnAir(): boolean {
  return record().mode === 'show-only';
}

/** Music playback is forbidden in Show only. Manual intentionally keeps its existing music behaviour. */
export function musicPlaybackAllowed(): boolean {
  return !showOnlyOnAir();
}

export function stationModeView(): StationModeView {
  const r = record();
  return {
    mode: r.mode,
    runsAs: runsAs(r.mode),
    assistAvailable: ASSIST_AVAILABLE,
    ...(r.changedAt ? { changedAt: r.changedAt } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.via ? { via: r.via } : {}),
    autoReturn: autoReturnSource(),
  };
}

/** The mode for the public GET /state: no change record and no auto-return
 *  clock, whose deadline would publish the operator's last press. */
export function stationModePublic(): StationModePublic {
  const r = record();
  return { mode: r.mode, runsAs: runsAs(r.mode), assistAvailable: ASSIST_AVAILABLE };
}

/** Why a write to a switch within Auto (auto-pick, auto-link) was refused. */
export function switchHeldMessage(name: string, view: StationModeView): string {
  if (view.mode === 'show-only') {
    return `the station is in Show only: ${name} requires music and is unavailable`;
  }
  const where = view.mode === 'assist' ? 'Assist, which runs as Manual' : 'Manual';
  return `the station is in ${where}: ${name} is a switch within Auto, and is kept as it was until the station is back in Auto`;
}

/** Called after every change that took effect, with the views either side. */
export function onStationModeChange(fn: (next: StationModeView, prev: StationModeView) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Set the mode. Setting the mode it already has changes nothing and stamps
 * nothing, so a console's banner never fires for a change that did not happen.
 * Persisted before it takes effect: a failed write throws and leaves the
 * station in the mode it was in. Writes are serialised, so two switches land
 * in the order they were asked and the file always matches memory.
 *
 * `stillWanted`, when given, is asked again in this write's turn, after any
 * write queued ahead of it: false changes nothing. Auto-return passes it, so
 * a press that lands between its decision and its turn keeps the desk.
 */
export function setStationMode(
  mode: StationMode,
  how: { reason: StationModeReason; via?: StationModeVia; stillWanted?: () => boolean },
  now = new Date(),
): Promise<{ changed: boolean; view: StationModeView }> {
  const run = _writes.then(async () => {
    const prev = stationModeView();
    if (record().mode === mode) return { changed: false, view: prev };
    if (how.stillWanted && !how.stillWanted()) return { changed: false, view: prev };
    const next: ModeRecord = { mode, changedAt: now.toISOString(), reason: how.reason, ...(how.via ? { via: how.via } : {}) };
    await writeFileAtomic(STATION_MODE_FILE, JSON.stringify(next, null, 2) + '\n');
    _record = next;
    const view = stationModeView();
    for (const fn of listeners) {
      // A listener's failure is its own: the mode is already saved and live.
      try { fn(view, prev); } catch (err) {
        console.error(`[station-mode] a change listener failed: ${(err as Error).message}`);
      }
    }
    // Read again after the listeners: the queue's restarts the auto-return
    // clock on a change, and the caller reports the deadline that now stands.
    return { changed: true, view: stationModeView() };
  });
  _writes = run.catch(() => {});
  return run;
}

/** Tests only: forget the cached record so the next read goes to disk. */
export function _reloadStationModeForTests(): void {
  _record = null;
}
