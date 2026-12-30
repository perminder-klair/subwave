import { safeRecoveryTempo } from './hybrid-review-reason.js';
import { undoHybridIncreases } from './hybrid-upgrade.js';
import { acceptHybrid, assessHybridRow, hybridCounts, hybridScanScope, undoHybrid } from './hybrid-scan.js';
// Preview and apply BPM-only changes. Catalogue writes require an explicit
// decision and recheck the track and grid revision inside the transaction.
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { compareLibrosaTempos, tailWindowFor, type LibrosaTempos, type TailWindow } from './analyzer.js';
import { assessFreshLibrosa, freshTrackEstimate } from './new-track-bpm.js';
import type { BpmTempoChoices } from '../schemas/bpm-review.js';
import { analyzerJobWaiting, anyAnalyzerJobActive, claimAnalyzerJob, releaseAnalyzerJob } from './analyzer-job-slot.js';
import { BPM_STAMP_SQL, BPM_VERSION, currentUpgrade, noSuitableBeat, outroTempo, state } from './library-db/bpm-review.js';
import { getDb, getDbNonce, requireDb } from './library-db/handle.js';
import { markTextVectorDirtyIfSoundChanged } from './library-db/tracks.js';
import { isHeld, servedFilter } from './held-rows.js';
import { get as settings } from '../settings/store.js';
import { clearPoolCache } from './picker.js';
import { clearPlaylistCache } from './show-playlist.js';
import { probeListenerCount } from '../broadcast/listeners.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { BPM_READINGS, edgeCorrection, SUSPICIOUS_BPM, categoryFor, trustLevel, MIN_CONFIRMATIONS, MAX_ERROR_BOUND,
  type BpmReading, type TrustCategory } from './bpm-trust.js';

// Recheck on every read and inside each write transaction, including previews
// saved before a grid was applied. Legacy manual choices also take precedence.
// Only operator scans may revisit unresolved first assessments.
const readyGrid = () => settings().audio.wholeTrackBeatGrids ? "(COALESCE(g.status, '') = 'ready')" : '0';
const initialGrid = (retry = false) => `(${readyGrid()} AND t.track_bpm IS NULL
  AND t.track_bpm_estimate IS NULL AND NOT EXISTS (SELECT 1 FROM bpm_upgrade x WHERE x.track_id=t.id
    ${retry ? "AND x.outcome NOT IN ('undone','deferred','unavailable')" : ''})
  AND NOT EXISTS (SELECT 1 FROM bpm_review x WHERE x.track_id=t.id
    ${retry ? `AND NOT coalesce((x.decision IS NULL AND x.origin='librosa'
      AND CASE WHEN json_valid(x.preview_json) THEN json_extract(x.preview_json, '$.initialGrid') END=1), 0)` : ''}))`;
const operatorProtected = () => `(${readyGrid()} AND NOT ${initialGrid(true)})`;

const freshPreview = `(r.preview_json IS NULL OR (r.grid_revision IS g.revision AND json_extract(r.preview_json, '$.state') = ${state}))`;
// Basic measurements and retained baselines have no Full pulse score.
const readyPreview = `(json_extract(r.preview_json, '$.freshAssessment') = 1 AND (
  (json_extract(r.preview_json, '$.measurement.version') = 'librosa-refined-v1'
    AND json_extract(r.preview_json, '$.measurement.scoring') = 'scored')
  OR (json_extract(r.preview_json, '$.fallback.version') = 1
    AND json_extract(r.preview_json, '$.fallback.source') IS NOT NULL
    AND json_extract(r.preview_json, '$.previousEstimate') IS t.track_bpm_estimate
    AND json_extract(r.preview_json, '$.after.track') = r.proposed_bpm
    AND r.proposed_bpm BETWEEN 30 AND 300)))`;
const eligiblePreview = () => `r.stamp = ${BPM_STAMP_SQL} AND NOT ${operatorProtected()} AND ${freshPreview}
  AND r.origin != 'grid' AND r.decision IS NULL AND r.preview_json IS NOT NULL AND json_extract(r.preview_json, '$.reason') IS NULL
  AND ${readyPreview}
  AND t.bpm = r.original_bpm AND (r.origin != 'opening' OR t.track_bpm IS NULL)
  AND (r.origin != 'grid' OR r.grid_revision = g.revision)`;
interface Values { track: number | null; head: number | null; tail: number | null }
interface Preview {
  token: string; before: Values; after: Values; previousTail: number | null;
  fallback?: { version: 1; source: string };
  previousEstimate?: string | null;
  reason: string | null; state: string; sha: string;
  measured?: Values;
  supporting?: Values;
  correction?: NonNullable<ReturnType<typeof edgeCorrection>>;
  pulseReason?: string | null;
  consistentTempo?: boolean;
  timeline?: { duration: number; headEnd: number; tailStart: number; tailEnd: number };
  individual?: boolean;
  automatic?: BpmReading[];
  exitRefined?: boolean;
  acousticRefinement?: { version: string; previousTrack: number; margin: number };
  freshAssessment?: boolean;
  initialGrid?: boolean;
  measurement?: { version: 'librosa-refined-v1'; scoring: 'scored' | 'failed'; raw: Values; refined: Values };
}
type TempoChoices = BpmTempoChoices;
type TempoChoice = TempoChoices['head'];
interface Snapshot {
  head: number | null; tail: number | null; outro: number | null; state: string;
  edgeTailMs: number | null; decodedDurationMs: number | null;
  protectedGrid: number;
  initialGrid: number;
  library: number;
  trackBpm: number | null; estimate: string | null;
  id: string; title: string | null; artist: string | null; bpm: number; stamp: string;
  bytes: number | null; headProvenance: string | null; gridJson: string | null; gridBlob: Buffer | null;
  encodingVersion: number | null; sourceBytes: number | null; revision: string | null;
}
interface Review {
  id: string; stamp: string; original_bpm: number; proposed_bpm: number; raw_bpm: number | null;
  preview_json: string | null; origin: 'opening' | 'grid' | 'librosa'; grid_sha: string | null; grid_revision: string | null;
  decision: string | null; chosen_bpm: number | null; bpm: number; revision: string | null;
}

type Counts = { total: number; errors: number; halves: number; doubles: number };
type TrustStats = Partial<Record<TrustCategory, ReturnType<typeof trustLevel> & Counts>>;

export function bpmTrustStats(): TrustStats {
  const rows = requireDb().prepare(`SELECT e.category, count(*) AS total, sum(e.incorrect) AS errors,
    count(*) FILTER (WHERE e.choice = 'half') AS halves,
    count(*) FILTER (WHERE e.choice = 'double') AS doubles
    FROM bpm_listening_evidence e JOIN tracks t ON t.id = e.track_id
    WHERE e.stamp = ${BPM_STAMP_SQL} GROUP BY e.category`).all() as (Counts & { category: TrustCategory })[];
  return Object.fromEntries(rows.map(r => [r.category, { ...trustLevel(r.total, r.errors), halves: r.halves, doubles: r.doubles }]));
}

function readingsFor(original: number, proposed: number, preview: Preview) {
  return {
    track: [original, proposed],
    head: [preview.before.head ?? original, preview.after.head ?? preview.before.head ?? original],
    tail: [preview.previousTail ?? original, preview.after.tail ?? preview.previousTail ?? original],
  } satisfies Record<BpmReading, [number, number]>;
}

const snapshotSql = (library: boolean) => `SELECT t.id, t.title, t.artist, t.bpm, t.track_bpm AS trackBpm, ${BPM_STAMP_SQL} AS stamp,
  t.track_bpm_estimate AS estimate,
  t.head_bpm AS head, t.tail_bpm AS tail, ${outroTempo} AS outro, ${state} AS state,
  t.edge_tail_ms AS edgeTailMs, t.decoded_duration_ms AS decodedDurationMs,
  t.file_size AS bytes, t.grid_provenance_json AS headProvenance,
  g.grid_json AS gridJson, g.grid_blob AS gridBlob, g.encoding_version AS encodingVersion,
  g.source_bytes AS sourceBytes, g.revision, ${library ? readyGrid() : operatorProtected()} AS protectedGrid, ${initialGrid(true)} AS initialGrid,
  ${library ? 1 : 0} AS library
  FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id`;

function snapshot(id: string, library = false) {
  return requireDb().prepare(snapshotSql(library) + ' WHERE t.id = ?').get(id) as Snapshot | undefined;
}

// Recheck a row under the grid rule it was read with. The operator's retry
// exception must never reach a library pass inside its write transaction.
const reread = (s: Snapshot) => snapshot(s.id, !!s.library);

