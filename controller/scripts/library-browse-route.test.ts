// GET /library/browse as an operator client reads it (#2465): what each row says
// about a track beyond its tags, and the tempo counts behind a BPM range.
//
// Pinned here:
//   - a row carries `explicitStatus` (the file's own tag, null for none),
//     `likeCount` and `likedByOperator` (0 and false when not liked), and so do
//     the liked and sound-search listings' rows where they have them;
//   - `stats.byBpm` is sent only when asked for (`byBpm=1`), holds every bucket,
//     each track in exactly one, so the counts add up to the request's total;
//   - the tempos are read from the bpm index, never the wide rows (#1937);
//   - it follows the request's filters and search, but not the search's own
//     tempo term, which would leave only the chosen range to draw;
//   - a tempo term under OR or NOT is not taken out: the query has no reading
//     without it.
// Run: `npm test -- library-browse-route`.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after } from 'node:test';

// The gate is not what this file tests (admin-auth.test.ts, admin-lockout.test.ts).
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const likes = await import('../src/broadcast/likes.js');
const searchQuery = await import('../src/music/search-query.js');
const { router } = await import('../src/routes/library/browse.js');
await library.load();

type Seed = {
  id: string; title: string; artist: string; bpm?: number; energy?: 'low' | 'medium' | 'high';
  genres?: string[]; explicitStatus?: string; untagged?: boolean;
};
const SEED: Seed[] = [
  { id: 'slow', title: 'Slow Tide', artist: 'Low Water', bpm: 59.9, energy: 'low', genres: ['Ambient'] },
  { id: 'sixty', title: 'Sixty', artist: 'Low Water', bpm: 60, energy: 'low', genres: ['Ambient'], explicitStatus: 'clean' },
  { id: 'edge', title: 'Edge', artist: 'Low Water', bpm: 62.9, energy: 'low', genres: ['Ambient'] },
  { id: 'next', title: 'Next Step', artist: 'Low Water', bpm: 63, energy: 'medium', genres: ['Ambient'] },
  { id: 'house', title: 'House Lights', artist: 'Club Unit', bpm: 124, energy: 'high', genres: ['House'], explicitStatus: 'explicit' },
  { id: 'house2', title: 'House Rules', artist: 'Club Unit', bpm: 125.5, energy: 'high', genres: ['House'] },
  { id: 'top', title: 'Top Step', artist: 'Club Unit', bpm: 179.9, energy: 'high', genres: ['Drum & Bass'] },
  { id: 'fast', title: 'Fast Lane', artist: 'Club Unit', bpm: 180, energy: 'high', genres: ['Drum & Bass'] },
  { id: 'faster', title: 'Faster Lane', artist: 'Club Unit', bpm: 214, energy: 'high', genres: ['Drum & Bass'] },
  { id: 'unmeasured', title: 'Unmeasured', artist: 'Low Water', energy: 'low', genres: ['Ambient'] },
  // Never tagged: the Library lists tagged tracks only, and so do its counts.
  { id: 'untagged', title: 'Untagged House', artist: 'Club Unit', bpm: 124, genres: ['House'], untagged: true },
];
for (const s of SEED) {
  db.upsertTrackMeta(s.id, { title: s.title, artist: s.artist, album: 'Album', genres: s.genres, year: 2001, explicitStatus: s.explicitStatus ?? '' });
  if (!s.untagged) db.upsertTrackTags(s.id, { moods: ['night'], energy: s.energy ?? 'medium', source: 'llm', model: 'test-model' });
  if (s.bpm) db.upsertTrackAnalysis(s.id, { bpm: s.bpm });
}
const TAGGED = SEED.filter((s) => !s.untagged).length;

