// Preview and apply BPM-only changes. Catalogue writes require an explicit
// decision and recheck the track and grid revision inside the transaction.
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { compareLibrosaTempos, scoreLibrosaPulse, tailWindowFor, type LibrosaTempos, type TailWindow } from './analyzer.js';
import { librosaPulseContext, newTrackBpm } from './new-track-bpm.js';
import { exitTail, fallbackHead, refinedPulseReadings, reviewTrack } from './bpm-pulse-refinement.js';
import type { BpmTempoChoices } from '../schemas/bpm-review.js';
import { BPM_STAMP_SQL } from './library-db/bpm-review.js';
import { getDb, getDbNonce, requireDb } from './library-db/handle.js';
import { markTextVectorDirtyIfSoundChanged } from './library-db/tracks.js';
import { isHeld, servedFilter } from './held-rows.js';
import { get as settings } from '../settings/store.js';
import { clearPoolCache } from './picker.js';
import { clearPlaylistCache } from './show-playlist.js';
import { probeListenerCount } from '../broadcast/listeners.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { consistentTempo, BPM_READINGS, competingPulse, edgeCorrection, supportedEdgeCorrection, SUSPICIOUS_BPM, reviewPulses, categoryFor, trustLevel, MIN_CONFIRMATIONS, MAX_ERROR_BOUND,
  type BpmReading, type TrustCategory } from './bpm-trust.js';

// Recheck on every read and inside each write transaction, including previews
// saved before a grid was applied. Legacy manual choices also take precedence.
const protectedGrid = () => settings().audio.wholeTrackBeatGrids ? "(COALESCE(g.status, '') = 'ready')" : '0';

// Keep the original override separate from the outro's own BPM. Undo can
// then remove an override without rewriting any of the other outro fields.
const outroTempo = "CASE WHEN json_valid(t.outro_json) THEN json_extract(t.outro_json, '$.bpm') END";
const state = `json_array(t.track_bpm, t.head_bpm, t.tail_bpm, ${outroTempo}, t.edge_tail_ms, t.decoded_duration_ms)`;
const freshPreview = `(r.preview_json IS NULL OR (r.grid_revision IS g.revision AND json_extract(r.preview_json, '$.state') = ${state}))`;
const eligiblePreview = () => `r.stamp = ${BPM_STAMP_SQL} AND NOT ${protectedGrid()} AND ${freshPreview}
  AND r.origin != 'grid' AND r.decision IS NULL AND r.preview_json IS NOT NULL AND json_extract(r.preview_json, '$.reason') IS NULL
  AND json_extract(r.preview_json, '$.measurement.version') = 'librosa-refined-v1'
  AND json_extract(r.preview_json, '$.measurement.scoring') = 'scored'
  AND t.bpm = r.original_bpm AND (r.origin != 'opening' OR t.track_bpm IS NULL)
  AND (r.origin != 'grid' OR r.grid_revision = g.revision)`;