function review(id: string) {
  return requireDb().prepare(`SELECT r.*, t.bpm, g.revision FROM bpm_review r
    JOIN tracks t ON t.id = r.track_id LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE t.id = ? AND r.stamp = ${BPM_STAMP_SQL}`).get(id) as Review | undefined;
}

// Keep a decision across rescans of the same recording, including when a
// normal analysis temporarily cleared BPM. Replacement audio clears the row.
function hasDecision(r: Review | undefined) {
  return !!r && (r.decision === 'accept' || r.decision === 'keep') && r.chosen_bpm != null;
}

function valid(value?: number | null) {
  return value != null && Number.isFinite(value) && value >= 30 && value <= 300 ? value : null;
}

interface Change { bpm: number; preview: Preview; grid: null }

function saveSuggestion(s: Snapshot, result: LibrosaTempos, change: Change) {
  const db = requireDb();
  return db.transaction(() => {
    const current = reread(s);
    if (!matches(s, current)) return false;
    if (s.initialGrid) change.preview.initialGrid = true;
    db.prepare(`INSERT OR REPLACE INTO bpm_review
      (track_id, stamp, original_bpm, proposed_bpm, raw_bpm, origin, grid_sha, grid_revision, preview_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(s.id, s.stamp, s.bpm, change.bpm, result.head?.raw ?? null,
      'librosa', null, s.revision, JSON.stringify(change.preview));
    return true;
  }).immediate();
}

function writeTempos(id: string, bpm: number, values?: Values, estimate: string | null = null) {
  const db = requireDb();
  if (values) {
    db.prepare('UPDATE tracks SET bpm = ?, track_bpm = ?, head_bpm = ?, tail_bpm = ?, track_bpm_estimate = ? WHERE id = ?')
      .run(bpm, values.track, values.head, values.tail, estimate, id);
  } else db.prepare('UPDATE tracks SET bpm = ?, track_bpm_estimate = ? WHERE id = ?').run(bpm, estimate, id);
}

function checkedPreview(r: Review, s: Snapshot, token?: string): Preview | null | false {
  if (!r.decision && r.origin === 'grid') return false;
  if (!r.preview_json) return token ? false : null;
  const preview: Preview = JSON.parse(r.preview_json);
  const ready = preview.fallback
    ? preview.fallback.version === 1 && !!preview.fallback.source && preview.previousEstimate === s.estimate
      && valid(r.proposed_bpm) != null && preview.after.track === r.proposed_bpm
    : preview.measurement?.version === 'librosa-refined-v1' && preview.measurement.scoring === 'scored';
  if (!r.decision && (!ready || !preview.freshAssessment)) return false;
  return preview.token === token && preview.state === s.state && r.grid_revision === s.revision ? preview : false;
}

export function listBpmReviews(offset: number, limit: number, decided = false, view: 'all' | 'review' | 'eligible' | 'no-beat' = 'all') {
  const db = requireDb();
  if (view === 'no-beat') {
    const where = `FROM bpm_upgrade u JOIN tracks t ON t.id = u.track_id
      LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
      LEFT JOIN bpm_review r ON r.track_id = t.id AND r.stamp = ${BPM_STAMP_SQL}
      WHERE ${currentUpgrade} AND ${noSuitableBeat} AND r.track_id IS NULL`;
    const total = db.prepare('SELECT count(*) ' + where).pluck().get() as number;
    const noBeat = db.prepare(`SELECT t.id, t.title, t.artist, t.album ${where}
      ORDER BY t.artist, t.title, t.id LIMIT ? OFFSET ?`).all(limit, offset);
    return { total, noBeat, rows: [], trust: { categories: bpmTrustStats(), minConfirmations: MIN_CONFIRMATIONS, maxErrorBound: MAX_ERROR_BOUND } };
  }
  const fresh = freshPreview;
  const where = `FROM bpm_review r JOIN tracks t ON t.id = r.track_id
    LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE r.stamp = ${BPM_STAMP_SQL} AND (NOT ${operatorProtected()}
      OR (${decided ? 1 : 0} AND r.grid_revision IS g.revision AND r.origin='librosa'
        AND json_extract(r.preview_json,'$.initialGrid')=1))
      AND ${decided ? '1' : fresh}
      AND ${decided
      ? "r.decision IN ('accept', 'keep') AND t.bpm = r.chosen_bpm"
      : `r.decision IS NULL AND r.origin != 'grid'
        ${view === 'eligible' ? `AND r.preview_json IS NOT NULL AND json_extract(r.preview_json, '$.reason') IS NULL AND ${readyPreview}`
          : view === 'review' ? `AND (r.preview_json IS NULL OR json_extract(r.preview_json, '$.reason') IS NOT NULL OR NOT coalesce(${readyPreview}, 0))` : ''} AND t.bpm = r.original_bpm
        AND (r.origin != 'opening' OR t.track_bpm IS NULL)
        AND (r.origin != 'grid' OR r.grid_revision = g.revision)`}`;
  const total = (db.prepare('SELECT count(*) AS n ' + where).get() as { n: number }).n;
  const rows = db.prepare(`SELECT t.id, t.title, t.artist, t.bpm, r.proposed_bpm AS proposed,
    NOT ${fresh} AS stale, r.raw_bpm AS raw, r.origin, r.decision, r.original_bpm AS original,
    json_extract(r.preview_json, '$.token') AS token,
    CASE WHEN r.decision IS NULL AND NOT coalesce(${readyPreview}, 0)
      THEN coalesce(json_extract(r.preview_json, '$.reason'), 'Re-measure required')
      ELSE json_extract(r.preview_json, '$.reason') END AS reason,
    json_extract(r.preview_json, '$.before.head') AS oldHead, json_extract(r.preview_json, '$.previousTail') AS oldTail,
    json_extract(r.preview_json, '$.after.head') AS head,
    max(r.proposed_bpm, coalesce(json_extract(r.preview_json, '$.after.head'), 0),
      coalesce(json_extract(r.preview_json, '$.after.tail'), json_extract(r.preview_json, '$.previousTail'), 0)) > ${SUSPICIOUS_BPM} AS fastPulse,
    json_extract(r.preview_json, '$.correction.edge') AS correctedEdge,
    json_extract(r.preview_json, '$.correction.original') AS originalEdge,
    json_extract(r.preview_json, '$.timeline') AS timeline,
    json_extract(r.preview_json, '$.acousticRefinement.version') AS refinementVersion,
    json_extract(r.preview_json, '$.acousticRefinement.previousTrack') AS previousTrack,
    json_extract(r.preview_json, '$.acousticRefinement.margin') AS refinementMargin,
    coalesce(json_extract(r.preview_json, '$.after.tail'), json_extract(r.preview_json, '$.previousTail')) AS tail ` + where + ' ORDER BY t.artist, t.title, t.id LIMIT ? OFFSET ?').all(limit, offset);
  return { total, rows, trust: { categories: bpmTrustStats(), minConfirmations: MIN_CONFIRMATIONS, maxErrorBound: MAX_ERROR_BOUND } };
}

export function undoBpmDecision(id: string, expected: number, token?: string, releaseOnly = false) {
  const db = requireDb();
  let changed = false;
  const saved = db.transaction(() => {
    const s = snapshot(id);
    const r = review(id);
    if (!s || !hasDecision(r) || !r || s.bpm !== expected || r.chosen_bpm !== expected || isHeld(id)) return false;
    const preview = checkedPreview(r, s, token);
    if (s.protectedGrid && !(preview && preview.initialGrid && r.grid_revision === s.revision)) return false;
    if (releaseOnly) {
      // A later analysis owns the measurements. Only remove the decision
      // after the operator explicitly chooses to leave those values intact.
      if (preview !== false || !r.preview_json || JSON.parse(r.preview_json).token !== token) return false;
    } else if (preview === false) return false;
    else if (r.decision === 'accept') {
      writeTempos(id, r.original_bpm, preview?.before, preview?.previousEstimate ?? null);
      if (r.original_bpm !== s.bpm) markTextVectorDirtyIfSoundChanged(id, ['measured']);
      changed = true;
    }
    if (token) db.prepare('DELETE FROM bpm_listening_evidence WHERE track_id = ? AND token = ?').run(id, token);
    db.prepare('DELETE FROM bpm_review WHERE track_id = ?').run(id);
    // A preview leaves no upgrade record, so without one the track would look
    // unassessed and pick-time recovery would save the same tempo again.
    if (preview && preview.initialGrid) {
      const restored = snapshot(id)!;
      db.prepare(`INSERT INTO bpm_upgrade (track_id, stamp, version, batch, outcome, revision, state, bpm)
        VALUES (?, ?, ?, ?, 'undone', ?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET stamp=excluded.stamp, version=excluded.version, outcome='undone',
          revision=excluded.revision, state=excluded.state, bpm=excluded.bpm, prior=NULL, token=NULL, deferred_json=NULL`)
        .run(id, restored.stamp, BPM_VERSION, preview.token, restored.revision, restored.state, restored.bpm ?? 0);
    }
    return true;
  }).immediate();
  if (saved && changed) clearBpmCaches();
  return saved;
}

function clearBpmCaches() {
  clearPoolCache();
  clearPlaylistCache();
}

// One Hybrid suggestion, saved or undone by the operator.
export function decideHybrid(id: string, action: 'accept' | 'undo', basic: number, proposed: number) {
  if (bpmReviewBusy()) return false;
  const saved = action === 'accept' ? acceptHybrid(id, basic, proposed) : undoHybrid(id);
  if (saved) clearBpmCaches();
  return saved;
}

// Only individual Track decisions may supply a numeric tempo.
function chosenTempos(s: Snapshot, r: Review, preview: Preview, choices: TempoChoices) {
  const keys = ['track', 'head', 'tail'] as const;
  const allowed = ['stored', 'proposed', 'half', 'double'];
  if (!choices || !keys.every(k => {
    const value = choices[k];
    return typeof value === 'number' ? k === 'track' && valid(value) != null : allowed.includes(value);
  })) return null;
  if (typeof choices.track === 'number') {
    if (choices.head !== 'stored' || choices.tail !== 'stored') return null;
    return { bpm: choices.track, values: { ...preview.before, track: choices.track } };
  }
  const scale = (value: number | null, choice: TempoChoice) =>
    value == null ? null : choice === 'proposed' ? valid(value)
      : valid(Math.round(value * (choice === 'half' ? .5 : 2) * 10) / 10);
  const track = choices.track === 'stored' ? s.bpm : scale(r.proposed_bpm, choices.track);
  const head = choices.head === 'stored'
    ? preview.before.head ?? (track !== s.bpm ? s.bpm : null)
    : scale(preview.after.head, choices.head);
  const tail = choices.tail === 'stored' || choices.tail === 'proposed' ? preview.after.tail
    : scale(preview.after.tail ?? preview.previousTail, choices.tail);
  const finalTail = choices.tail === 'stored'
    ? preview.before.tail ?? (preview.previousTail == null && track !== s.bpm ? s.bpm : null)
    : tail;
  if (track == null || (choices.head !== 'stored' && head == null)
    || (choices.tail !== 'stored' && (choices.tail === 'proposed' ? preview.after.tail ?? preview.previousTail : tail) == null)) return null;
  return { bpm: track, values: {
    track: choices.track === 'stored' ? preview.before.track
      : choices.track === 'proposed' ? preview.after.track : track,
    head, tail: finalTail,
  } };
}

export function decideBpm(id: string, accept: boolean, expected: number, proposed: number, invalidate = true,
  token?: string, choices?: TempoChoices, individual = false) {
  const db = requireDb();
  const saved = db.transaction(() => {
    const s = snapshot(id);
    const r = review(id);
    if (!s || s.protectedGrid || !r || r.decision || s.bpm !== expected || r.original_bpm !== expected
      || (r.origin === 'opening' && s.trackBpm != null)
      || r.proposed_bpm !== proposed || (r.origin === 'grid' && r.grid_revision !== s.revision)
      || isHeld(id)) return false;
    const preview = checkedPreview(r, s, token);
    if (preview === false || (accept && !preview)) return false;
    if (choices && (!accept || !preview)) return false;
    if (typeof choices?.track === 'number' && (!individual || !token)) return false;
    const selected = choices && preview ? chosenTempos(s, r, preview, choices) : null;
    if (choices && !selected) return false;
    if (individual && preview && token) {
      preview.individual = true;
      const readings = readingsFor(r.original_bpm, r.proposed_bpm, preview);
      const insert = db.prepare(`INSERT OR REPLACE INTO bpm_listening_evidence
        (track_id, stamp, token, reading, category, incorrect, choice) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const reading of BPM_READINGS) {
        const [before, after] = readings[reading];
        if (preview.automatic?.includes(reading) && (!choices || choices[reading] === 'proposed')) continue;
        const manual = typeof choices?.track === 'number';
        if (manual && reading !== 'track') continue;
        const choice = manual ? 'manual' : accept ? choices?.[reading] ?? 'proposed' : 'stored';
        const category = categoryFor(reading, before, after);
        // An explicit octave adjustment matters even if the estimator agreed
        // with the catalogue. Never count an untouched fallback as confirmation.
        if (!category && choice !== 'manual' && choice !== 'half' && choice !== 'double'
          && (!preview.measured?.[reading] || choice !== 'proposed')) continue;
        insert.run(id, s.stamp, token, reading, category ?? `${reading}:unchanged`,
          choice === 'proposed' || (manual && choices?.track === r.proposed_bpm) ? 0 : 1, choice);
      }
    }
    const chosen = accept ? selected?.bpm ?? r.proposed_bpm : s.bpm;
    if (accept) {
      const estimate = choices?.track === 'stored' ? s.estimate
        : !choices || choices.track === 'proposed' ? preview?.fallback?.source : null;
      writeTempos(id, chosen, selected?.values ?? preview?.after, estimate);
      if (chosen !== s.bpm) markTextVectorDirtyIfSoundChanged(id, ['measured']);
    }
    if (preview) {
      // This state records the actual choices, including a kept or scaled edge.
      preview.state = snapshot(id)!.state;
      db.prepare('UPDATE bpm_review SET preview_json = ? WHERE track_id = ?').run(JSON.stringify(preview), id);
    }
    db.prepare('UPDATE bpm_review SET decision = ?, chosen_bpm = ?, updated_at = CURRENT_TIMESTAMP WHERE track_id = ?')
      .run(accept ? 'accept' : 'keep', chosen, id);
    return true;
  }).immediate();
  if (saved && accept && invalidate) clearBpmCaches();
  return saved;
}