// Two listeners and the operator like one track, one listener another.
await likes.recordLike({ track: { id: 'house', title: 'House Lights' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.1' });
await likes.recordLike({ track: { id: 'house', title: 'House Lights' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.2' });
await likes.operatorLike({ id: 'house', title: 'House Lights' });
await likes.recordLike({ track: { id: 'sixty', title: 'Sixty' }, startedAt: '2026-12-01T11:00:00.000Z', ip: '203.0.113.1' });

const app = express();
app.use(router);
const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

interface Row { id: string; explicitStatus: unknown; likeCount: unknown; likedByOperator: unknown }
interface Browse { total: number; rows: Row[]; queryError: { message: string } | null; stats: { total: number; byMood: Record<string, number>; byBpm: Record<string, number> } }
async function browse(params: Record<string, string> = {}): Promise<Browse> {
  const res = await fetch(`${base}/library/browse?${new URLSearchParams({ limit: '200', byBpm: '1', ...params })}`);
  assert.equal(res.status, 200);
  return await res.json() as Browse;
}
// The buckets that hold anything, so a case reads as the tempos it expects.
const filled = (byBpm: Record<string, number>) => Object.fromEntries(Object.entries(byBpm).filter(([, n]) => n > 0));
const sum = (byBpm: Record<string, number>) => Object.values(byBpm).reduce((a, n) => a + n, 0);
const EVERY_TEMPO = { '60': 2, '63': 1, '123': 2, '177': 1, '<60': 1, '180+': 2, unknown: 1 };

test('a row says whether the track is explicit and how well it is liked', async () => {
  const rows = new Map((await browse()).rows.map((r) => [r.id, r]));
  assert.equal(rows.size, TAGGED);
  assert.deepEqual(
    { explicitStatus: rows.get('house')!.explicitStatus, likeCount: rows.get('house')!.likeCount, likedByOperator: rows.get('house')!.likedByOperator },
    { explicitStatus: 'explicit', likeCount: 3, likedByOperator: true },
  );
  assert.deepEqual(
    { explicitStatus: rows.get('sixty')!.explicitStatus, likeCount: rows.get('sixty')!.likeCount, likedByOperator: rows.get('sixty')!.likedByOperator },
    { explicitStatus: 'clean', likeCount: 1, likedByOperator: false },
    'a listener like alone is not the operator\'s heart',
  );
  for (const [id, row] of rows) {
    if (id === 'house' || id === 'sixty') continue;
    assert.deepEqual(
      { explicitStatus: row.explicitStatus, likeCount: row.likeCount, likedByOperator: row.likedByOperator },
      { explicitStatus: null, likeCount: 0, likedByOperator: false },
      `${id}: no tag is null, never "clean", and every row carries all three`,
    );
  }
});

test('the liked listing says explicit too', async () => {
  const res = await fetch(`${base}/library/liked`);
  const { rows } = await res.json() as { rows: Array<Row & { likeCount: number }> };
  assert.deepEqual(
    rows.map((r) => [r.id, r.explicitStatus, r.likeCount, r.likedByOperator]).sort(),
    [['house', 'explicit', 3, true], ['sixty', 'clean', 1, false]],
  );
});

test('byBpm has every bucket and puts each tagged track in exactly one', async () => {
  const { total, stats } = await browse();
  const keys = Object.keys(stats.byBpm);
  const steps = Array.from({ length: 40 }, (_, i) => String(60 + i * 3));
  assert.deepEqual([...keys].sort(), [...steps, '<60', '180+', 'unknown'].sort(), '60 to 177 in threes, the two tails and unknown');
  assert.deepEqual(filled(stats.byBpm), EVERY_TEMPO, '59.9 is below, 60 and 62.9 share a step, 63 opens the next, 179.9 closes the last, 180 is the tail');
  assert.equal(sum(stats.byBpm), total, 'the counts add up to the listing');
  assert.equal(total, TAGGED, 'an untagged track is in neither');
});

test('byBpm is sent only to a request that asks for it', async () => {
  for (const params of [{ byBpm: '' }, { byBpm: '0' }, { byBpm: 'no' }]) {
    const { stats, total } = await browse(params);
    assert.equal('byBpm' in stats, false, JSON.stringify(params));
    assert.equal(total, TAGGED);
    assert.equal(stats.total, TAGGED, 'the other counts are untouched');
  }
  assert.ok((await browse({ byBpm: 'true' })).stats.byBpm);
});

test('the tempos come from the bpm index, never the wide rows (#1937)', () => {
  const d = db.getDb()!;
  const { compileSearch } = searchQuery;
  const plans = () => [
    {}, { moods: ['night'] }, { energy: 'high' }, { genre: 'House' }, { yearFrom: 1990, yearTo: 2010 }, { vocal: 'instrumental' as const },
    { query: compileSearch('artist:="Club Unit" bpm:>=170').anyTempo },
  ].map((opts) => {
    const { sql, params } = db.bpmHistogramQuery(opts);
    const plan = (d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((r) => r.detail);
    // The one read of `tracks` outside the match: the grouped tempo read.
    return { opts, plan, tempo: plan[plan.findIndex((s) => /MATERIALIZE matched/.test(s)) - 2] ?? plan.join(' | ') };
  });
  const check = (label: string) => {
    for (const { opts, plan, tempo } of plans()) {
      assert.match(tempo, /^SEARCH tracks USING COVERING INDEX idx_tracks_analysed /, `${label} ${JSON.stringify(opts)}: ${plan.join(' | ')}`);
    }
  };
  check('no ANALYZE');
  d.exec('ANALYZE');
  try {
    check('ANALYZE');
  } finally {
    d.exec('DROP TABLE IF EXISTS sqlite_stat1');
  }
});

test('a stored tempo that is not one counts as unknown', async () => {
  const d = db.getDb()!;
  d.prepare(`UPDATE tracks SET bpm = 0 WHERE id = 'house2'`).run();
  try {
    const { stats, total } = await browse();
    assert.deepEqual(filled(stats.byBpm), { ...EVERY_TEMPO, '123': 1, unknown: 2 });
    assert.equal(sum(stats.byBpm), total);
  } finally {
    d.prepare(`UPDATE tracks SET bpm = 125.5 WHERE id = 'house2'`).run();
  }
});

test('byBpm follows the filters and the search, unlike the library-wide counts beside it', async () => {
  const high = await browse({ energy: 'high' });
  assert.deepEqual(filled(high.stats.byBpm), { '123': 2, '177': 1, '180+': 2 });
  assert.equal(sum(high.stats.byBpm), high.total);
  assert.equal(high.stats.total, TAGGED, 'stats.total is still the whole library');
  assert.equal(high.stats.byMood.night, TAGGED);

  assert.deepEqual(filled((await browse({ genre: 'Ambient' })).stats.byBpm), { '60': 2, '63': 1, '<60': 1, unknown: 1 });
  assert.deepEqual(filled((await browse({ q: 'house' })).stats.byBpm), { '123': 2 }, 'plain text');
  assert.deepEqual(filled((await browse({ q: 'artist:="Low Water"', energy: 'low' })).stats.byBpm), { '60': 2, '<60': 1, unknown: 1 }, 'a query and a filter together');
  assert.deepEqual(filled((await browse({ q: 'title:nothing-matches' })).stats.byBpm), {}, 'nothing found: every bucket there, all zero');
});

test("the search's own tempo term narrows the rows but not byBpm", async () => {
  const ranged = await browse({ q: 'bpm:[120 TO 130]' });
  assert.deepEqual(ranged.rows.map((r) => r.id).sort(), ['house', 'house2']);
  assert.deepEqual(filled(ranged.stats.byBpm), EVERY_TEMPO, 'the histogram still shows where every tempo falls');

  // What the desktop sends: the typed search, then the range (filters.ts withTempo).
  for (const q of ['artist:="Club Unit" bpm:>=170', 'bpm:>=170 artist:="Club Unit"', '(artist:="Club Unit" bpm:>=170)', 'artist:="Club Unit" AND bpm:=124']) {
    const out = await browse({ q });
    assert.equal(out.queryError, null, q);
    assert.deepEqual(filled(out.stats.byBpm), { '123': 2, '177': 1, '180+': 2 }, `${q}: every Club Unit tempo`);
    assert.ok(out.total < sum(out.stats.byBpm), `${q}: fewer rows than the histogram counts`);
  }
  const withFilter = await browse({ q: 'bpm:<=100', energy: 'low' });
  assert.deepEqual(withFilter.rows.map((r) => r.id).sort(), ['edge', 'sixty', 'slow']);
  assert.deepEqual(filled(withFilter.stats.byBpm), { '60': 2, '<60': 1, unknown: 1 }, 'the filter still applies, and the unmeasured track is counted');
});

test('a tempo term under OR or NOT stays: the query has no reading without it', async () => {
  const either = await browse({ q: 'bpm:>=180 OR title:sixty' });
  assert.deepEqual(either.rows.map((r) => r.id).sort(), ['fast', 'faster', 'sixty']);
  assert.deepEqual(filled(either.stats.byBpm), { '60': 1, '180+': 2 });

  const not = await browse({ q: '-bpm:>=100' });
  assert.deepEqual(filled(not.stats.byBpm), { '60': 2, '63': 1, '<60': 1, unknown: 1 });
  assert.equal(sum(not.stats.byBpm), not.total);

  // Required at the top, with an OR group beside it: only the top term goes.
  const mixed = await browse({ q: '(title:house OR title:lane) bpm:<=130' });
  assert.deepEqual(mixed.rows.map((r) => r.id).sort(), ['house', 'house2']);
  assert.deepEqual(filled(mixed.stats.byBpm), { '123': 2, '180+': 2 });
});

test('text that is not a query is counted as the plain text it ran as', async () => {
  const out = await browse({ q: 'Club/Unit' });
  assert.ok(out.queryError, 'searched as written');
  assert.equal(sum(out.stats.byBpm), out.total);
});