interface Values { track: number | null; head: number | null; tail: number | null }
interface Preview {
  token: string; before: Values; after: Values; previousTail: number | null;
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
  measurement?: { version: 'librosa-refined-v1'; scoring: 'scored' | 'failed'; raw: Values; refined: Values };
}
type TempoChoices = BpmTempoChoices;
type TempoChoice = TempoChoices['track'];
interface Snapshot {
  head: number | null; tail: number | null; outro: number | null; state: string;
  edgeTailMs: number | null; decodedDurationMs: number | null;
  protectedGrid: number;
  trackBpm: number | null;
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

function reviewReason(original: number, proposed: number, preview: Preview, origin: string, stats: TrustStats) {
  if (origin === 'grid' && proposed !== original) return 'Whole-track grid';
  if (preview.pulseReason) return preview.pulseReason;
  // Reviewed Track refinements keep existing independently stored edges.
  if (preview.acousticRefinement || preview.exitRefined) return null;
  if (preview.consistentTempo) return null;
  const readings = readingsFor(original, proposed, preview);
  const reasons: string[] = [];
  for (const reading of BPM_READINGS) {
    if (preview.correction?.edge === reading) continue;
    const [before, after] = readings[reading];
    const category = categoryFor(reading, before, after);
    if (!category || category.endsWith(':small') || stats[category]?.trusted) continue;
    reasons.push(reading === 'track' ? 'Possible competing pulse' : `${reading === 'head' ? 'Head' : 'Tail'} tempo needs review`);
  }
  if (reasons.length && !preview.correction && preview.measured && competingPulse(preview.measured)) {
    return 'Check half/double timing across readings';
  }
  return reasons.length ? reasons.join(' · ') : null;
}

// Reclassify saved, unreviewed previews when evidence changes. Decisions and
// their tokens remain intact, so a fresh scan is unnecessary.
let classifiedNonce: ReturnType<typeof getDbNonce> | null = null;
let classifiedSignature = '';
function refreshPendingTrust() {
  const nonce = getDbNonce();
  const db = requireDb();
  const stats = bpmTrustStats();
  const signature = Object.entries(stats).filter(([, value]) => value.trusted).map(([key]) => key).sort().join(',');
  if (classifiedNonce === nonce && classifiedSignature === signature) return;
  db.transaction(() => {
    const rows = db.prepare(`SELECT track_id, original_bpm, proposed_bpm, origin, preview_json
      FROM bpm_review WHERE decision IS NULL AND preview_json IS NOT NULL`)
      .all() as { track_id: string; original_bpm: number; proposed_bpm: number; origin: string; preview_json: string }[];
    const update = db.prepare('UPDATE bpm_review SET preview_json = ? WHERE track_id = ?');
    for (const row of rows) {
      const preview: Preview = JSON.parse(row.preview_json);
      if (preview.measurement?.scoring !== 'scored') continue;
      const reason = reviewReason(row.original_bpm, row.proposed_bpm, preview, row.origin, stats);
      if (preview.reason !== reason) {
        preview.reason = reason;
        update.run(JSON.stringify(preview), row.track_id);
      }
    }
  }).immediate();
  classifiedNonce = nonce;
  classifiedSignature = signature;
}
const snapshotSql = () => `SELECT t.id, t.title, t.artist, t.bpm, t.track_bpm AS trackBpm, ${BPM_STAMP_SQL} AS stamp,
  t.head_bpm AS head, t.tail_bpm AS tail, ${outroTempo} AS outro, ${state} AS state,
  t.edge_tail_ms AS edgeTailMs, t.decoded_duration_ms AS decodedDurationMs,
  t.file_size AS bytes, t.grid_provenance_json AS headProvenance,
  g.grid_json AS gridJson, g.grid_blob AS gridBlob, g.encoding_version AS encodingVersion,
  g.source_bytes AS sourceBytes, g.revision, ${protectedGrid()} AS protectedGrid
  FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id`;

function snapshot(id: string) {
  return requireDb().prepare(snapshotSql() + ' WHERE t.id = ?').get(id) as Snapshot | undefined;
}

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

function proposal(s: Snapshot, result: LibrosaTempos, stats: TrustStats): Change | null {
  const initial = proposeReadings(s, result, stats);
  const track = result.track;
  // A partially supported Track may improve a fallback. Keep the original
  // proposal when using that evidence would create another listening decision.
  if (!initial || initial.preview.reason || initial.preview.after.track
    || !track?.supporting || !(track.support >= .5) || !(track.sections?.length >= 3)) return initial;
  const alternative = proposeReadings(s, { ...result, track: { ...track, bpm: track.supporting } }, stats);
  return alternative && !alternative.preview.reason ? alternative : initial;
}

function proposeReadings(s: Snapshot, result: LibrosaTempos, stats: TrustStats): Change | null {
  const before = { track: s.trackBpm, head: s.head, tail: s.tail };
  const previousTail = s.tail ?? s.outro;
  const measured = { track: valid(result.track?.bpm), head: valid(result.head?.candidate), tail: valid(result.tail?.candidate) };
  if (!measured.track && !measured.head && !measured.tail) return null;
  const catalogue = (values: Values) => values.track ?? s.trackBpm ?? values.head ?? s.bpm;
  const effective = (values: Values): Values => ({
    track: values.track ?? s.trackBpm,
    head: values.head ?? s.head,
    tail: values.tail && values.tail !== previousTail ? values.tail : s.tail,
  });
  const supporting = {
    head: valid(result.head?.supporting), track: valid(result.track?.supporting), tail: valid(result.tail?.supporting),
  };
  const strongCorrection = edgeCorrection(measured);
  const correction = strongCorrection ?? supportedEdgeCorrection(measured, supporting,
    { head: measured.head ?? s.head, track: catalogue(measured), tail: measured.tail ?? previousTail });
  const aligned = correction ? { ...measured, [correction.edge]: correction.bpm } : measured;
  let bpm = catalogue(aligned);
  const after = effective(aligned);
  const preview: Preview = { token: randomUUID(), before, after, previousTail, reason: null,
    measured, supporting, correction: correction ?? undefined, state: s.state, sha: result.source_sha256!,
    ...(result.windows && result.duration_s && { timeline: { duration: result.duration_s, ...result.windows } }) };
  // An apparent match still needs acoustic scoring.
  if (bpm === s.bpm && before.track === after.track && before.head === after.head && before.tail === after.tail)
    return { bpm, preview, grid: null };
  if (consistentTempo(result.track, result.windows, measured, aligned)) preview.consistentTempo = true;
  if (!correction && corroborated(result, measured, previousTail, s.bpm)) preview.consistentTempo = true;
  preview.reason = reviewReason(s.bpm, bpm, preview, 'librosa', stats);
  // A proposed Track can itself be double-time. When the track still needs
  // review, keep the corroborated alternative instead of doubling its slow edge.
  // If a fresh supporting window backs the original Track, keep that
  // proposal in review instead of overriding it with the stored pulse.
  if (preview.reason && (!correction || strongCorrection)) {
    const pulse = reviewPulses(measured, { track: s.bpm, head: s.head ?? s.bpm, tail: previousTail ?? s.bpm },
      { track: result.track?.accent, head: result.head?.accent, tail: result.tail?.accent }, stats);
    if (pulse.reason && (!correction || pulse.values.track !== measured.track)) {
      delete preview.correction;
      bpm = catalogue(pulse.values);
      preview.after = effective(pulse.values);
      preview.reason = pulse.reason;
      // Never promote an octave substitution into bulk apply on a trust refresh.
      preview.pulseReason = pulse.reason;
    }
  }
  return { bpm, preview, grid: null };
}

function saveSuggestion(s: Snapshot, result: LibrosaTempos, change: Change) {
  const db = requireDb();
  return db.transaction(() => {
    const current = snapshot(s.id);
    if (!matches(s, current)) return false;
    db.prepare(`INSERT OR REPLACE INTO bpm_review
      (track_id, stamp, original_bpm, proposed_bpm, raw_bpm, origin, grid_sha, grid_revision, preview_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(s.id, s.stamp, s.bpm, change.bpm, result.head?.raw ?? null,
      'librosa', null, s.revision, JSON.stringify(change.preview));
    return true;
  }).immediate();
}

function writeTempos(id: string, bpm: number, values?: Values) {
  const db = requireDb();
  if (values) {
    db.prepare('UPDATE tracks SET bpm = ?, track_bpm = ?, head_bpm = ?, tail_bpm = ? WHERE id = ?')
      .run(bpm, values.track, values.head, values.tail, id);
  } else db.prepare('UPDATE tracks SET bpm = ? WHERE id = ?').run(bpm, id);
}

function checkedPreview(r: Review, s: Snapshot, token?: string): Preview | null | false {
  if (!r.decision && r.origin === 'grid') return false;
  if (!r.preview_json) return token ? false : null;
  const preview: Preview = JSON.parse(r.preview_json);
  if (!r.decision && preview.measurement?.scoring !== 'scored') return false;
  return preview.token === token && preview.state === s.state && r.grid_revision === s.revision ? preview : false;
}

export function listBpmReviews(offset: number, limit: number, decided = false, view: 'all' | 'review' | 'eligible' = 'all') {
  refreshPendingTrust();
  const db = requireDb();
  const fresh = freshPreview;
  const scored = "json_extract(r.preview_json, '$.measurement.scoring') = 'scored'";
  const where = `FROM bpm_review r JOIN tracks t ON t.id = r.track_id
    LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE r.stamp = ${BPM_STAMP_SQL} AND NOT ${protectedGrid()}
      AND ${decided ? '1' : fresh}
      AND ${decided
      ? "r.decision IN ('accept', 'keep') AND t.bpm = r.chosen_bpm"
      : `r.decision IS NULL AND r.origin != 'grid'
        ${view === 'eligible' ? `AND r.preview_json IS NOT NULL AND json_extract(r.preview_json, '$.reason') IS NULL AND ${scored}`
          : view === 'review' ? `AND (r.preview_json IS NULL OR json_extract(r.preview_json, '$.reason') IS NOT NULL OR NOT coalesce(${scored}, 0))` : ''} AND t.bpm = r.original_bpm
        AND (r.origin != 'opening' OR t.track_bpm IS NULL)
        AND (r.origin != 'grid' OR r.grid_revision = g.revision)`}`;
  const total = (db.prepare('SELECT count(*) AS n ' + where).get() as { n: number }).n;
  const rows = db.prepare(`SELECT t.id, t.title, t.artist, t.bpm, r.proposed_bpm AS proposed,
    NOT ${fresh} AS stale, r.raw_bpm AS raw, r.origin, r.decision, r.original_bpm AS original,
    json_extract(r.preview_json, '$.token') AS token,
    CASE WHEN r.decision IS NULL AND NOT coalesce(${scored}, 0)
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
    if (s.protectedGrid) return false;
    if (releaseOnly) {
      // A later analysis owns the measurements. Only remove the decision
      // after the operator explicitly chooses to leave those values intact.
      if (preview !== false || !r.preview_json || JSON.parse(r.preview_json).token !== token) return false;
    } else if (preview === false) return false;
    else if (r.decision === 'accept') {
      writeTempos(id, r.original_bpm, preview?.before);
      if (r.original_bpm !== s.bpm) markTextVectorDirtyIfSoundChanged(id, ['measured']);
      changed = true;
    }
    if (token) db.prepare('DELETE FROM bpm_listening_evidence WHERE track_id = ? AND token = ?').run(id, token);
    db.prepare('DELETE FROM bpm_review WHERE track_id = ?').run(id);
    return true;
  }).immediate();
  if (saved && changed) clearBpmCaches();
  if (saved) refreshPendingTrust();
  return saved;
}

function clearBpmCaches() {
  clearPoolCache();
  clearPlaylistCache();
}

// Resolve choices from the saved preview, so clients cannot submit arbitrary BPMs.
function chosenTempos(s: Snapshot, r: Review, preview: Preview, choices: TempoChoices) {
  const keys = ['track', 'head', 'tail'] as const;
  const allowed = ['stored', 'proposed', 'half', 'double'];
  if (!choices || !keys.every(k => allowed.includes(choices[k]))) return null;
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
        const choice = accept ? choices?.[reading] ?? 'proposed' : 'stored';
        const category = categoryFor(reading, before, after);
        // An explicit octave adjustment matters even if the estimator agreed
        // with the catalogue. Never count an untouched fallback as confirmation.
        if (!category && choice !== 'half' && choice !== 'double'
          && (!preview.measured?.[reading] || choice !== 'proposed')) continue;
        insert.run(id, s.stamp, token, reading, category ?? `${reading}:unchanged`,
          choice === 'proposed' ? 0 : 1, choice);
      }
    }
    const chosen = accept ? selected?.bpm ?? r.proposed_bpm : s.bpm;
    if (accept) {
      writeTempos(id, chosen, selected?.values ?? preview?.after);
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
  if (saved && individual && token) refreshPendingTrust();
  return saved;
}

type Job = {
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  batch: string; mode: 'preview' | 'apply' | 'upgrade' | 'remeasure'; total: number; processed: number; suggested: number;
  protectedGrid: number;
  staleTail: number; durationReconciled: number; rejectionReasons: Record<string, number>;
  pulseScored: number; pulseRefined: number; pulseFailed: number; tailRejectionReasons: Record<string, number>;
  reviewed: number; unchanged: number; rejected: number; manual: number;
  applied: number; skipped: number; failed: number; waiting: boolean; error: string | null;
};
let job: Job | null = null;

// A version belongs to the recording and the actual saved readings. A new
// file, changed grid or later acoustic write invalidates it without a reset.
const BPM_VERSION = 1;
const currentUpgrade = `u.version = ${BPM_VERSION} AND u.stamp = ${BPM_STAMP_SQL}
  AND u.revision IS g.revision AND u.bpm = t.bpm AND u.state = ${state}
  AND (u.token IS NULL OR u.token = json_extract(r.preview_json, '$.token'))`;

function upgradeScope(limit: number, ids: string[] | null, force: boolean) {
  const served = servedFilter();
  const rows = requireDb().prepare(`SELECT t.id FROM tracks t
    LEFT JOIN bpm_upgrade u ON u.track_id = t.id
    LEFT JOIN bpm_review r ON r.track_id = t.id AND r.stamp = ${BPM_STAMP_SQL}
    LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    WHERE t.bpm > 0 AND r.decision IS NULL AND NOT ${protectedGrid()}
      ${ids ? 'AND t.id IN (SELECT value FROM json_each(?))' : ''}
      ${force ? '' : `AND NOT coalesce((${currentUpgrade}), 0)`}
    ORDER BY t.rowid`).all(...(ids ? [JSON.stringify(ids)] : [])) as { id: string }[];
  const available = served ? rows.filter(row => served(row.id)) : rows;
  return limit ? available.slice(0, limit) : available;
}

export function bpmScanHistory() {
  return requireDb().prepare(`SELECT id, started, summary, undone FROM bpm_scan
    ORDER BY rowid DESC LIMIT 5`).all().map(row => {
    const r = row as { id: string; started: string; summary: string; undone: number | null };
    const summary = JSON.parse(r.summary) as Job;
    if (job?.batch === r.id) return { ...r, summary: job };
    if (summary.status === 'running') {
      // A process restart can interrupt the scan between commits.
      const totals = requireDb().prepare(`SELECT count(*) AS processed, count(prior) AS applied,
        count(token) AS manual FROM bpm_upgrade WHERE batch = ?`).get(r.id);
      Object.assign(summary, totals, { status: 'cancelled' });
    }
    return { ...r, summary };
  });
}

function matches(s: Snapshot, now: Snapshot | undefined) {
  return !!now && !now.protectedGrid && now.stamp === s.stamp && now.state === s.state
    && now.bpm === s.bpm && now.revision === s.revision && !isHeld(s.id) && !hasDecision(review(s.id));
}

// Split only independent readings. A cross-reading conflict or a grid
// suggestion needs one decision on the whole proposal.
function safeReadings(s: Snapshot, change: Change, stats: TrustStats) {
  const { preview: p } = change;
  if (change.grid || p.pulseReason || (p.measured && competingPulse(p.measured))) return null;
  const readings = readingsFor(s.bpm, change.bpm, p);
  const safe = (key: BpmReading) => {
    const category = categoryFor(key, ...readings[key]);
    return p.correction?.edge === key || !category || category.endsWith(':small') || stats[category]?.trusted;
  };
  const track = safe('track') && p.measured?.track === change.bpm;
  const bpm = track ? change.bpm : s.bpm;
  const values = {
    track: track ? p.after.track : s.trackBpm,
    head: safe('head') ? p.after.head : s.head ?? (bpm === s.bpm ? null : s.bpm),
    tail: safe('tail') ? p.after.tail : s.tail ?? (s.outro == null && bpm !== s.bpm ? s.bpm : null),
  };
  return { bpm, values };
}

function commitUpgrade(s: Snapshot, result: LibrosaTempos, change: Change | null,
  run: Job, stats: TrustStats, rejected = false) {
  const db = requireDb();
  return db.transaction(() => {
    if (!matches(s, snapshot(s.id))) return false;
    const pending = change?.preview.reason || change?.grid;
    const next = !change ? null : pending ? safeReadings(s, change, stats)
      : { bpm: change.bpm, values: change.preview.after };
    const changed = next && (s.bpm !== next.bpm || s.head !== next.values.head ||
      s.tail !== next.values.tail || s.trackBpm !== next.values.track);
    if (changed) {
      writeTempos(s.id, next.bpm, next.values);
      if (next.bpm !== s.bpm) markTextVectorDirtyIfSoundChanged(s.id, ['measured']);
    }
    const now = snapshot(s.id)!;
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
    const prior = changed ? JSON.stringify({ bpm: s.bpm, track: s.trackBpm, head: s.head, tail: s.tail }) : null;
    db.prepare(`INSERT OR REPLACE INTO bpm_upgrade
      (track_id, stamp, version, batch, outcome, revision, state, bpm, prior, token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(s.id, s.stamp, BPM_VERSION, run.batch,
      rejected ? 'unavailable' : pending ? 'review' : 'current', s.revision, now.state, now.bpm ?? 0, prior,
      pending ? change?.preview.token : null);
    return { changed: !!changed, manual: !!pending };
  }).immediate();
}

export function undoBpmScan(batch: string) {
  const db = requireDb();
  const restored = db.transaction(() => {
    const last = db.prepare('SELECT id, undone FROM bpm_scan ORDER BY rowid DESC LIMIT 1').get() as
      { id: string; undone: number | null } | undefined;
    if (last?.id !== batch || last.undone != null || bpmReviewBusy()) return null;
    const rows = db.prepare(`SELECT u.track_id AS id, u.prior, u.token FROM bpm_upgrade u
      JOIN tracks t ON t.id = u.track_id LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
      LEFT JOIN bpm_review r ON r.track_id = t.id
      WHERE u.batch = ? AND ${currentUpgrade} AND NOT ${protectedGrid()} AND r.decision IS NULL
      AND (r.track_id IS NULL OR u.token IS NOT NULL)`).all(batch) as
      { id: string; prior: string | null; token: string | null }[];
    let count = 0;
    for (const row of rows) {
      if (isHeld(row.id)) continue;
      if (row.prior) {
        const prior = JSON.parse(row.prior) as Values & { bpm: number };
        writeTempos(row.id, prior.bpm, prior);
        markTextVectorDirtyIfSoundChanged(row.id, ['measured']);
        count++;
      }
      if (row.token) db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(row.id);
      db.prepare('DELETE FROM bpm_upgrade WHERE track_id = ?').run(row.id);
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
  refreshPendingTrust();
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
    pulseScored: 0, pulseRefined: 0, pulseFailed: 0, reviewed: 0, unchanged: 0, rejected: 0, manual: 0,
    applied: 0, skipped: 0, failed: 0, waiting: false, error: null };
}

async function measureBpm(s: Snapshot, run: Job, stats: TrustStats, completePath?: string, measuredResult?: LibrosaTempos) {
  const id = s.id;
  const db = requireDb();
  const nonce = getDbNonce();
  const upgrade = run.mode !== 'preview';
  let result: LibrosaTempos;
  if (measuredResult) result = measuredResult;
  else {
    try {
      result = await compareLibrosaTempos(id, tailWindowFor(s), true, completePath);
    } catch {
      result = await compareLibrosaTempos(id, tailWindowFor(s), !!completePath);
    }
  }
  if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
  if (run.status !== 'running') { run.skipped++; return; }
  if (result.reason === 'stale-tail-window') result = { ...result, reason: undefined, tail: undefined, stale_tail_window: true };
  if (result.tail?.rejection) {
    const reason = result.tail.rejection;
    run.tailRejectionReasons[reason] = (run.tailRejectionReasons[reason] ?? 0) + 1;
  }
  if (result.duration_reconciled) run.durationReconciled++;
  if (result.stale_tail_window || result.reason === 'stale-tail-window') run.staleTail++;
  const change = result.reason || !result.source_sha256 ? null : proposal(s, result, stats);
  if (!change) {
    run.rejected++;
    // An unavailable backend or an interrupted download must remain retryable.
    if (upgrade && !review(id) && (result.reason === 'recording-too-long' || (!result.reason && result.source_sha256))) {
      commitUpgrade(s, result, null, run, stats, true);
    }
    const reason = result.reason || (!result.source_sha256 ? 'missing-source-hash' : 'no-qualified-tempo');
    const known = ['source-not-complete', 'recording-too-long', 'duration-mismatch', 'stale-tail-window',
      'missing-source-hash', 'no-qualified-tempo'];
    const key = known.includes(reason) ? reason : 'other';
    run.rejectionReasons[key] = (run.rejectionReasons[key] ?? 0) + 1;
  }
  else {
    if (!change.grid) {
      try {
        if (!result.pulse_evidence) throw new Error('Pulse evidence unavailable');
        const context = librosaPulseContext(result);
        if (!context) throw new Error('Pulse context unavailable');
        const score = await scoreLibrosaPulse(id, result.pulse_evidence, context);
        const preview = change.preview;
        const wasManual = !!preview.reason;
        if (wasManual) {
          const decision = reviewTrack(s.bpm, change.bpm, result, score);
          if (decision) {
            preview.acousticRefinement = { version: score.version, previousTrack: change.bpm, margin: decision.gap };
            change.bpm = decision.track;
            preview.after = { track: decision.track, tail: s.tail,
              head: s.head ?? fallbackHead(decision.track, result.head?.candidate) };
            delete preview.correction;
            delete preview.pulseReason;
            preview.reason = null;
            run.pulseRefined++;
          }
        } else if (score.switched && result.track?.bpm === change.bpm) {
          const previousTrack = change.bpm;
          const after = change.preview.after;
          const tail = after.tail ?? change.preview.previousTail;
          const refined = refinedPulseReadings(previousTrack, {
            track: previousTrack, head: after.head, tail,
          }, result, score);
          change.bpm = score.bpm;
          change.preview.after = { track: score.bpm, head: refined.head,
            tail: refined.tail === tail ? after.tail : refined.tail };
          if (refined.head !== after.head || refined.tail !== tail) delete change.preview.correction;
          change.preview.acousticRefinement = { version: score.version, previousTrack, margin: score.margin };
          run.pulseRefined++;
        }
        if (!wasManual) {
          const exit = exitTail(preview.after.tail ?? preview.previousTail, result);
          if (exit) {
            preview.after.tail = exit;
            preview.exitRefined = true;
            if (preview.correction?.edge === 'tail') delete preview.correction;
            if (!score.switched) run.pulseRefined++;
          }
        }
        const raw = { track: valid(result.track?.bpm), head: valid(result.head?.candidate), tail: valid(result.tail?.candidate) };
        preview.measurement = { version: 'librosa-refined-v1', raw,
          refined: { track: raw.track == null ? null : change.bpm,
            head: raw.head == null ? null : wasManual ? raw.head : preview.after.head,
            tail: raw.tail == null ? null : wasManual ? raw.tail : preview.after.tail ?? preview.previousTail }, scoring: 'scored' };
        run.pulseScored++;
      } catch {
        // Retain the ordinary proposal when scoring is unavailable.
        run.pulseFailed++;
        change.preview.measurement = { version: 'librosa-refined-v1',
          raw: { track: valid(result.track?.bpm), head: valid(result.head?.candidate), tail: valid(result.tail?.candidate) },
          refined: { track: null, head: null, tail: null }, scoring: 'failed' };
        change.preview.pulseReason = 'Pulse scoring unavailable';
        change.preview.reason = change.preview.pulseReason;
        if (upgrade) {
          run.failed++;
          return;
        }
      }
    }
    if (run.status !== 'running') { run.skipped++; return; }
    if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
    const complete = change.preview.measurement?.scoring === 'scored' && !result.stale_tail_window
      && Object.values(change.preview.measurement.raw).every(v => v != null);
    // Preserve an existing listening decision when the new evidence is incomplete.
    const prior = review(id);
    if (prior && !prior.decision && !complete) { run.skipped++; return; }
    const before = change.preview.before;
    const after = change.preview.after;
    if (change.bpm === s.bpm && before.track === after.track && before.head === after.head && before.tail === after.tail
      && change.preview.measurement?.scoring === 'scored') {
      if (complete || (upgrade && !prior)) {
        if (upgrade) {
          if (!commitUpgrade(s, result, null, run, stats)) { run.skipped++; return; }
        } else db.transaction(() => {
          if (matches(s, snapshot(id))) db.prepare('DELETE FROM bpm_review WHERE track_id = ? AND decision IS NULL').run(id);
        }).immediate();
      }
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
      if (change.preview.reason) run.manual++;
    }
    run.suggested++;
  }
}

// Measure before the Library writes its other facets. Keep the previous
// catalogue values until the same proposal engine has assessed this result.
export function libraryBpmPass() {
  const stats = bpmTrustStats();
  const run = newRun('upgrade');
  return async (id: string, writeAnalysis: () => void, completePath?: string, measuredWindow?: TailWindow | null) => {
    const db = requireDb();
    const nonce = getDbNonce();
    const before = snapshot(id);
    const window = measuredWindow === undefined ? tailWindowFor(before) : measuredWindow;
    // An unmeasured recording has no legacy BPM to compare against. Keep
    // ingestion separate from the proposal and upgrade policy.
    if (before && !before.bpm && !before.protectedGrid && !isHeld(id) && !hasDecision(review(id))) {
      let result: LibrosaTempos | undefined;
      let score: Awaited<ReturnType<typeof scoreLibrosaPulse>> | null = null;
      try {
        result = await compareLibrosaTempos(id, window, true, completePath);
        const base = valid(result.track?.bpm);
        if (!result.reason && result.source_sha256 && base && result.pulse_evidence) {
          score = await scoreLibrosaPulse(id, result.pulse_evidence, librosaPulseContext(result)!);
        }
      } catch {
        // Let the Library's existing failure and retry handling retain the
        // pending Head pass when the analyzer or scorer fails.
      }
      if (!result || (result.reason && result.reason !== 'recording-too-long')
        || (!result.reason && (!result.source_sha256 || (valid(result.track?.bpm) && !score)))) {
        throw new Error('New-track BPM measurement unavailable; retry Library analysis.');
      }
      if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
      const values = result ? newTrackBpm(result, score) : { track: null, head: null, tail: null };
      const saved = db.transaction(() => {
        const current = snapshot(id);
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
        const track = current.trackBpm ?? values.track;
        const head = current.head ?? values.head;
        const tail = current.tail ?? values.tail;
        const written = snapshot(id);
        const catalogue = track ?? valid(written?.bpm) ?? valid(result?.head?.candidate);
        db.prepare('UPDATE tracks SET bpm=?, track_bpm=?, head_bpm=?, tail_bpm=? WHERE id=?')
          .run(catalogue, track, head, valid(result?.track?.bpm) ? tail : current.tail, id);
        db.prepare("UPDATE tracks SET outro_json=json_set(outro_json, '$.bpm', ?) WHERE id=? AND json_valid(outro_json)")
          .run(valid(result?.track?.bpm) ? tail : current.outro, id);
        return true;
      }).immediate();
      if (!saved) return;
      const now = snapshot(id);
      if (now && !now.protectedGrid && result && !valid(result.track?.bpm) && now.bpm && !result.reason) {
        await measureBpm(now, run, stats, completePath, result);
        return;
      }
      if (now && !now.protectedGrid && result && !result.reason && result.source_sha256 && (score || !valid(result.track?.bpm))) {
        commitUpgrade(now, result, null, run, stats, !now.bpm);
      } else if (now && !now.protectedGrid && result?.reason === 'recording-too-long') {
        commitUpgrade(now, result, null, run, stats, true);
      }
      return;
    }
    let result: LibrosaTempos | undefined;
    let initial: number | null = null;
    if (before && !before.protectedGrid && !isHeld(id) && !hasDecision(review(id))) {
      try {
        result = await compareLibrosaTempos(id, window, true, completePath);
        // A new track has no stored tempo to retain. Only initialise it
        // after a qualified Track and successful pulse scoring.
        if (!before.bpm && !result.reason && result.source_sha256 && valid(result.track?.bpm) && result.pulse_evidence) {
          const base = result.track!.bpm!;
          const score = await scoreLibrosaPulse(id, result.pulse_evidence, {
            base, stored: base, head: result.head?.candidate ?? null, tail: result.tail?.candidate ?? null,
            vanilla: result.vanilla_full ?? null, support: result.track?.support ?? 0,
            headAccent: result.head?.accent ?? 0, tailAccent: result.tail?.accent ?? 0,
          });
          initial = valid(score.bpm);
        }
      } catch {
        result = undefined;
      }
    }
    if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
    // The normal writer also updates outro metadata. Preserve its BPM and
    // any explicit tail override until the measured proposal is accepted.
    const stillCurrent = db.transaction(() => {
      const current = snapshot(id);
      const fresh = !!before && matches(before, current);
      writeAnalysis();
      if (!current) return false;
      const written = snapshot(id);
      if (fresh && !current.bpm && initial == null) {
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
        .run(current.bpm || (fresh ? initial : null), current.trackBpm ?? (fresh ? initial : null),
          current.head ?? (!current.bpm && fresh ? written?.head ?? null : null), current.tail, id);
      db.prepare(`UPDATE tracks SET outro_json = json_set(outro_json, '$.bpm', ?)
        WHERE id = ? AND json_valid(outro_json)`).run(current.outro, id);
      return fresh;
    }).immediate();
    const s = snapshot(id);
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
    await measureBpm(s, run, stats, completePath, result);
  };
}

// Maintenance refuses a start. Other analyzer jobs pause a running scan between tracks.
export function startBpmReview(
  mode: Job['mode'], limit: number, ids: string[] | null, maintenanceBusy: () => boolean,
  mustWait: () => boolean = maintenanceBusy, approvalToken?: string,
) {
  const db = getDb();
  if (!db || bpmReviewBusy() || maintenanceBusy()) return false;
  refreshPendingTrust();
  const approval = mode === 'apply' ? bpmApprovalBatch(limit, ids) : null;
  if (mode === 'apply' && (!approval?.count || approval.token !== approvalToken)) return false;
  const approvalTokens = new Map(approval?.entries.map(e => [e.id, e.token]));
  const stats = bpmTrustStats();
  const nonce = getDbNonce();
  const run = newRun(mode);
  const upgrade = mode === 'upgrade' || mode === 'remeasure';
  job = run;
  void (async () => {
    let quiet: QuietState = { quietSince: null };
    try {
      const selected = selectedScope(limit, ids);
      const rows = approval ? approval.entries : upgrade ? upgradeScope(limit, ids, mode === 'remeasure')
        : db.prepare(`${selected.sql} SELECT id FROM selected`).all(...selected.args) as { id: string }[];
      const served = servedFilter();
      run.total = rows.length;
      if (upgrade && run.total) {
        db.prepare('INSERT INTO bpm_scan (id, summary) VALUES (?, ?)').run(run.batch, JSON.stringify(run));
      }
      for (const { id } of rows) {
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
          const s = snapshot(id);
          if (!s || !s.bpm) { run.skipped++; continue; }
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
          await measureBpm(s, run, stats);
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

// Used only without an edge correction. Never substitute the supporting
// tempo for a missing measurement. It can corroborate an existing reading.
function corroborated(result: LibrosaTempos, m: Values, previousTail: number | null, stored: number) {
  const t = result.track, w = result.windows;
  if (!t || !w || w.tailStart < w.headEnd || !(w.tailEnd > w.tailStart)) return false;
  const near = (a: number | null | undefined, b: number) => !!a && Math.abs(a/b-1) <= .04;
  const bpm = m.track ?? t.supporting;
  if (!bpm || bpm > SUSPICIOUS_BPM || (t.sections?.filter(([, , value]) => near(value, bpm)).length ?? 0) < 3) return false;
  const tail = m.tail ?? result.tail?.supporting;
  if (!tail || !near(tail, bpm) || !near(result.tail?.raw, tail)) return false;
  if (m.head && !near(m.head, bpm)) return false;
  if (!m.track) {
    // Tail alone must also match the closing section of the continuous pass.
    return !m.head && !!m.tail && near(stored, bpm) && t.sections.some(([from, to, rate]) =>
      from <= w.tailStart && to >= w.tailEnd && Math.abs(rate/tail-1) <= .02);
  }
  if (!(t.support >= .6)) return false;
  // A plausible double-time alternative needs evidence at both ends.
  if (bpm * 2 <= SUSPICIOUS_BPM && (!(t.support >= .9) || !near(m.head, bpm))) return false;
  // Track can double as Head. With neither edge qualified require stronger
  // coverage and agreement with the existing outro.
  return !!m.head || !!m.tail || (t.support >= .75 && near(previousTail, bpm));
}