type Job = {
  hybrid?: ReturnType<typeof hybridCounts>;
  guardedIncreases?: boolean;
  library?: boolean;
  pickTime?: boolean;
  recovery?: boolean;
  pickTrackId?: string;
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  batch: string; mode: 'preview' | 'apply' | 'upgrade' | 'remeasure'; total: number; processed: number; suggested: number;
  protectedGrid: number;
  staleTail: number; durationReconciled: number; rejectionReasons: Record<string, number>;
  pulseScored: number; pulseRefined: number; pulseFailed: number; tailRejectionReasons: Record<string, number>;
  reviewed: number; unchanged: number; rejected: number; manual: number; deferred: number;
  applied: number; skipped: number; failed: number; waiting: boolean; error: string | null;
};
let job: Job | null = null;

// Revisit unresolved outcomes and any saved state without a Track reading.
const currentPolicy = `(${currentUpgrade}) AND (u.version = ${BPM_VERSION}
  OR (u.version = 5 AND u.outcome NOT IN ('deferred', 'unavailable'))
  OR (u.version = 4 AND (u.outcome != 'review' OR coalesce(json_extract(r.preview_json, '$.reason'), '') != 'Head and Tail disagree without a qualified Track'))
  OR (u.version = 3 AND u.outcome NOT IN ('review', 'unavailable') AND (t.track_bpm IS NOT NULL OR u.outcome != 'current')))
  AND NOT (u.version < 5 AND u.outcome IN ('deferred', 'unavailable'))
  AND u.outcome != 'undone' AND (t.track_bpm IS NOT NULL OR u.outcome = 'review' OR ${noSuitableBeat})`;

function upgradeScope(limit: number, ids: string[] | null, force: boolean) {
  const served = servedFilter();
  const rows = requireDb().prepare(`SELECT t.id FROM tracks t
    LEFT JOIN bpm_upgrade u ON u.track_id = t.id
    LEFT JOIN bpm_review r ON r.track_id = t.id AND r.stamp = ${BPM_STAMP_SQL}
    LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE (t.bpm > 0 OR (coalesce(t.bpm, 0) = 0 AND t.analysis_version IS NOT NULL)) AND r.decision IS NULL AND NOT ${operatorProtected()}
      ${ids ? 'AND t.id IN (SELECT value FROM json_each(?))' : ''}
      ${force ? '' : `AND NOT coalesce((${currentPolicy}), 0)`}
    ORDER BY t.rowid`).all(...(ids ? [JSON.stringify(ids)] : [])) as { id: string }[];
  const available = served ? rows.filter(row => served(row.id)) : rows;
  return limit ? available.slice(0, limit) : available;
}

