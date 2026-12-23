// A not-found original year expires (#2681): the due rule, the due query and
// its order, the planner, the runner and the shared daily cap, the one-time
// marking of the misses from before #2288, and the setting. The daily job is
// scripts/year-job.test.ts. No test reaches the network: fetch is a fake.

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';
import { coldLoadSettings } from './test-utils/settings.js';

const stateDir = mkdtempSync(join(tmpdir(), 'subwave-year-expiry-'));
process.env.STATE_DIR = stateDir;
delete process.env.DISCOGS_TOKEN;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const policy = await import('../src/music/original-year-policy.js');
const plan = await import('../src/music/acoustics-plan.js');
const { _setMusicBrainzGapForTests } = await import('../src/music/musicbrainz.js');
const { dueYearIds, runYearLookups } = await import('../src/music/original-year.js');
const { pendingOriginalYearIds } = await import('../src/music/tag-library/enrich.js');
const { zonedISODate } = await import('../src/time.js');
_setMusicBrainzGapForTests(0);
await settings.load();
const open = () => db.open({ embeddingDim: 8, adoptStoredDim: true });
await open();

const realFetch = globalThis.fetch;
let asked: string[] = [];
let answer: 'miss' | 'error' | 'found' = 'miss';
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('https://musicbrainz.org/')) throw new Error('offline');
  const query = new URL(url).searchParams.get('query') ?? '';
  const title = /recording:"([^"]*)"/.exec(query)?.[1] ?? '';
  asked.push(title);
  if (answer === 'error') return new Response('', { status: 500 });
  const recordings = answer === 'found'
    ? [{ score: 100, title, 'artist-credit': [{ name: 'Wendy Rene' }], 'first-release-date': '1964' }]
    : [];
  return new Response(JSON.stringify({ recordings }), { status: 200 });
}) as typeof fetch;

after(async () => {
  globalThis.fetch = realFetch;
  db.close?.();
  await removeTempDir(stateDir);
});

const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const sql = (q: string, ...p: unknown[]) => db.requireDb().prepare(q).run(...p);
type Row = { status: string; version: number; source: string | null; attempts: number; reason: string | null; at: string };
const row = (id: string) => db.requireDb()
  .prepare(`SELECT status, version, source, attempts, reason, at FROM track_facet_status WHERE track_id = ? AND facet = 'year'`)
  .get(id) as Row | undefined;
const track = (id: string) => db.requireDb()
  .prepare('SELECT original_year AS y, original_year_source AS s, original_year_checked_at AS c FROM tracks WHERE id = ?')
  .get(id) as { y: number | null; s: string | null; c: string | null };
const suspect = (id: string) =>
  db.upsertTrackMeta(id, { title: `Song ${id}`, artist: 'Wendy Rene', album: 'Anthology', year: 2012, eraUntrusted: true });
const miss = (id: string, days: number) => {
  suspect(id);
  db.recordOriginalYearOutcome(id, { kind: 'not-found', source: 'musicbrainz' });
  sql('UPDATE tracks SET original_year_checked_at = ? WHERE id = ?', ago(days), id);
};
const failed = (id: string, attempts: number, days: number) => {
  suspect(id);
  for (let i = 0; i < attempts; i++) db.recordOriginalYearOutcome(id, { kind: 'error', reason: 'timeout' });
  sql(`UPDATE track_facet_status SET at = ? WHERE track_id = ? AND facet = 'year'`, ago(days), id);
};
const due = (retryDays = 90, extra = {}) => db.yearLookupDueIds(Date.now(), { retryDays, ...extra });
const planned = (retryDays = 90) => plan.yearPart(plan.planAcoustics({
  ids: db.allTrackIdsOrdered(), facets: ['year'], where: { kind: 'needs' }, state: db.loadFacetState(['year']),
  capabilities: { clap: null, demucs: null, tailVocal: null, yearRetryDays: retryDays },
}));
const days = (n: number) => settings.update({ embedding: { enrichment: { originalYearRetryDays: n } } });

beforeEach(async () => {
  asked = [];
  answer = 'miss';
  sql('DELETE FROM track_facet_status');
  sql('DELETE FROM tracks');
  sql(`DELETE FROM year_lookup_meta WHERE key = 'reasked'`);
  await days(90);
});

test('the rule: a miss is due on its day, not before, and never with expiry off', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const o = { now, version: 1, retryDays: 90 };
  const m = (d: number, extra = {}) => ({
    status: 'unmeasurable', version: 1, attempts: 0, source: 'musicbrainz',
    at: new Date(now).toISOString(), checkedAt: new Date(now - d * DAY).toISOString(), ...extra,
  });
  assert.equal(policy.yearDue(null, o), 'new');
  assert.equal(policy.yearDue(m(89.9), o), null);
  assert.equal(policy.yearDue(m(90), o), 'reask');
  assert.equal(policy.yearDue(m(9000), { ...o, retryDays: 0 }), null);
  assert.equal(policy.yearDue(m(9000), { now, version: 1 }), null, 'absent is off');
  assert.equal(policy.yearDue(m(1, { source: 'legacy' }), { ...o, retryDays: 0 }), 'reask', 'legacy needs no expiry');
  assert.equal(policy.yearDue(m(1), { ...o, version: 2 }), 'reask', 'a bumped version asks at once');
  assert.equal(policy.yearDue(m(1, { checkedAt: 'soon' }), o), 'reask', 'an unreadable stamp parks nothing');
  assert.equal(policy.yearDue({ ...m(9000), status: 'ok' }, o), null);
});

