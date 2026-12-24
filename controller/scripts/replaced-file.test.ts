// A file replaced at the same path keeps its track id (Navidrome derives the
// id from the path), so only the file itself can say the audio is new: its size
// (library-db.upsertTrackMeta reports a change, keeping the old size) or
// Navidrome's change time against the last measurement. The walk clears every
// audio measurement of the track at its end (clearTrackAudio, behind
// decideReplacedClear's mass hold), the facet rows follow, and the walk drops
// the stem files (stem-cache.forgetStems). Metadata and the year stay. The
// operator can instead accept a file (acceptReplacedFiles): nothing clears and
// the measurements date from then. The answer is one verdict per signal, size
// or change time (#2549). The walk itself is replaced-file-walk.test.ts.
//
// Run: npm test -- replaced-file

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-replaced-file-'));
process.env.STATE_DIR = dir;

const db = await import('../src/music/library-db.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });
const { checkFacets } = await import('../src/music/facet-check.js');
const stems = await import('../src/music/stem-cache.js');
const policy = await import('../src/music/replaced-file-policy.js');
const { parseReplacedAnswer } = await import('../src/schemas/replaced-answer.js');

after(async () => { db.close(); await removeTempDir(dir); });

const sql = (q: string) => db.getDb()!.prepare(q);
const rows = (id: string) =>
  (sql('SELECT facet, status FROM track_facet_status WHERE track_id = ? ORDER BY facet').all(id) as Array<{ facet: string; status: string }>)
    .map(r => `${r.facet}:${r.status}`);
const consistent = () => {
  const r = checkFacets();
  assert.ok(r.ok, JSON.stringify({ drift: r.drift, orphans: r.orphans }));
};
const meta = (size: number | null) => ({
  title: 'T', artist: 'A', album: 'B', duration: 214, filePath: 'A/B/01 - T.flac', fileSuffix: 'flac', fileSize: size,
});

function measured(id: string) {
  db.upsertTrackMeta(id, meta(1_000));
  db.upsertTrackAnalysis(id, { bpm: 100, musicalKey: 'C', loudnessLufs: -9, peakDb: -1, source: 'full' });
  db.writeFacetResults(id, {
    source: 'url',
    loudness: { loudnessLufs: -10, peakDb: -1 },
  });
  db.upsertTrackAudioVector(id, new Float32Array(db.AUDIO_EMBEDDING_DIM).fill(0.1));
  sql(`UPDATE tracks SET original_year = 1999, original_year_source = 'manual', stems_at = '2026-10-01T00:00:00Z',
         vocal_ranges_json = '[]', map_x = 1, map_y = 2 WHERE id = ?`).run(id);
  db.syncTrackFacets(id);
}

test('the replacement signal: a different size against a known one', () => {
  assert.equal(policy.fileReplaced(1_000, 2_000), true);
  assert.equal(policy.fileReplaced(1_000, 1_000), false);
  assert.equal(policy.fileReplaced(null, 2_000), false, 'a row walked before file facts existed is not a change');
  assert.equal(policy.fileReplaced(1_000, null), false, 'a writer without file facts says nothing about the file');
  assert.equal(policy.fileReplaced(0, 2_000), false);
});

test('the Navidrome signal: re-imported after the track was last measured', () => {
  // Production, 28 Oct: repaired at the exact same size, re-imported at 15:01,
  // last measured at 13:36. The size check alone missed it.
  assert.equal(policy.changedAfterMeasure('2026-10-28T15:01:20.771Z', '2026-10-28T13:36:32.777Z'), true);
  assert.equal(policy.changedAfterMeasure('2026-10-28T12:00:00Z', '2026-10-28T13:36:32.777Z'), false, 'measured after the import');
  assert.equal(policy.changedAfterMeasure('2026-10-28T15:01:20Z', null), false, 'never measured: nothing stale');
  assert.equal(policy.changedAfterMeasure(null, '2026-10-28T13:36:32Z'), false);
  assert.equal(policy.changedAfterMeasure('garbage', '2026-10-28T13:36:32Z'), false);
  assert.equal(policy.changesFloor(null), null, 'no mark: no floor here, the caller stops at the oldest measurement');
  assert.equal(policy.changesFloor('2026-10-28T15:00:00Z'), Date.parse('2026-10-28T15:00:00Z') - policy.CHANGE_MARK_MARGIN_MS);
});

test('a future-dated file is never a change, and a future mark reads as now', () => {
  // updatedAt is the file's mtime: a wrong clock on the device that wrote it.
  const now = Date.parse('2026-10-31T12:00:00Z');
  const measured = '2026-10-31T11:00:00Z';
  assert.equal(policy.changedAfterMeasure('2027-06-01T00:00:00Z', measured, now), false, 'past now + the margin');
  assert.equal(policy.changedAfterMeasure('2026-10-31T13:00:00Z', measured, now), true, 'inside the margin: clock skew, still a change');
  assert.equal(policy.changesFloor('2027-06-01T00:00:00Z', now), now - policy.CHANGE_MARK_MARGIN_MS);
  assert.equal(policy.capMark('2027-06-01T00:00:00Z', now), new Date(now).toISOString());
  assert.equal(policy.capMark('2026-10-30T00:00:00Z', now), '2026-10-30T00:00:00Z');
  assert.equal(policy.capMark(null, now), null);
});

// The decision for a split of candidates and an answer (#2549).
const decide = (bySize: number, byChangeTime: number, knownTracks: number, answer?: Parameters<typeof policy.replacedAnswerFromArgs>[0]) =>
  policy.decideReplacedClear({ bySize, byChangeTime, knownTracks, answer: answer && policy.replacedAnswerFromArgs(answer) });
const clearAll = { held: false, size: 'clear', time: 'clear' };
const acceptAll = { held: false, size: 'accept', time: 'accept' };
const sizeClearTimeAccept = { held: false, size: 'clear', time: 'accept' };

test('a mass replacement is held, like a mass prune: nothing cleared without --confirm-replaced', () => {
  // A tag editor's "save all" changes every file's size and date.
  assert.deepEqual(decide(5, 0, 72_000), clearAll);
  const held = decide(30_000, 10_000, 72_000);
  assert.equal(held.held, true);
  const message = (held as { message: string }).message;
  assert.match(message, /--confirm-replaced\b/);
  assert.match(message, /--accept-replaced/);
  assert.match(message, /--confirm-replaced=size/, 'the split answer is offered');
  assert.match(message, /30,000 by size, 10,000 by change time/, 'and the split it is for');
  assert.deepEqual(decide(30_000, 10_000, 72_000, ['--confirm-replaced']), clearAll);
  // The prune's threshold: max(200, 2 % of the library), on the total of both signals.
  assert.deepEqual(decide(1_000, 440, 72_000), clearAll);
  assert.equal(decide(1_000, 441, 72_000).held, true);
  assert.equal(decide(0, 1_441, 72_000).held, true);
  assert.deepEqual(decide(150, 50, 50), clearAll);
});

test('accepting clears nothing, whatever the count, and wins over confirming', () => {
  assert.deepEqual(decide(30_000, 10_000, 72_000, ['--accept-replaced']), acceptAll);
  assert.deepEqual(decide(5, 0, 72_000, ['--accept-replaced']), acceptAll);
  assert.deepEqual(decide(30_000, 10_000, 72_000, ['--confirm-replaced', '--accept-replaced']), acceptAll);
});

test('a named answer answers each signal: confirm=size is accept=time', () => {
  for (const answer of [['--confirm-replaced=size'], ['--accept-replaced=time'], ['--confirm-replaced=size', '--accept-replaced=time']]) {
    assert.deepEqual(decide(67, 222, 2_000, answer), sizeClearTimeAccept, answer.join(' '));
  }
  // The mirror, for symmetry.
  for (const answer of [['--confirm-replaced=time'], ['--accept-replaced=size']]) {
    assert.deepEqual(decide(67, 222, 2_000, answer), { held: false, size: 'accept', time: 'clear' }, answer.join(' '));
  }
  // A bare flag beside a named one: the named one's accept still wins its signal.
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced', '--confirm-replaced=size']), sizeClearTimeAccept);
  assert.deepEqual(decide(67, 222, 2_000, ['--accept-replaced', '--confirm-replaced=size']), acceptAll);
  // Answers that disagree on a signal accept it: nothing is lost.
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced=size', '--confirm-replaced=time']), acceptAll);
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced=size', '--accept-replaced=size']), acceptAll);
});

test('a named answer holds under the threshold too: there it keeps tag-only changes', () => {
  // A few candidates clear on their own; told to, the change-time ones are accepted instead.
  assert.deepEqual(decide(3, 4, 72_000), clearAll);
  assert.deepEqual(decide(3, 4, 72_000, ['--accept-replaced=time']), sizeClearTimeAccept);
});

test('an unknown value is no answer: the walk stays held', () => {
  assert.deepEqual(policy.replacedAnswerFromArgs(['--confirm-replaced=all', '--accept-replaced=', '--accept-replacedx']), { confirm: [], accept: [] });
  assert.equal(decide(30_000, 10_000, 72_000, ['--confirm-replaced=sizes']).held, true);
  assert.deepEqual(policy.replacedAnswerFromArgs(['node', 'x.ts', '--confirm-replaced=size', '--accept-replaced']),
    { confirm: ['size'], accept: [true] });
});

test('a value after a space is the flag\'s value, never the bare flag (#2606 review)', () => {
  // The issue's real hold: 67 by size, 222 by change time.
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced', 'size']), sizeClearTimeAccept, 'not clear-all');
  assert.deepEqual(decide(67, 222, 2_000, ['--accept-replaced', 'time']), sizeClearTimeAccept);
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced', 'time']), { held: false, size: 'accept', time: 'clear' });
  assert.deepEqual(decide(67, 222, 2_000, ['--accept-replaced', 'size']), { held: false, size: 'accept', time: 'clear' });
  assert.deepEqual(policy.replacedAnswerFromArgs(['node', 'x.ts', '--reconcile-only', '--confirm-replaced', 'size', '--accept-replaced']),
    { confirm: ['size'], accept: [true] });
  // A following flag is not a value: the bare flag stands.
  assert.deepEqual(policy.replacedAnswerFromArgs(['--confirm-replaced', '--limit', '5']), { confirm: [true], accept: [] });
  assert.deepEqual(decide(67, 222, 2_000, ['--confirm-replaced']), clearAll, 'last on the line: the bare flag');
  // An unknown spaced word is no answer, like `=all`: held above the threshold.
  assert.deepEqual(policy.replacedAnswerFromArgs(['--confirm-replaced', 'all']), { confirm: [], accept: [] });
  assert.equal(decide(67, 222, 2_000, ['--confirm-replaced', 'all']).held, true);
});

test('the body value: true or a signal name, anything else is no answer', () => {
  assert.equal(parseReplacedAnswer(true), true);
  assert.equal(parseReplacedAnswer('size'), 'size');
  assert.equal(parseReplacedAnswer('time'), 'time');
  for (const raw of ['true', 1, false, 'Size', 'all', null, undefined, {}]) assert.equal(parseReplacedAnswer(raw), undefined, String(raw));
});

test('a held candidate keeps its old size, so the next walk finds it again', () => {
  measured('held');
  assert.equal(db.upsertTrackMeta('held', meta(3_000)), true);
  const t = sql('SELECT file_size, bpm FROM tracks WHERE id = ?').get('held') as { file_size: number; bpm: number };
  assert.equal(t.file_size, 1_000, 'not stored until the clear');
  assert.equal(t.bpm, 100, 'nothing is cleared by the upsert');
  assert.equal(db.upsertTrackMeta('held', meta(3_000)), true, 'the next walk sees it again');
  db.clearTrackAudio('held', 3_000);
  assert.equal(db.upsertTrackMeta('held', meta(3_000)), false, 'once cleared, the new size is the stored one');
  consistent();
});

test('a failed year lookup outlives a replaced file: its attempt count is not an audio fact', () => {
  db.upsertTrackMeta('lookup', { ...meta(1_000), isCompilation: true });
  db.recordOriginalYearOutcome('lookup', { kind: 'error', reason: 'MusicBrainz HTTP 503' });
  const year = () => sql(`SELECT status, attempts, at FROM track_facet_status WHERE track_id = 'lookup' AND facet = 'year'`).get() as
    { status: string; attempts: number; at: string } | undefined;
  assert.deepEqual([year()?.status, year()?.attempts], ['failed', 1]);
  sql(`UPDATE track_facet_status SET at = '2026-09-01T00:00:00Z' WHERE track_id = 'lookup' AND facet = 'year'`).run();
  // Nor is it a measurement: a track with only its year row was never measured.
  assert.equal(db.lastMeasuredAt('lookup'), null);
  db.clearTrackAudio('lookup', 2_000);
  assert.deepEqual([year()?.status, year()?.attempts], ['failed', 1], 'the retry schedule is kept');
  // Accepting the file restamps its measurements, never the lookup's clock,
  // which the retry delays count from.
  db.acceptReplacedFiles(new Map<string, number | null>([['lookup', 2_000]]));
  assert.equal(year()?.at, '2026-09-01T00:00:00Z');
  consistent();
});

test('lastMeasuredAt reads the oldest analysis row: one fresh facet says nothing about the rest', () => {
  measured('when');
  sql(`UPDATE track_facet_status SET at = '2026-10-01T00:00:00Z' WHERE track_id = 'when'`).run();
  sql(`UPDATE track_facet_status SET at = '2026-10-20T00:00:00Z' WHERE track_id = 'when' AND facet = 'loudness'`).run();
  assert.equal(db.lastMeasuredAt('when'), '2026-10-01T00:00:00Z');
  assert.equal(db.earliestMeasuredAt(), '2026-10-01T00:00:00Z');
  db.upsertTrackMeta('never', meta(10));
  assert.equal(db.lastMeasuredAt('never'), null);
  // The walk's Navidrome branch: same size, re-imported after the measure.
  assert.equal(db.upsertTrackMeta('when', meta(1_000)), false, 'the size alone says nothing');
  assert.ok(policy.changedAfterMeasure('2026-10-28T15:01:20Z', db.lastMeasuredAt('when')));
  db.clearTrackAudio('when');
  assert.equal(db.lastMeasuredAt('when'), null);
  assert.ok(db.needsAnalysisIds().includes('when'));
  consistent();
});

test('a write of one facet leaves the other facets dated as they were', () => {
  measured('clap');
  sql(`UPDATE track_facet_status SET at = '2026-10-01T00:00:00Z' WHERE track_id = 'clap'`).run();
  db.upsertTrackAudioVector('clap', new Float32Array(db.AUDIO_EMBEDDING_DIM).fill(0.2));
  db.writeFacetResults('clap', { source: 'url', stems: { attempted: true } });
  assert.equal(db.lastMeasuredAt('clap'), '2026-10-01T00:00:00Z');
  assert.ok(policy.changedAfterMeasure('2026-10-28T15:01:20Z', db.lastMeasuredAt('clap')));
});

test('a failed attempt measures nothing: a kept measurement keeps its date, and its attempts move', () => {
  measured('failing');
  sql(`UPDATE track_facet_status SET at = '2026-10-01T00:00:00Z' WHERE track_id = 'failing'`).run();
  db.recordAnalysisFailure('failing', 'decoder error');
  assert.equal(db.lastMeasuredAt('failing'), '2026-10-01T00:00:00Z');
  const row = sql(`SELECT attempts, status FROM track_facet_status WHERE track_id = 'failing' AND facet = 'head'`).get() as { attempts: number; status: string };
  assert.deepEqual({ ...row }, { attempts: 1, status: 'ok' });
  consistent();
});

test('an accepted file keeps its analysis, stores its size, and is not found again', () => {
  measured('accepted');
  measured('dated');
  sql(`UPDATE tracks SET stems_tail_misses = 2 WHERE id = 'accepted'`).run();
  sql(`UPDATE track_facet_status SET at = '2026-10-01T00:00:00Z' WHERE track_id IN ('accepted', 'dated')`).run();
  const changed = '2026-10-28T15:01:20Z';
  assert.equal(db.upsertTrackMeta('accepted', meta(4_000)), true);
  assert.ok(policy.changedAfterMeasure(changed, db.lastMeasuredAt('dated')));

  // The walk's candidates: the size signal's size, and null from the change time.
  assert.equal(db.acceptReplacedFiles(new Map<string, number | null>([['accepted', 4_000], ['dated', null]])), 1);
  assert.ok(db.transitionRefreshDueIds().includes('accepted'), 'accepted replacements owe a transition refresh');
  assert.ok(!db.transitionRefreshDueIds().includes('dated'), 'a time-only change does not invalidate transition data');

  const t = sql(`SELECT file_size, bpm, stems_at FROM tracks WHERE id = 'accepted'`).get() as Record<string, unknown>;
  assert.equal(t.file_size, 4_000);
  assert.equal(t.bpm, 100);
  // Its stems were stamped with the old size, so they are separated again
  // (#2238): left stamped, no backfill would ever redo them.
  assert.equal(t.stems_at, null);
  assert.equal(db.trackStemTailMisses('accepted'), null);
  assert.ok(!rows('accepted').some(r => r.startsWith('stems:')), 'the stems facet is due again');
  assert.ok(db.needsStemsIds().includes('accepted'), 'back in the stem backfill');
  // A change-time candidate keeps its row size, so its stamps still match:
  // its stems stand, never separated again for nothing.
  assert.ok(!db.needsStemsIds().includes('dated'), 'same size: its stems stand');
  assert.equal(sql(`SELECT stems_at FROM tracks WHERE id = 'dated'`).get()!.stems_at, '2026-10-01T00:00:00Z');
  assert.ok(rows('dated').includes('stems:ok'));
  assert.equal(sql(`SELECT file_size FROM tracks WHERE id = 'dated'`).get()!.file_size, 1_000, 'no size to store: the old one stands');
  assert.equal(db.upsertTrackMeta('accepted', meta(4_000)), false, 'the size signal is answered');
  for (const id of ['accepted', 'dated']) {
    assert.equal(policy.changedAfterMeasure(changed, db.lastMeasuredAt(id)), false, 'the change-time signal is answered');
  }
  assert.ok(rows('accepted').includes('loudness:ok'));
  consistent();
});

test('an accepted file dated ahead stands from its own date, so the margin does not bring it back', () => {
  const now = Date.parse('2026-10-28T12:00:00Z');
  const ahead = new Date(now + 3 * 3_600_000).toISOString();
  assert.equal(policy.acceptedAt(ahead, now), ahead);
  assert.equal(policy.acceptedAt('2026-10-28T11:00:00Z', now), new Date(now).toISOString(), 'a past date stands from now');
  assert.equal(policy.acceptedAt(null, now), new Date(now).toISOString(), 'no date, as the size signal has');
  assert.equal(policy.acceptedAt('not a date', now), new Date(now).toISOString());
  assert.equal(
    policy.acceptedAt('2026-10-28T15:00:00.123456789Z', now),
    '2026-10-28T15:00:00.123Z',
    'stored at the precision the comparison reads',
  );
  assert.equal(policy.changedAfterMeasure('2026-10-28T15:00:00.123456789Z', policy.acceptedAt('2026-10-28T15:00:00.123456789Z', now), now), false);

  measured('ahead');
  const soon = new Date(Date.now() + 3 * 3_600_000).toISOString();
  assert.ok(policy.changedAfterMeasure(soon, db.lastMeasuredAt('ahead')), 'inside the margin it is a change');
  db.acceptReplacedFiles(new Map<string, number | null>([['ahead', null]]), new Map([['ahead', soon]]));
  assert.equal(db.lastMeasuredAt('ahead'), soon);
  assert.equal(policy.changedAfterMeasure(soon, db.lastMeasuredAt('ahead')), false);
  consistent();
});

test('the size signal reads the cleaned size, so junk is not a replacement', () => {
  measured('junk');
  assert.equal(db.upsertTrackMeta('junk', meta(1_000.4)), false, 'rounds to the stored size');
  assert.equal(db.upsertTrackMeta('junk', meta(0.4)), false, 'rounds to nothing: not reported');
  assert.equal(db.upsertTrackMeta('junk', { title: 'T', fileSize: 'junk' as unknown as number }), false);
  assert.equal(sql(`SELECT file_size FROM tracks WHERE id = 'junk'`).get()!.file_size, 1_000);
  assert.equal(db.upsertTrackMeta('junk', meta(4_000.4)), true);
  assert.equal(sql(`SELECT file_size FROM tracks WHERE id = 'junk'`).get()!.file_size, 1_000, 'held until answered');
});

test('a walk reporting the same size keeps every measurement', () => {
  measured('same');
  const before = rows('same');
  assert.equal(db.upsertTrackMeta('same', meta(1_000)), false);
  assert.equal(db.upsertTrackMeta('same', { title: 'T' }), false, 'a non-walk writer passes no size');
  assert.deepEqual(rows('same'), before);
  assert.equal(db.getTrack('same')?.bpm, 100);
  consistent();
});

test('a replaced file: its audio analysis is due again, its metadata and year stay', () => {
  measured('swap');
  assert.ok(rows('swap').includes('loudness:ok') && rows('swap').includes('clap:ok') && rows('swap').includes('stems:ok'), rows('swap').join());
  // The whole-file pass's figures too: left set, the clear's own facet sync
  // would mark loudness v2 and edges measured again on the new file.
  sql(`UPDATE tracks SET loudness_version = 2, loudness_range_lu = 6, sample_peak_db = -1,
         loudness_curve_json = '[]', fine_levels = x'01195000', edge_lead_ms = 40, edge_tail_ms = 900, decoded_duration_ms = 200000
       WHERE id = 'swap'`).run();
  db.setTrackAudioDescriptorScoresBulk([{ id: 'swap', scores: { piano: 0.4 } }]);
  db.setTrackAudioDescriptorLabelsBulk([{ id: 'swap', labels: ['piano'] }]);
  assert.equal(db.upsertTrackMeta('swap', meta(2_000)), true);
  db.clearTrackAudio('swap', 2_000);
  const t = sql('SELECT * FROM tracks WHERE id = ?').get('swap') as Record<string, unknown>;
  for (const col of ['bpm', 'musical_key', 'analysis_version', 'loudness_lufs', 'peak_db',
    'loudness_version', 'loudness_range_lu', 'sample_peak_db', 'loudness_curve_json', 'fine_levels',
    'edge_lead_ms', 'edge_tail_ms', 'decoded_duration_ms',
    'outro_json', 'vocal_ranges_json', 'stems_at', 'audio_moods', 'audio_descriptors',
    'audio_descriptor_scores_json', 'map_x']) {
    assert.equal(t[col], null, `${col} is cleared`);
  }
  assert.equal(t.file_size, 2_000);
  assert.equal(t.title, 'T');
  assert.equal(t.original_year, 1999, 'the year is not an audio measurement');
  assert.equal(sql('SELECT COUNT(*) AS n FROM track_audio_vectors WHERE id = ?').get('swap')!.n, 0);
  // The year row is the era's, not an audio measurement, so it stays.
  assert.deepEqual(rows('swap'), ['year:ok'], 'no analysis row: every facet is due');
  assert.ok(db.needsAnalysisIds().includes('swap'), 'the next analysis run takes it');
  consistent();
});

test('a settled "silent" answer from the old file does not survive the replacement', () => {
  db.upsertTrackMeta('silent', meta(500));
  db.writeFacetResults('silent', { source: 'url', unmeasurable: { loudness: 'silent' } } as never);
  sql(`INSERT OR REPLACE INTO track_facet_status (track_id, facet, version, status, reason, attempts, source, at, unmeasurable_reason)
       VALUES ('silent', 'loudness', ?, 'unmeasurable', 'silent', 0, 'url', '2026-10-28', 'silent')`).run(db.FACET_VERSIONS.loudness);
  assert.equal(db.upsertTrackMeta('silent', meta(9_000_000)), true);
  db.clearTrackAudio('silent', 9_000_000);
  assert.ok(!rows('silent').some(r => r.endsWith(':unmeasurable')), rows('silent').join());
  consistent();
});

test('forgetStems drops the replaced tracks\' stem dirs, and never an offline root', async () => {
  const root = stems.stemsRoot();
  mkdirSync(join(root, 'swap'), { recursive: true });
  writeFileSync(join(root, 'swap', 'head-drums.wav'), 'x');
  mkdirSync(join(root, 'kept'), { recursive: true });
  // No marker, dirs on disk: an existing cache, adopted read-only = online.
  writeFileSync(join(root, stems.STEMS_MARKER), '');
  const r = await stems.forgetStems(['swap', 'absent']);
  assert.deepEqual([r.removed, r.failed], [1, 0]);
  assert.equal(existsSync(join(root, 'swap')), false);
  assert.equal(existsSync(join(root, 'kept')), true, 'only the named tracks');
  assert.deepEqual(await stems.forgetStems([]), { removed: 0, failed: 0 });
});