// Background picks must not displace an operator scan as the undo target.
function latestUndoableBatch() {
  return requireDb().prepare(`SELECT s.id FROM bpm_scan s WHERE s.undone IS NULL AND EXISTS
    (SELECT 1 FROM bpm_upgrade u WHERE u.batch = s.id AND (u.prior IS NOT NULL OR u.token IS NOT NULL))
    ORDER BY coalesce(json_extract(s.summary, '$.pickTime'), 0), s.rowid DESC LIMIT 1`).pluck().get() as string | undefined;
}

// Keep the last automatic Hybrid change reachable alongside the operator scan.
function latestHybridPick() {
  return requireDb().prepare(`SELECT s.id FROM bpm_scan s WHERE s.undone IS NULL
    AND json_extract(s.summary, '$.pickTime')=1 AND json_extract(s.summary,'$.guardedIncreases')=1
    AND EXISTS (SELECT 1 FROM bpm_upgrade u WHERE u.batch=s.id AND u.outcome='hybrid-increase')
    ORDER BY s.rowid DESC LIMIT 1`).pluck().get() as string | undefined;
}

function latestRecoveryPick() {
  return requireDb().prepare(`SELECT s.id FROM bpm_scan s WHERE s.undone IS NULL
    AND json_extract(s.summary,'$.recovery')=1
    AND EXISTS (SELECT 1 FROM bpm_upgrade u WHERE u.batch=s.id AND u.prior IS NOT NULL)
    ORDER BY s.rowid DESC LIMIT 1`).pluck().get() as string | undefined;
}

export function bpmScanHistory() {
  const undoable = latestUndoableBatch();
  const pick = latestHybridPick();
  const recovery = latestRecoveryPick();
  return requireDb().prepare(`SELECT id, started, summary, undone FROM bpm_scan
    WHERE id IN (SELECT id FROM bpm_scan ORDER BY rowid DESC LIMIT 5) OR id IN (?, ?, ?)
    ORDER BY rowid DESC`).all(undoable ?? null, pick ?? null, recovery ?? null).map(row => {
    const r = row as { id: string; started: string; summary: string; undone: number | null };
    const summary = JSON.parse(r.summary) as Job;
    if (job?.batch === r.id) return { ...r, summary: job, canUndo: r.id === undoable || r.id === pick };
    if (summary.status === 'running') {
      // A process restart can interrupt the scan between commits.
      const totals = requireDb().prepare(`SELECT count(*) AS processed, count(prior) AS applied,
        count(token) AS manual FROM bpm_upgrade WHERE batch = ?`).get(r.id);
      Object.assign(summary, totals, { status: 'cancelled' });
    }
    return { ...r, summary, canUndo: r.id === undoable || r.id === pick || r.id === recovery };
  });
}

function matches(s: Snapshot, now: Snapshot | undefined) {
  return !!now && !now.protectedGrid && now.stamp === s.stamp && now.state === s.state
    && now.bpm === s.bpm && now.estimate === s.estimate && now.revision === s.revision && !isHeld(s.id) && !hasDecision(review(s.id));
}

// Keep unresolved evidence available for a future targeted measurement.
// A deferred result never writes catalogue tempos or creates a listening task.
function commitDeferred(s: Snapshot, result: LibrosaTempos,
  assessment: { reason: string | null; values: Values }, run: Job) {
  const db = requireDb();
  return db.transaction(() => {
    if (!matches(s, reread(s))) return false;
    const priorReview = db.prepare('SELECT * FROM bpm_review WHERE track_id = ? AND decision IS NULL')
      .get(s.id) as { preview_json: string | null } | undefined;
    if (priorReview) {
      let previousReason: string | null = null;
      try { previousReason = JSON.parse(priorReview.preview_json ?? '{}').reason ?? null; } catch { return false; }
      if (previousReason !== assessment.reason) return false;
    }
    if (run.library && priorReview) db.prepare('INSERT OR IGNORE INTO bpm_scan (id, summary) VALUES (?, ?)')
      .run(run.batch, JSON.stringify(run));
    const prior = priorReview ? JSON.stringify({
      bpm: s.bpm, track: s.trackBpm, head: s.head, tail: s.tail, estimate: s.estimate, review: priorReview,
    }) : null;
    const evidence = JSON.stringify({
      reason: assessment.reason, values: assessment.values, sourceSha: result.source_sha256,
    });
    db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(s.id);
    db.prepare(`INSERT OR REPLACE INTO bpm_upgrade
      (track_id, stamp, version, batch, outcome, revision, state, bpm, prior, token, deferred_json)
      VALUES (?, ?, ?, ?, 'deferred', ?, ?, ?, ?, NULL, ?)`)
      .run(s.id, s.stamp, BPM_VERSION, run.batch, s.revision, s.state, s.bpm ?? 0, prior, evidence);
    return true;
  }).immediate();
}

function commitEstimate(s: Snapshot, run: Job) {
  const db = requireDb();
  return db.transaction(() => {
    if (!matches(s, reread(s))) return false;
    db.prepare(`INSERT OR REPLACE INTO bpm_upgrade
      (track_id, stamp, version, batch, outcome, revision, state, bpm, prior, token)
      VALUES (?, ?, ?, ?, 'estimated', ?, ?, ?, NULL, NULL)`)
      .run(s.id, s.stamp, BPM_VERSION, run.batch, s.revision, s.state, s.bpm);
    return true;
  }).immediate();
}

function commitUpgrade(s: Snapshot, result: LibrosaTempos, change: Change | null,
  run: Job, stats: TrustStats, rejected = false,
  fallback?: { bpm: number; values: Values; source: string | null }) {
  const db = requireDb();
  return db.transaction(() => {
    if (!matches(s, reread(s))) return false;
    const priorReview = db.prepare('SELECT * FROM bpm_review WHERE track_id = ? AND decision IS NULL').get(s.id);
    const pending = change?.preview.reason || change?.grid;
    const next = fallback ?? (!change ? null : pending ? null : { bpm: change.bpm, values: change.preview.after });
    const estimate = fallback?.source ?? null;
    const changed = next && (s.bpm !== next.bpm || s.estimate !== estimate || s.head !== next.values.head ||
      s.tail !== next.values.tail || s.trackBpm !== next.values.track);
    if (changed) {
      writeTempos(s.id, next.bpm, next.values, estimate);
      if (next.bpm !== s.bpm) markTextVectorDirtyIfSoundChanged(s.id, ['measured']);
    }
    if ((run.library || run.recovery) && (changed || pending || priorReview)) {
      db.prepare('INSERT OR IGNORE INTO bpm_scan (id, summary) VALUES (?, ?)').run(run.batch, JSON.stringify(run));
    }
    const now = reread(s)!;
    if (!rejected) db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(s.id);
    if (pending && change) {
      // Individual undo restores the post-upgrade baseline. Batch undo owns
      // the earlier state and refuses to overwrite a later listening decision.
      const p = change.preview;
      p.automatic = BPM_READINGS.filter(key => key === 'track'
        ? now.bpm === change.bpm && now.trackBpm === p.after.track
        : now[key] === p.after[key]);
      p.state = now.state;
      p.before = { track: now.trackBpm, head: now.head, tail: now.tail };
      p.previousTail = now.tail ?? now.outro;
      if (!saveSuggestion(now, result, change)) throw new Error('Stale BPM proposal');
    }
    if (!changed && !pending && !priorReview && !rejected && !fallback) {
      const retained = db.prepare(`UPDATE bpm_upgrade SET version = ?
        WHERE outcome = 'current' AND token IS NULL AND track_id = ? AND stamp = ? AND revision IS ? AND state = ? AND bpm = ?`)
        .run(BPM_VERSION, s.id, s.stamp, s.revision, now.state, now.bpm);
      if (retained.changes) return { changed: false, manual: false };
    }
    const prior = changed || priorReview || s.initialGrid ? JSON.stringify({
      bpm: s.bpm, track: s.trackBpm, head: s.head, tail: s.tail, estimate: s.estimate, review: priorReview ?? null,
      initialGrid: !!s.initialGrid,
    }) : null;
    db.prepare(`INSERT OR REPLACE INTO bpm_upgrade
      (track_id, stamp, version, batch, outcome, revision, state, bpm, prior, token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(s.id, s.stamp, BPM_VERSION, run.batch,
      fallback ? 'estimated' : rejected ? 'unavailable' : pending ? 'review' : 'current', s.revision, now.state, now.bpm ?? 0, prior,
      pending ? change?.preview.token : null);
    return { changed: !!changed, manual: !!pending };
  }).immediate();
}

export function undoBpmScan(batch: string) {
  const db = requireDb();
  const restored = db.transaction(() => {
    if (bpmReviewBusy() || (latestUndoableBatch() !== batch && latestHybridPick() !== batch && latestRecoveryPick() !== batch)) return null;
    let count = undoHybridIncreases({ batch });
    const rows = db.prepare(`SELECT u.track_id AS id, u.prior, u.token FROM bpm_upgrade u
      JOIN tracks t ON t.id = u.track_id LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
      LEFT JOIN bpm_review r ON r.track_id = t.id
      WHERE u.batch = ? AND u.outcome != 'hybrid-increase' AND ${currentUpgrade}
      AND (NOT ${readyGrid()} OR (json_extract(u.prior, '$.initialGrid') = 1
        AND u.revision IS g.revision)) AND r.decision IS NULL
      AND (r.track_id IS NULL OR u.token IS NOT NULL)`).all(batch) as
      { id: string; prior: string | null; token: string | null }[];
    for (const row of rows) {
      if (isHeld(row.id)) continue;
      const prior = row.prior ? JSON.parse(row.prior) as Values & {
        bpm: number; estimate?: string | null; review?: Record<string, string | number | null> | null;
      } : null;
      if (prior) {
        writeTempos(row.id, prior.bpm, prior, prior.estimate ?? null);
        markTextVectorDirtyIfSoundChanged(row.id, ['measured']);
        count++;
      }
      if (row.token) {
        db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(row.id);
        if (!prior) count++;
      }
      if (prior?.review) {
        const r = prior.review;
        db.prepare(`INSERT OR REPLACE INTO bpm_review
          (track_id, stamp, original_bpm, proposed_bpm, raw_bpm, origin, grid_sha, grid_revision,
           decision, chosen_bpm, updated_at, preview_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(r.track_id, r.stamp, r.original_bpm, r.proposed_bpm, r.raw_bpm, r.origin, r.grid_sha,
            r.grid_revision, r.decision, r.chosen_bpm, r.updated_at, r.preview_json);
      }
      // An explicit scan may revisit a restored recording. The queue must
      // leave it alone until its recording or saved readings change.
      const restored = snapshot(row.id)!;
      db.prepare(`UPDATE bpm_upgrade SET outcome='undone', state=?, bpm=?, prior=NULL,
        token=NULL, deferred_json=NULL WHERE track_id=?`).run(restored.state, restored.bpm ?? 0, row.id);
    }
    db.prepare('UPDATE bpm_scan SET undone = ? WHERE id = ?').run(count, batch);
    return count;
  }).immediate();
  if (restored) clearBpmCaches();
  return restored;
}