test('the rule: an exhausted failure waits out the expiry, then starts the schedule over', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const f = (attempts: number, ms: number, retryDays = 90) =>
    policy.yearDue({ status: 'failed', version: 1, attempts, at: new Date(now - ms).toISOString() }, { now, version: 1, retryDays });
  assert.equal(f(4, 89 * DAY), null);
  assert.equal(f(4, 90 * DAY), 'reask');
  assert.equal(f(4, 900 * DAY, 0), null, 'expiry off: only an explicit run');
  assert.equal(f(5, DAY / 48), null);
  assert.equal(f(5, DAY / 24), 'failed', 'an hour after the fresh failure');
  assert.equal(f(7, 7 * DAY), 'failed');
  assert.equal(f(8, 7 * DAY), null, 'used up again');
  assert.equal(f(5, 900 * DAY, 0), null);
});

test('the due query asks new, then failed, then the oldest answers first, and caps only those', () => {
  miss('a-90', 91);
  miss('b-200', 200);
  miss('c-fresh', 3);
  failed('d-spent', 4, 100);
  failed('e-failed', 1, 1);
  suspect('z-new');
  assert.deepEqual(due(), ['z-new', 'e-failed', 'b-200', 'd-spent', 'a-90'].sort((x, y) => rank(x) - rank(y)));
  assert.deepEqual(due(90, { reaskLimit: 1 }), ['z-new', 'e-failed', 'b-200']);
  assert.deepEqual(due(90, { reaskLimit: -5 }), ['z-new', 'e-failed'], 'a spent day still asks new and failed');
  assert.deepEqual(due(90, { limit: 1 }), ['z-new']);
  assert.deepEqual(due(0), ['z-new', 'e-failed']);
  assert.deepEqual(new Set(planned()), new Set(due()), 'the planner agrees');
  assert.deepEqual(new Set(planned(0)), new Set(due(0)));
});
// The spent failure carries no checked stamp, so it ages from its last failure (100 days).
const rank = (id: string) => ['z-new', 'e-failed', 'b-200', 'd-spent', 'a-90'].indexOf(id);

test('a re-derived row does not restart the clock', () => {
  miss('old', 120);
  sql(`UPDATE track_facet_status SET at = ? WHERE track_id = 'old'`, new Date().toISOString());
  assert.deepEqual(due(), ['old']);
});

test('an automatic pass really asks a due miss, and a miss again renews its date', async () => {
  miss('old', 120);
  const stats = await runYearLookups(dueYearIds(), { automatic: true });
  assert.deepEqual([stats.asked, stats.notFound], [1, 1]);
  assert.deepEqual(asked, ['Song old']);
  assert.ok(Date.now() - Date.parse(track('old').c!) < DAY);
  assert.deepEqual(due(), []);
});

test('a due miss that is found settles; one that errors is withdrawn onto the retry schedule', async () => {
  miss('hit', 120);
  answer = 'found';
  await runYearLookups(dueYearIds(), { automatic: true });
  assert.deepEqual([track('hit').y, track('hit').s, row('hit')?.status], [1964, 'musicbrainz', 'ok']);

  miss('err', 120);
  answer = 'error';
  await runYearLookups(dueYearIds(), { automatic: true });
  assert.deepEqual([row('err')?.status, row('err')?.attempts, track('err').c], ['failed', 1, null]);
  assert.deepEqual(due(), [], 'not before an hour');
});

test('the runner never asks a trusted, resolved or manual year, listed or not', async () => {
  db.upsertTrackMeta('trusted', { title: 'T', artist: 'A', album: 'B', year: 1975 });
  suspect('resolved');
  db.setOriginalYear('resolved', 1964);
  suspect('manual');
  db.setManualOriginalYear('manual', 1971);
  assert.equal((await runYearLookups(['trusted', 'resolved', 'manual'], { automatic: true })).asked, 0);
  assert.deepEqual(asked, []);
  assert.equal(track('manual').y, 1971);
});

test('an outdated miss is asked, and an outdated failure that fails again gets its backoff', async () => {
  miss('m', 1);
  failed('f', 1, 30);
  sql(`UPDATE track_facet_status SET version = 0 WHERE facet = 'year'`);
  assert.deepEqual(due(0), ['f', 'm']);
  answer = 'error';
  await runYearLookups(due(0), { automatic: true });
  assert.equal(row('f')?.version, db.FACET_VERSIONS.year);
  assert.equal(row('f')?.attempts, 2);
  assert.deepEqual(due(0), [], 'neither is due again at once');
});

