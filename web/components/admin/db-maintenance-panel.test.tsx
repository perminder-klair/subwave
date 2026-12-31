// Settings → Backup → "Database maintenance" (DbMaintenancePanel): the stored
// report, the vacuum-on-restart controls, the last boot run and the rollback
// copies, rendered to static markup (web has no DOM harness), plus the
// dialogs' wording and the settings search entry.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DB_MAINTENANCE_CARD_TITLE,
  DbMaintenanceView,
  backFromRestart,
  deleteDialog,
  diskShort,
  fmtBytes,
  lastRunLine,
  pendingSteps,
  restartDialog,
} from './DbMaintenancePanel';
import { SETTINGS_INDEX, sectionById } from './settings/registry';
import { cardAnchor } from './ui';
import {
  dbMaintenanceStateSchema,
  type DbMaintenanceReport,
  type DbMaintenanceRunResult,
  type DbMaintenanceState,
} from '../../lib/schemas.generated';

const MB = 1048576;

const report = (over: Partial<DbMaintenanceReport> = {}): DbMaintenanceReport => ({
  db: 'library.db', takenAt: '2026-12-17T10:00:00.000Z', durationMs: 4200, fileBytes: 2100 * MB, pageSize: 4096, pageCount: 537600,
  freelistBytes: 38 * MB, journalMode: 'wal', unusedBytes: 277 * MB, vacuumEstimateBytes: 315 * MB, btreeCount: 42,
  top: [
    { name: 'whole_track_beat_grids', kind: 'table', table: 'whole_track_beat_grids', withoutRowid: false, diskBytes: 900 * MB, payloadBytes: 740 * MB, unusedBytes: 160 * MB, fillPct: 82, overflowPages: 0 },
    { name: 'wide_rows', kind: 'table', table: 'wide_rows', withoutRowid: true, diskBytes: 300 * MB, payloadBytes: 90 * MB, unusedBytes: 34 * MB, fillPct: 30, overflowPages: 5000 },
    { name: 'idx_tracks_artist', kind: 'index', table: 'tracks', withoutRowid: false, diskBytes: 20 * MB, payloadBytes: 15 * MB, unusedBytes: 4 * MB, fillPct: 75, overflowPages: 0 },
  ],
  flagged: [{ table: 'wide_rows', diskBytes: 300 * MB, avgRowPayload: 1800, reason: 'average row 1800 B > 1024 B (1/4 page)', estimatedSavingBytes: 200 * MB }],
  withoutRowidFine: ['track_facet_status'],
  ...over,
});

const state = (over: Partial<DbMaintenanceState> = {}): DbMaintenanceState => dbMaintenanceStateSchema.parse({
  db: 'library.db', report: null, refreshing: false, refreshError: null, pending: null, lastRun: null, rollbackCopies: [],
  diskFreeBytes: 10_000 * MB, dbBytes: 2100 * MB, runNeedsBytes: Math.ceil(2100 * MB * 2 * 1.1), ...over,
});

const run = (over: Partial<DbMaintenanceRunResult> = {}): DbMaintenanceRunResult => ({
  db: 'library.db', startedAt: '2026-12-17T11:00:00.000Z', endedAt: '2026-12-17T11:04:00.000Z', ok: true, refused: false, error: null,
  rebuild: true, rebuiltTables: ['wide_rows'], beforeBytes: 2100 * MB, afterBytes: 1800 * MB,
  rollbackCopy: 'library.db.pre-maintenance-20261217T110000Z.db', integrity: 'ok', log: [], ...over,
});

function view(s: DbMaintenanceState, over: Partial<Parameters<typeof DbMaintenanceView>[0]> = {}): string {
  const noop = () => {};
  return renderToStaticMarkup(createElement(DbMaintenanceView, {
    state: s, restarting: false, busy: false, onFlag: noop, onRestartNow: noop, onCancel: noop, onDelete: noop, ...over,
  }));
}