function selectedScope(limit: number, ids: string[] | null) {
  return {
    sql: `WITH selected AS (SELECT t.id FROM tracks t WHERE t.bpm > 0
      ${ids ? 'AND t.id IN (SELECT value FROM json_each(?))' : ''} ORDER BY t.rowid LIMIT ?)`,
    args: [...(ids ? [JSON.stringify(ids)] : []), limit || -1],
  };
}

function eligibleInScope(limit: number, ids: string[] | null) {
  const scope = selectedScope(limit, ids);
  return { sql: `${scope.sql} SELECT s.id FROM selected s JOIN tracks t ON t.id = s.id
    JOIN bpm_review r ON r.track_id = t.id LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE ${eligiblePreview()}`, args: scope.args };
}

export function bpmApprovalBatch(limit: number, ids: string[] | null) {
  const query = eligibleInScope(limit, ids);
  const rows = requireDb().prepare(query.sql.replace('SELECT s.id FROM selected s',
    "SELECT s.id, json_extract(r.preview_json, '$.token') AS token FROM selected s") + ' ORDER BY s.id')
    .all(...query.args) as { id: string; token: string }[];
  const served = servedFilter();
  const entries = rows.filter(r => r.token && (!served || served(r.id)));
  const token = createHash('sha256').update(JSON.stringify([getDbNonce(), limit, ids, entries])).digest('hex');
  return { token, entries, count: entries.length };
}

export function hasEligibleBpmPreview(limit: number, ids: string[] | null) {
  return bpmApprovalBatch(limit, ids).count > 0;
}
export function bpmReviewJob() { return job; }
export function bpmReviewBusy() { return job?.status === 'running' || job?.status === 'cancelling'; }
export function cancelBpmReview() {
  if (job?.status !== 'running') return false;
  job.status = 'cancelling';
  return true;
}

function newRun(mode: Job['mode']): Job {
  return { batch: randomUUID(), status: 'running', mode, total: 0, processed: 0, suggested: 0,
    protectedGrid: 0, staleTail: 0, durationReconciled: 0, rejectionReasons: {}, tailRejectionReasons: {},
    pulseScored: 0, pulseRefined: 0, pulseFailed: 0, reviewed: 0, unchanged: 0, rejected: 0, manual: 0, deferred: 0,
    applied: 0, skipped: 0, failed: 0, waiting: false, error: null };
}