test('the automatic passes share one cap a station day; an explicit run is outside it', async () => {
  for (let i = 0; i < policy.YEAR_REASKS_PER_DAY + 5; i++) miss(`m${String(i).padStart(3, '0')}`, 300 - i / 10);
  suspect('new');
  assert.equal(dueYearIds().length, policy.YEAR_REASKS_PER_DAY + 1);
  await runYearLookups(['m000', 'm001', 'new'], { automatic: true });
  assert.equal(db.yearReasksOn(zonedISODate()), 2, 'a new track is not counted');
  assert.equal(pendingOriginalYearIds(false).length, policy.YEAR_REASKS_PER_DAY - 2);
  await runYearLookups(['m002'], {});
  assert.equal(db.yearReasksOn(zonedISODate()), 2);
  assert.equal(db.yearReasksOn('2020-01-01'), 0, 'another day starts from nothing');
  db.close();
  await open();
  assert.equal(db.yearReasksOn(zonedISODate()), 2, 'a restart keeps the count');
  await runYearLookups(dueYearIds(), { automatic: true });
  assert.deepEqual(dueYearIds(), [], 'the day is spent');
  assert.equal(due().length, 4, 'the rest is still due');
});

test('--re-enrich still adds only the misses in its own scope', () => {
  miss('mine', 1);
  miss('other', 1);
  assert.deepEqual(pendingOriginalYearIds(true, ['mine']), ['mine']);
  assert.deepEqual(pendingOriginalYearIds(true), []);
});

test('with lookups switched off nothing is due', async () => {
  suspect('new');
  await settings.update({ embedding: { enrichment: { originalYear: false } } });
  assert.deepEqual(dueYearIds(), []);
  await settings.update({ embedding: { enrichment: { originalYear: true } } });
  assert.deepEqual(dueYearIds(), ['new']);
});

// A library as an older release left it: checked stamps and years, no marker.
// `table` = the facet table survives from a release that had it.
async function upgradeFrom(table: 'pre-year' | 'none') {
  if (table === 'none') {
    db.requireDb().exec('DROP TABLE track_facet_status; DROP TABLE track_facet_meta;');
  } else {
    sql(`DELETE FROM track_facet_status WHERE facet = 'year'`);
    sql(`UPDATE track_facet_meta SET stamp = 'pre-year'`);
  }
  db.requireDb().exec('DROP TABLE year_lookup_meta');
  db.close();
  await open();
}

for (const table of ['pre-year', 'none'] as const) {
  test(`legacy misses are asked once more, expiry off, across restarts (${table} facet table)`, async () => {
    await days(0);
    for (const id of ['l1', 'l2']) miss(id, 5);
    suspect('hand');
    db.setManualOriginalYear('hand', 1971);
    suspect('known');
    db.setOriginalYear('known', 1964);
    suspect('never');
    await upgradeFrom(table);
    assert.equal(row('l1')?.source, 'legacy');
    assert.equal(row('never'), undefined, 'told apart from a track never asked');
    assert.deepEqual([track('hand').y, track('known').y], [1971, 1964]);
    assert.ok(track('l1').c, 'the old answer stands until it is asked again');
    assert.deepEqual(dueYearIds(), ['never', 'l1', 'l2']);

    await runYearLookups(['l1'], { automatic: true });
    assert.equal(db.yearReasksOn(zonedISODate()), 1, 'legacy misses come under the cap');
    db.close();
    await open();
    assert.deepEqual(dueYearIds(), ['never', 'l2'], 'the one asked is done, the other still waits');
    await runYearLookups(['l2'], { automatic: true });
    db.close();
    await open();
    assert.deepEqual(dueYearIds(), ['never']);
  });
}

test('misses recorded since #2288 name their host and are not legacy', async () => {
  await days(0);
  miss('since', 5);
  sql('DROP TABLE year_lookup_meta');
  db.close();
  await open();
  assert.equal(row('since')?.source, 'musicbrainz');
  assert.deepEqual(dueYearIds(), []);
});

test('the setting: absent and unusable values read as 90, 0 survives a cold load', async () => {
  const stored = async (enrichment: object) =>
    ((await coldLoadSettings({ embedding: { enrichment } })) as any).embedding.enrichment.originalYearRetryDays;
  assert.equal(await stored({}), 90);
  assert.equal(await stored({ originalYearRetryDays: 0 }), 0);
  assert.equal(await stored({ originalYearRetryDays: 30 }), 30);
  for (const bad of [-1, 1.5, 99999, '30', null]) assert.equal(await stored({ originalYearRetryDays: bad }), 90, String(bad));
  await days(45);
  const { readFileSync } = await import('node:fs');
  const { STATE_DIR } = await import('../src/config.js');
  assert.equal(await stored(JSON.parse(readFileSync(join(STATE_DIR, 'settings.json'), 'utf8')).embedding.enrichment), 45);
  for (const bad of [-1, 1.5, 3651, 'soon', '', null]) {
    await assert.rejects(
      settings.update({ embedding: { enrichment: { originalYearRetryDays: bad } } }),
      /originalYearRetryDays must be an integer 0-3650/, String(bad),
    );
  }
});