const DISABLED = /\sdisabled=""/;
function button(html: string, label: string): string {
  const at = html.indexOf(`>${label}<`);
  assert.notEqual(at, -1, `no button labelled "${label}"`);
  return html.slice(html.lastIndexOf('<button', at), at);
}

test('before any report: says none was taken, and the vacuum can still be flagged', () => {
  const html = view(state());
  assert.match(html, /No report yet/);
  assert.doesNotMatch(button(html, 'Vacuum on next restart'), DISABLED);
  assert.doesNotMatch(button(html, 'Vacuum and restart now'), DISABLED);
  assert.match(html, /a rollback copy, then the oversized WITHOUT ROWID tables rebuilt, then VACUUM, then an integrity check/);
  assert.match(html, /None\. Each run writes one beside the database/);
});

test('the report: size, free list, unused, what a vacuum gives back, the biggest b-trees, the flagged table, when taken', () => {
  const html = view(state({ report: report() }));
  assert.match(html, /2\.05 GB/);
  assert.match(html, /38\.0 MB<\/div><div class="l">free list/);
  assert.match(html, /277\.0 MB<\/div><div class="l">unused in pages/);
  assert.match(html, /A vacuum could give back up to <strong class="mono-num">315\.0 MB<\/strong>/);
  assert.match(html, /The 3 biggest of 42 tables and indexes/);
  assert.match(html, /whole_track_beat_grids/);
  assert.match(html, /index on tracks/);
  assert.match(html, /table, without rowid/);
  assert.match(html, /82 %/);
  assert.match(html, /<strong>wide_rows<\/strong> \(300\.0 MB\) is too big for WITHOUT ROWID/);
  assert.match(html, /would save about <span class="mono-num">200\.0 MB/);
  assert.match(html, /Report taken .*in 4\.2 s/);
  // Each tile says what it counts on hover.
  assert.match(html, /title="An upper bound: the free list plus the unused bytes in pages/);
});

test('nothing flagged: the vacuum alone, and the fine WITHOUT ROWID tables named', () => {
  const html = view(state({ report: report({ flagged: [] }) }));
  assert.match(html, /No WITHOUT ROWID table needs a rebuild \(track_facet_status: small rows, fine\)/);
  assert.match(html, /a rollback copy, then VACUUM, then an integrity check/);
});

test('a refresh running, or failed, says so', () => {
  assert.match(view(state({ refreshing: true })), /Taking the report/);
  assert.match(view(state({ refreshError: 'no dbstat' })), /report failed<\/span> no dbstat/);
});

test('flagged: cancel and restart now, no second flag', () => {
  const html = view(state({ pending: { requestedAt: '2026-12-17T10:30:00.000Z', db: 'library.db', rebuild: false, vacuum: true, backup: true } }));
  assert.match(html, /flagged<\/span> On the next controller start/);
  assert.match(html, /a rollback copy, then VACUUM, then an integrity check/);
  assert.doesNotMatch(button(html, 'Cancel'), DISABLED);
  assert.doesNotMatch(button(html, 'Restart now'), DISABLED);
  assert.equal(html.includes('>Vacuum on next restart<'), false);
});

test('not enough disk: said with the figures, and both buttons off', () => {
  const s = state({ diskFreeBytes: 1000 * MB });
  assert.equal(diskShort(s), true);
  const html = view(s);
  assert.match(html, /not enough disk/);
  assert.match(html, /Free disk <span class="mono-num">1000\.0 MB<\/span>; a run needs <span class="mono-num">4\.51 GB/);
  assert.match(button(html, 'Vacuum on next restart'), DISABLED);
  assert.match(button(html, 'Vacuum and restart now'), DISABLED);
  assert.equal(diskShort(state()), false);
  assert.equal(diskShort(state({ diskFreeBytes: null })), false, 'unknown free disk never blocks');
});

test('restarting: the buttons wait', () => {
  const html = view(state(), { restarting: true });
  assert.match(html, /Restarting the controller to run it/);
  assert.match(button(html, 'Vacuum and restart now'), DISABLED);
});

test('the last run, each outcome', () => {
  assert.match(lastRunLine(run()).text, /2\.05 GB → 1\.76 GB \(300\.0 MB back\), rebuilt wide_rows, integrity check ok\. Rollback copy library\.db\.pre-maintenance-20261217T110000Z\.db\./);
  const refused = lastRunLine(run({ ok: false, refused: true, error: 'not enough free disk for VACUUM: 1.0 MB free, needs 2.0 MB' }));
  assert.equal(refused.tone, 'refused');
  assert.match(refused.text, /not enough free disk.*The controller started on the database as it was/);
  assert.equal(lastRunLine(run({ ok: false, error: 'disk I/O error' })).tone, 'failed');
  const cut = lastRunLine(run({ ok: null, endedAt: null }));
  assert.equal(cut.tone, 'interrupted');
  assert.match(cut.text, /never finished/);
  assert.match(view(state({ lastRun: run() })), /last run ok<\/span>/);
});

test('rollback copies: name, size and a delete each; the delete dialog names the size', () => {
  const copy = { name: 'library.db.pre-maintenance-20261217T110000Z.db', bytes: 2000 * MB, modifiedAt: '2026-12-17T11:01:00.000Z' };
  const html = view(state({ rollbackCopies: [copy] }));
  assert.match(html, /library\.db\.pre-maintenance-20261217T110000Z\.db/);
  assert.match(html, /1\.95 GB/);
  assert.doesNotMatch(button(html, 'Delete'), DISABLED);
  const d = deleteDialog(copy);
  assert.match(d.description, /library\.db\.pre-maintenance-20261217T110000Z\.db \(1\.95 GB,/);
  assert.match(d.description, /cannot be undone/);
});

test('the restart dialog names the size, the estimate and what stops', () => {
  const d = restartDialog(state({ report: report() }));
  assert.match(d.description, /copies 2\.05 GB to a rollback copy/);
  assert.match(d.description, /up to 315\.0 MB/);
  assert.match(d.description, /music keeps playing; the DJ is silent/);
  assert.match(d.description, /tagging or analysis job stops/);
});

test('back from a restart: only once the flag is consumed and a newer run is on record', () => {
  const pending = { requestedAt: '2026-12-17T10:30:00.000Z', db: 'library.db', rebuild: false, vacuum: true as const, backup: true };
  assert.equal(backFromRestart(undefined, null), false);
  assert.equal(backFromRestart({ pending, lastRun: null }, null), false);
  assert.equal(backFromRestart({ pending: null, lastRun: null }, null), false);
  assert.equal(backFromRestart({ pending: null, lastRun: run() }, run().startedAt), false, 'the old run');
  assert.equal(backFromRestart({ pending: null, lastRun: run({ startedAt: '2026-12-18T00:00:00.000Z' }) }, run().startedAt), true);
  assert.equal(backFromRestart({ pending: null, lastRun: run() }, null), true);
});

test('pending steps in plain words', () => {
  assert.equal(pendingSteps({ backup: true, rebuild: true }), 'a rollback copy, then the oversized WITHOUT ROWID tables rebuilt, then VACUUM, then an integrity check');
  assert.equal(pendingSteps({ backup: false, rebuild: false }), 'VACUUM, then an integrity check');
  assert.equal(fmtBytes(512), '512 B');
});

test('the settings search finds the card on the Backup page', () => {
  const entry = SETTINGS_INDEX.find(e => e.card === DB_MAINTENANCE_CARD_TITLE);
  assert.ok(entry, 'no SETTINGS_INDEX entry');
  assert.equal(entry.section, 'backup');
  assert.ok(sectionById(entry.section));
  assert.equal(cardAnchor(entry.card), cardAnchor(DB_MAINTENANCE_CARD_TITLE));
  const words = `${entry.label} ${entry.keywords}`.toLowerCase();
  for (const word of ['database', 'vacuum', 'rollback', 'sqlite', 'library']) assert.ok(words.includes(word), word);
});