async function measureBpm(s: Snapshot, run: Job, stats: TrustStats, completePath?: string, measuredResult?: LibrosaTempos, stillAllowed?: () => boolean) {
  const id = s.id;
  const db = requireDb();
  const nonce = getDbNonce();
  const upgrade = run.mode !== 'preview';
  let result: LibrosaTempos;
  if (measuredResult) result = measuredResult;
  else {
    try {
      result = await compareLibrosaTempos(id, tailWindowFor(s), true, completePath, true);
    } catch {
      result = await compareLibrosaTempos(id, tailWindowFor(s), false, completePath, true);
    }
  }
  if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
  if (run.status !== 'running' || (stillAllowed && !stillAllowed())) { run.skipped++; return; }
  if (result.reason === 'stale-tail-window') result = { ...result, reason: undefined, tail: undefined, stale_tail_window: true };
  if (result.tail?.rejection) {
    const reason = result.tail.rejection;
    run.tailRejectionReasons[reason] = (run.tailRejectionReasons[reason] ?? 0) + 1;
  }
  if (result.duration_reconciled) run.durationReconciled++;
  if (result.stale_tail_window || result.reason === 'stale-tail-window') run.staleTail++;
  // A failed Full Track qualification can still have an original Basic
  // measurement. If even that is unavailable, retain the catalogue reading
  // as a labelled baseline for a future remeasurement.
  const fallback = () => {
    if (valid(result.track?.bpm)) return false;
    if (result.reason !== 'recording-too-long' && (result.reason || !result.source_sha256)) return false;
    // Keep an already qualified Track when the new measurement is weaker.
    if (valid(s.trackBpm) && !s.estimate) return false;
    const basic = valid(result.legacy_head);
    if (run.recovery && !safeRecoveryTempo(s.bpm, basic)) {
      if (basic && result.source_sha256) commitDeferred(s, result, {
        reason: 'Outside automatic recovery limits', values: { track: basic, head: null, tail: null },
      }, run);
      run.rejected++;
      return true;
    }
    const track = basic ?? valid(s.trackBpm) ?? valid(s.bpm);
    if (track == null) {
      if (s.bpm) return false;
      run.rejected++;
      if (upgrade && !review(id)) commitUpgrade(s, result, null, run, stats, true);
      return true;
    }
    const edges = !result.reason && result.source_sha256 ? result : null;
    const values = {
      track,
      head: valid(edges?.head?.candidate) ?? s.head,
      tail: (edges?.stale_tail_window ? null : valid(edges?.tail?.candidate)) ?? s.tail,
    };
    const source = basic != null ? 'legacy-head' : valid(s.trackBpm) && s.estimate ? s.estimate : 'catalogue';
    const prior = review(id);
    if (prior && !s.initialGrid) {
      // Only consume an identical fallback preview. Preserve unrelated pending work.
      let p: Preview | undefined;
      try { p = JSON.parse(prior.preview_json ?? 'null'); } catch { /* preserve malformed reviews */ }
      if (!upgrade || !p || p.fallback?.source !== source || p.reason || prior.original_bpm !== s.bpm
        || !checkedPreview(prior, s, p.token) || p.sha !== (result.source_sha256 ?? '')
        || p.after.track !== track || p.after.head !== values.head || p.after.tail !== values.tail) {
        run.skipped++;
        return true;
      }
    }
    if (!upgrade) {
      if (s.bpm === track && s.trackBpm === track && s.estimate === source
        && s.head === values.head && s.tail === values.tail) run.unchanged++;
      else if (saveSuggestion(s, result, { bpm: track, grid: null, preview: {
        token: randomUUID(), state: s.state, sha: result.source_sha256 ?? '', reason: null,
        before: { track: s.trackBpm, head: s.head, tail: s.tail }, after: values,
        previousTail: s.tail ?? s.outro, previousEstimate: s.estimate,
        freshAssessment: true, fallback: { version: 1, source },
      } })) run.suggested++;
      else run.skipped++;
      return true;
    }
    const saved = commitUpgrade(s, result, null, run, stats, false, { bpm: track, values, source });
    if (!saved) run.skipped++;
    else if (saved.changed) run.applied++;
    else run.unchanged++;
    return true;
  };
  if (fallback()) return;
  let assessment: Awaited<ReturnType<typeof assessFreshLibrosa>>;
  try {
    assessment = await assessFreshLibrosa(id, result);
  } catch {
    run.pulseFailed++;
    run.failed++;
    return;
  }
  if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
  if (run.status !== 'running' || (stillAllowed && !stillAllowed())) { run.skipped++; return; }
  if (assessment?.reason) {
    if (upgrade && !commitDeferred(s, result, assessment, run)) { run.skipped++; return; }
    run.pulseScored++;
    if (assessment.score.switched) run.pulseRefined++;
    run.deferred++;
    return;
  }
  // An incomplete rescan cannot replace a provisional Track with an edge.
  if (s.estimate && !assessment?.values.track) {
    run.rejected++;
    run.rejectionReasons['no-qualified-tempo'] = (run.rejectionReasons['no-qualified-tempo'] ?? 0) + 1;
    return;
  }
  if (!assessment || assessment.catalogue == null) {
    run.rejected++;
    const reason = assessment?.values.tail ? 'tail-only' : assessment?.values.head ? 'head-only'
      : result.reason || (!result.source_sha256 ? 'missing-source-hash' : 'no-qualified-tempo');
    const known = ['source-not-complete', 'recording-too-long', 'duration-mismatch',
      'missing-source-hash', 'no-qualified-tempo', 'head-only', 'tail-only'];
    const key = known.includes(reason) ? reason : 'other';
    run.rejectionReasons[key] = (run.rejectionReasons[key] ?? 0) + 1;
    if (upgrade && !review(id) && (reason === 'recording-too-long' || (!result.reason && result.source_sha256))) {
      commitUpgrade(s, result, null, run, stats, true);
    }
    return;
  }
  run.pulseScored++;
  const { values, score, reason } = assessment;
  if (score.switched) run.pulseRefined++;
  const before = { track: s.trackBpm, head: s.head, tail: s.tail };
  // Agreement between edges cannot replace a qualified Track on a retry.
  const track = values.track ?? valid(s.trackBpm);
  const after = { track, head: values.head ?? s.head, tail: values.tail ?? s.tail };
  const bpm = track ?? assessment.catalogue;
  if (run.recovery && !safeRecoveryTempo(s.bpm, track)) {
    if (track) commitDeferred(s, result, { reason: 'Outside automatic recovery limits', values }, run);
    run.rejected++;
    return;
  }
  const raw = { track: valid(result.track?.bpm), head: valid(result.head?.candidate), tail: valid(result.tail?.candidate) };
  const preview: Preview = {
    token: randomUUID(), before, after, previousTail: s.tail ?? s.outro, reason, state: s.state,
    previousEstimate: s.estimate,
    sha: result.source_sha256!, measured: raw, freshAssessment: true, correction: assessment.correction ?? undefined,
    ...(reason && { pulseReason: reason }),
    measurement: { version: 'librosa-refined-v1', scoring: 'scored', raw, refined: values },
    ...(result.windows && result.duration_s && { timeline: { duration: result.duration_s, ...result.windows } }),
  };
  const change: Change = { bpm, preview, grid: null };
  const complete = !result.stale_tail_window && Object.values(raw).every(v => v != null);
  const prior = review(id);
  if (prior && !s.initialGrid && !prior.decision && !complete) { run.skipped++; return; }
  const unchanged = bpm === s.bpm && before.track === after.track && before.head === after.head && before.tail === after.tail
    && !(s.estimate && values.track != null);
  if (unchanged && !reason) {
    if (upgrade && !commitUpgrade(s, result, null, run, stats)) { run.skipped++; return; }
    if (!upgrade && complete) db.transaction(() => {
      if (matches(s, reread(s))) db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(id);
    }).immediate();
    run.unchanged++;
    return;
  }
  if (upgrade) {
    const saved = commitUpgrade(s, result, change, run, stats);
    if (!saved) { run.skipped++; return; }
    if (saved.changed) run.applied++;
    if (saved.manual) run.manual++;
  } else {
    if (!saveSuggestion(s, result, change)) { run.skipped++; return; }
    if (reason) run.manual++;
  }
  run.suggested++;

}

// Background work cannot preempt a running decode. Reserve transition time
// and reject late results if the pair or playback budget changes.
const hybridAttempts = new Map<string, number>();
let hybridPicking = false;
// An analyzer image without the check cannot answer for any track.
let hybridOutdatedUntil = 0;
const recoveryAttempts = new Map<string, number>();

// Recover first assessments when a ready grid arrived before Librosa.
// This runs on encounter even when optional Hybrid corrections are off.
export async function prepareQueuedBpmRecovery(ids: string[], secondsLeft: () => number | null) {
  const db = getDb();
  const nonce = getDbNonce();
  const safe = () => {
    const audio = settings().audio;
    const left = secondsLeft();
    return !!db && db === getDb() && nonce === getDbNonce() && audio.wholeTrackBeatGrids
      && !audio.beatGridBackgroundPaused && !quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio)
      && !bpmReviewBusy() && !analyzerJobWaiting('pick-time-grid')
      && left != null && Number.isFinite(left) && left >= 90;
  };
  if (!db || !ids.length || hybridPicking || anyAnalyzerJobActive() || !safe()) return 'defer' as const;
  const eligible = db.prepare(`SELECT 1 FROM tracks t JOIN whole_track_beat_grids g ON g.track_id=t.id
    WHERE t.id=? AND ${initialGrid()} AND t.bpm>0 AND t.decoded_duration_ms BETWEEN 1 AND 900000
    AND t.file_size BETWEEN 1 AND 134217728`);
  const served = servedFilter();
  const id = ids.find(id => (recoveryAttempts.get(id) ?? 0) <= Date.now()
    && (!served || served(id)) && !isHeld(id) && eligible.get(id));
  if (!id) return 'idle' as const;
  if (!claimAnalyzerJob('pick-time-grid')) return 'defer' as const;
  const run = newRun('upgrade');
  run.pickTime = true;
  run.recovery = true;
  run.pickTrackId = id;
  run.total = 1;
  hybridPicking = true;
  try {
    const s = snapshot(id);
    if (s?.initialGrid && !review(id) && safe()) {
      try {
        await measureBpm(s, run, bpmTrustStats(), undefined, undefined, () => safe() && !!eligible.get(id));
        run.processed++;
        run.status = 'complete';
      } catch (error) {
        run.status = 'failed';
        run.failed++;
        run.error = error instanceof Error ? error.message : 'BPM recovery failed';
      }
      if (run.applied && db === getDb() && nonce === getDbNonce()) {
        db.prepare('UPDATE bpm_scan SET summary=? WHERE id=?').run(JSON.stringify(run), run.batch);
        clearBpmCaches();
      }
    }
  } finally {
    hybridPicking = false;
    releaseAnalyzerJob('pick-time-grid');
    // Retry interrupted work sooner than a completed, inconclusive reading.
    recoveryAttempts.set(id, Date.now() + (run.status === 'complete' && !run.failed && !run.skipped
      ? 24 * 60 * 60_000 : 15 * 60_000));
    if (recoveryAttempts.size > 1000) recoveryAttempts.delete(recoveryAttempts.keys().next().value!);
  }
  return 'worked' as const;
}

export async function prepareQueuedHybrid(ids: string[], secondsLeft: () => number | null) {
  const db = getDb();
  if (!db || hybridPicking || !ids.length || !settings().audio.pickTimeHybrid || Date.now() < hybridOutdatedUntil) return;
  const nonce = getDbNonce();
  const safe = () => {
    const audio = settings().audio;
    if (!audio.pickTimeHybrid || !audio.wholeTrackBeatGrids || audio.beatGridBackgroundPaused
      || quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio) || bpmReviewBusy()
      || db !== getDb() || nonce !== getDbNonce() || analyzerJobWaiting('pick-time-grid')) return false;
    const left = secondsLeft();
    return left != null && Number.isFinite(left) && left >= 90;
  };
  if (anyAnalyzerJobActive() || !safe()) return;
  for (const id of hybridAttempts.keys()) if (!ids.includes(id)) hybridAttempts.delete(id);
  const served = servedFilter();
  const pending = ids.filter(id => (hybridAttempts.get(id) ?? 0) <= Date.now() && (!served || served(id))
    && db.prepare('SELECT 1 FROM tracks WHERE id=? AND duration_sec > 0 AND duration_sec <= 900 AND file_size <= 134217728').get(id));
  if (!pending.length) return;
  const rows = hybridScanScope(pending);
  const row = pending.map(id => rows.find(r => r.id === id && r.batch)).find(Boolean);
  if (!row) return;
  const run = newRun('upgrade');
  run.pickTime = true;
  run.pickTrackId = row.id;
  run.guardedIncreases = true;
  run.total = 1;
  run.hybrid = hybridCounts();
  hybridPicking = true;
  try {
    const result = await assessHybridRow(row, safe, { batch: run.batch, summary: run });
    if (result === 'applied') clearBpmCaches();
    if (result === 'outdated') {
      hybridOutdatedUntil = Date.now() + 60 * 60_000;
      console.warn('[hybrid] the analyzer predates Hybrid BPM checks; update it to use them. Trying again in an hour.');
    }
  } finally {
    hybridPicking = false;
    hybridAttempts.set(row.id, Date.now() + 15 * 60_000);
  }
}

// One speculative measurement per watcher tick. Bound retries to the two
// queue positions so a failed request cannot monopolise the analyzer.
const nextBpmAttempt = new Map<string, number>();
export async function prepareQueuedLibrosa(ids: string[], allowed: () => boolean) {
  const db = getDb();
  if (!db || !ids.length || bpmReviewBusy() || !allowed()) return;
  for (const id of nextBpmAttempt.keys()) if (!ids.includes(id)) nextBpmAttempt.delete(id);
  const served = servedFilter();
  for (const id of ids) {
    if ((nextBpmAttempt.get(id) ?? 0) > Date.now() || (served && !served(id)) || isHeld(id)) continue;
    const due = db.prepare(`SELECT 1 FROM tracks t
      LEFT JOIN bpm_upgrade u ON u.track_id = t.id
      LEFT JOIN bpm_review r ON r.track_id = t.id AND r.stamp = ${BPM_STAMP_SQL}
      LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
      WHERE t.id = ? AND t.duration_sec > 0 AND t.duration_sec <= 900
        AND coalesce(t.file_size, 0) <= 134217728 AND r.track_id IS NULL
        AND NOT ${readyGrid()} AND NOT coalesce((${currentPolicy}), 0)
        AND NOT coalesce((u.outcome = 'undone' AND ${currentUpgrade}), 0)`).get(id);
    if (!due) continue;
    if (!claimAnalyzerJob('pick-time-grid')) return;
    try {
      const guard = () => allowed() && !bpmReviewBusy() && !review(id) && !isHeld(id);
      await libraryBpmPass(guard)(id, () => {});
      clearBpmCaches();
    } finally {
      nextBpmAttempt.set(id, Date.now() + 15 * 60_000);
      releaseAnalyzerJob('pick-time-grid');
    }
    return;
  }
}

// Measure before the Library writes its other facets. Keep the previous
// catalogue values until the same proposal engine has assessed this result.
export function libraryBpmPass(pickAllowed?: () => boolean) {
  const stats = bpmTrustStats();
  const run = newRun('upgrade');
  run.library = true;
  if (pickAllowed) run.pickTime = true;
  return async (id: string, writeAnalysis: () => void, completePath?: string, measuredWindow?: TailWindow | null) => {
    const db = requireDb();
    const nonce = getDbNonce();
    const before = snapshot(id, true);
    const window = measuredWindow === undefined ? tailWindowFor(before) : measuredWindow;
    // An unmeasured recording has no legacy BPM to compare against. Keep
    // ingestion separate from the proposal and upgrade policy.
    if (before && !before.bpm && !before.protectedGrid && !isHeld(id) && !hasDecision(review(id))) {
      let result: LibrosaTempos | undefined;
      let assessment: Awaited<ReturnType<typeof assessFreshLibrosa>> = null;
      try {
        result = await compareLibrosaTempos(id, window, true, completePath, true);
        assessment = await assessFreshLibrosa(id, result);
      } catch {
        // The regular analysis still owns key, intro and other facets.
        result = undefined;
      }
      if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
      if (pickAllowed && !pickAllowed()) return;
      if (!result || (result.reason && result.reason !== 'recording-too-long')
        || (!result.reason && (!result.source_sha256 || ((valid(result.track?.bpm) || valid(result.head?.candidate) || valid(result.tail?.candidate)) && !assessment)))) {
        // Older analyzers may only support the original analysis. Leave
        // the upgrade unstamped so a later BPM pass can try again.
        db.transaction(() => {
          if (matches(before, snapshot(id, true))) writeAnalysis();
        }).immediate();
        return;
      }
      const values = assessment?.values ?? { track: null, head: null, tail: null };
      const saved = db.transaction(() => {
        const current = snapshot(id, true);
        const fresh = !!current && matches(before, current) && !isHeld(id) && !hasDecision(review(id));
        writeAnalysis();
        if (!current) return false;
        if (!fresh) {
          db.prepare('UPDATE tracks SET bpm=?, track_bpm=?, head_bpm=?, tail_bpm=? WHERE id=?')
            .run(current.bpm, current.trackBpm, current.head, current.tail, id);
          db.prepare("UPDATE tracks SET outro_json=json_set(outro_json, '$.bpm', ?) WHERE id=? AND json_valid(outro_json)")
            .run(current.outro, id);
          return false;
        }
        // Preserve independently measured fields on a retry and prevent the
        // generic analysis writer from substituting Head for Track.
        const written = snapshot(id, true);
        const estimate = current.trackBpm == null && values.track == null
          ? freshTrackEstimate(result, written?.bpm) : null;
        const track = current.trackBpm ?? values.track ?? estimate?.bpm ?? null;
        const head = current.head ?? values.head;
        const tail = current.tail ?? values.tail;
        db.prepare('UPDATE tracks SET bpm=?, track_bpm=?, head_bpm=?, tail_bpm=?, track_bpm_estimate=? WHERE id=?')
          .run(track, track, head, tail, current.trackBpm != null ? current.estimate : estimate?.source ?? null, id);
        db.prepare("UPDATE tracks SET outro_json=json_set(outro_json, '$.bpm', ?) WHERE id=? AND json_valid(outro_json)")
          .run(values.tail ?? current.outro, id);
        return true;
      }).immediate();
      if (!saved) return;
      const now = snapshot(id, true);
      if (now && !now.protectedGrid && result && now.estimate) {
        if (assessment?.reason) commitDeferred(now, result, assessment, run);
        else commitEstimate(now, run);
        return;
      }
      if (now && !now.protectedGrid && result && assessment?.reason) {
        commitDeferred(now, result, assessment, run);
        return;
      }
      if (now && !now.protectedGrid && result && !valid(result.track?.bpm) && now.bpm && !result.reason) {
        await measureBpm(now, run, stats, completePath, result, pickAllowed);
        return;
      }
      if (now && !now.protectedGrid && result && !result.reason && result.source_sha256 && (assessment || !valid(result.track?.bpm))) {
        commitUpgrade(now, result, null, run, stats, !now.bpm);
      } else if (now && !now.protectedGrid && result?.reason === 'recording-too-long') {
        commitUpgrade(now, result, null, run, stats, true);
      }
      return;
    }
    let result: LibrosaTempos | undefined;
    if (before && !before.protectedGrid && !isHeld(id) && !hasDecision(review(id))) {
      try {
        result = await compareLibrosaTempos(id, window, true, completePath, true);
      } catch {
        result = undefined;
      }
    }
    if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
    if (pickAllowed && (!pickAllowed() || !before || !matches(before, snapshot(id, true)))) return;
    // The normal writer also updates outro metadata. Preserve its BPM and
    // any explicit tail override until the measured proposal is accepted.
    const stillCurrent = !!pickAllowed || db.transaction(() => {
      const current = snapshot(id, true);
      const fresh = !!before && matches(before, current);
      writeAnalysis();
      if (!current) return false;
      const written = snapshot(id, true);
      if (fresh && !current.bpm) {
        // A missing Track candidate does not invalidate independent windows.
        // Use the opening as a baseline, never as a qualified Track. Keep the
        // ordinary outro when the comparison has no replacement for it.
        if (!result || result.reason || !result.source_sha256) return true;
        if (!valid(written?.bpm) && valid(result.head?.candidate)) {
          db.prepare('UPDATE tracks SET bpm = ?, head_bpm = ? WHERE id = ?')
            .run(result.head!.candidate, result.head!.candidate, id);
        }
        if (valid(written?.bpm) && valid(result.tail?.candidate) && current.outro == null) {
          db.prepare(`UPDATE tracks SET outro_json = json_set(outro_json, '$.bpm', NULL)
            WHERE id = ? AND json_valid(outro_json)`).run(id);
        }
        return true;
      }
      db.prepare('UPDATE tracks SET bpm = ?, track_bpm = ?, head_bpm = ?, tail_bpm = ? WHERE id = ?')
        .run(current.bpm, current.trackBpm,
          current.head ?? (!current.bpm && fresh ? written?.head ?? null : null), current.tail, id);
      db.prepare(`UPDATE tracks SET outro_json = json_set(outro_json, '$.bpm', ?)
        WHERE id = ? AND json_valid(outro_json)`).run(current.outro, id);
      return fresh;
    }).immediate();
    const s = snapshot(id, true);
    if (!stillCurrent || !result || !s || s.protectedGrid || isHeld(id) || hasDecision(review(id))) return;
    // The ordinary analysis can discover new edges. Do not apply a Tail
    // measured at the old placement; a later pass can measure the new one.
    if (JSON.stringify(window) !== JSON.stringify(tailWindowFor(s))) return;
    if (!s.bpm) {
      // No catalogue baseline for a proposal. Only stamp a definitive answer.
      if (result.reason === 'recording-too-long' || (!result.reason && result.source_sha256)) {
        commitUpgrade(s, result, null, run, stats, true);
      }
      return;
    }
    // Existing-library analysis can change BPMs too. Record these changes
    // in the same undo history as an explicit upgrade scan.
    run.total++;
    try {
      await measureBpm(s, run, stats, completePath, result, pickAllowed);
    } finally {
      run.processed++;
      if (db === getDb() && nonce === getDbNonce()) {
        db.prepare('UPDATE bpm_scan SET summary = ? WHERE id = ?')
          .run(JSON.stringify({ ...run, status: 'complete' }), run.batch);
      }
    }
  };
}

// Maintenance refuses a start. Other analyzer jobs pause a running scan between tracks.
export function startBpmReview(
  mode: Job['mode'], limit: number, ids: string[] | null, maintenanceBusy: () => boolean,
  mustWait: () => boolean = maintenanceBusy, approvalToken?: string,
  guardedIncreases = false,
) {
  const db = getDb();
  if (!db || bpmReviewBusy() || maintenanceBusy()) return false;
  if (guardedIncreases && (guardedIncreases !== true || mode !== 'upgrade' || !settings().audio.wholeTrackBeatGrids)) return false;
  const approval = mode === 'apply' ? bpmApprovalBatch(limit, ids) : null;
  if (mode === 'apply' && (!approval?.count || approval.token !== approvalToken)) return false;
  const approvalTokens = new Map(approval?.entries.map(e => [e.id, e.token]));
  const stats = bpmTrustStats();
  const nonce = getDbNonce();
  const run = newRun(mode);
  if (guardedIncreases) run.guardedIncreases = true;
  const upgrade = mode === 'upgrade' || mode === 'remeasure';
  job = run;
  void (async () => {
    let quiet: QuietState = { quietSince: null };
    try {
      const selected = selectedScope(limit, ids);
      const withHybrid = settings().audio.wholeTrackBeatGrids && (mode === 'upgrade' || mode === 'preview');
      let rows: { id: string; hybrid?: ReturnType<typeof hybridScanScope>[number] }[];
      if (approval) rows = approval.entries;
      else if (upgrade) rows = upgradeScope(limit, ids, mode === 'remeasure');
      else {
        // Preserve the existing scope of Apply eligible changes. With grids on,
        // preview only outstanding Librosa work within that selection.
        rows = db.prepare(`${selected.sql} SELECT id FROM selected`).all(...selected.args) as { id: string }[];
        if (withHybrid) {
          const outstanding = new Set(upgradeScope(0, ids, false).map(row => row.id));
          rows = rows.filter(row => outstanding.has(row.id));
        }
      }
      if (withHybrid) {
        run.hybrid = hybridCounts();
        // A single track limit across both paths, with normal upgrades first.
        if (!limit || rows.length < limit) {
          const pending = hybridScanScope(ids, guardedIncreases);
          for (const hybrid of pending) {
            if (limit && rows.length >= limit) break;
            rows.push({ id: hybrid.id, hybrid });
          }
        }
      }
      const served = servedFilter();
      run.total = rows.length;
      if (upgrade && run.total) {
        db.prepare('INSERT INTO bpm_scan (id, summary) VALUES (?, ?)').run(run.batch, JSON.stringify(run));
      }
      for (const { id, hybrid } of rows) {
        await yieldTurn();
        while (run.status === 'running') {
          const audio = settings().audio;
          const enabled = mode !== 'apply' && quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio);
          const count = enabled ? await probeListenerCount() : null;
          const gate = quietGateDecision(quiet, { enabled, count, now: Date.now(), quietAfterMs: quietAfterMinutes(audio) * 60_000 });
          quiet = gate.state;
          run.waiting = mustWait() || !gate.proceed;
          if (!run.waiting) break;
          await delay(1500);
        }
        run.waiting = false;
        if (run.status !== 'running') break;
        if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
        try {
          if ((served && !served(id)) || isHeld(id)) { run.skipped++; continue; }
          // Never fall through to a catalogue write if a grid disappears or
          // permission changes mid-scan. Apply and re-measure never enter here.
          if (hybrid && run.hybrid) {
            // One answer covers the whole scan: the same image serves them all.
            if (run.hybrid.outdated) { run.hybrid.outdated++; continue; }
            const outcome = await assessHybridRow(hybrid, () => run.status === 'running'
              && db === getDb() && nonce === getDbNonce() && !maintenanceBusy(), guardedIncreases ? run.batch : undefined);
            run.hybrid[outcome]++;
            if (outcome === 'applied') run.applied++;
            continue;
          }
          const s = snapshot(id);
          if (!s || (!s.bpm && !upgrade)) { run.skipped++; continue; }
          if (s.protectedGrid) { run.protectedGrid++; run.skipped++; continue; }
          const r = review(id);
          if (hasDecision(r)) { run.reviewed++; run.skipped++; continue; }
          if (mode === 'apply') {
            if (!r?.preview_json || r.decision) { run.skipped++; continue; }
            const preview: Preview = JSON.parse(r.preview_json);
            if (!preview.reason && preview.token === approvalTokens.get(id) && decideBpm(id, true, r.original_bpm, r.proposed_bpm, false, approvalTokens.get(id))) run.applied++;
            else run.skipped++;
            continue;
          }
          if (!s.bpm && r) { run.skipped++; continue; }
          await measureBpm(s, run, stats);
          // The first assessment can create a Basic control for a ready grid.
          // Evaluate it in this guarded scan, using the same undo batch.
          if (s.initialGrid && guardedIncreases && run.hybrid && run.status === 'running') {
            const fresh = hybridScanScope([id], true)[0];
            if (fresh) {
              const outcome = await assessHybridRow(fresh, () => run.status === 'running'
                && db === getDb() && nonce === getDbNonce() && !maintenanceBusy(), run.batch);
              run.hybrid[outcome]++;
              if (outcome === 'applied') run.applied++;
            }
          }
        } catch {
          run.failed++;
        } finally {
          run.processed++;
        }
      }
      run.status = run.status === 'cancelling' ? 'cancelled' : 'complete';
    } catch (err) {
      run.status = 'failed';
      run.error = err instanceof Error && err.message === 'The library changed.' ? err.message : 'BPM job failed.';
    } finally {
      run.waiting = false;
      if (run.applied) clearBpmCaches();
      if (upgrade && run.total && db === getDb() && nonce === getDbNonce()) {
        try {
          db.prepare('UPDATE bpm_scan SET summary = ? WHERE id = ?').run(JSON.stringify(run), run.batch);
        } catch {
          run.status = 'failed';
          run.error = 'Could not save scan history.';
        }
      }
    }
  })();
  return true;
}
