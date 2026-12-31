// The operator Library's Mixes list (routes/library/mixes.ts over
// music/library-mixes.ts): what plays well after a track, ranked by the
// station's own tempo and key score (mix.mixCompat) cut into five fits
// (music/mix-fit.ts). Pins the rule, that it is still the score the pick paths
// read, what the list leaves out, and that the candidate read never visits a
// wide row (#1937).
//
// Run: npm test -- library-mixes

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-library-mixes-'));
process.env.STATE_DIR = dir;
process.env.ADMIN_USER = 'mixes-admin';
process.env.ADMIN_PASS = 'mixes-pass';

const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
const blocklist = await import('../src/music/blocklist.js');
await blocklist.load();
const held = await import('../src/music/held-rows.js');
const likes = await import('../src/broadcast/likes.js');
const mix = await import('../src/music/mix.js');
const { FIT_FLOORS, CLOSE_ENOUGH_FIT, byFit, fitOf, isCloseEnough, mixMissing, mixScorer, tempoWindows, whyOf } = await import('../src/music/mix-fit.js');
const { router } = await import('../src/routes/library/mixes.js');

// One pair's fit and reason, as the Mixes list (library-mixes.ts) answers them.
type Analysis = Parameters<typeof mixScorer>[0];
function mixFit(cur: Analysis, next: Analysis) {
  const score = mixScorer(cur)?.(next.bpm, mix.seamKeys(cur, next).to) ?? null;
  return score && { ...score, why: whyOf(score) };
}

type MixesAnswer = import('../src/music/library-mixes.js').MixesAnswer;
type MixRow = import('../src/music/library-mixes.js').MixRow;
type Failure = { error: string };

const d = db.requireDb();

// ── The rule ────────────────────────────────────────────────────────────────

const WHEEL = [...Array(12).keys()].flatMap(i => [`${i + 1}A`, `${i + 1}B`]);

test('keyCompat scores the same key, one step and nothing else, for every pair on the wheel', () => {
  for (const a of WHEEL) for (const b of WHEEL) {
    const na = parseInt(a, 10), nb = parseInt(b, 10);
    const sameLetter = a.at(-1) === b.at(-1);
    const round = Math.min(Math.abs(na - nb), 12 - Math.abs(na - nb));
    const expected = round === 0 && sameLetter ? 1
      : (round === 0 && !sameLetter) || (round === 1 && sameLetter) ? 0.8
        : 0;
    assert.equal(mix.keyCompat(a, b), expected, `${a} → ${b}`);
    assert.equal(mix.camelotSteps(a, b), round + (sameLetter ? 0 : 1), `${a} → ${b} steps`);
  }
  assert.equal(mix.camelotSteps('12A', '1A'), 1, 'the wheel wraps');
  assert.equal(mix.camelotSteps('8a', ' 8B '), 1, 'read as parseCamelot reads it');
  assert.equal(mix.camelotSteps('F#m', '8A'), null, 'a note name is not a Camelot code');
  assert.equal(mix.keyCompat('F#m', '8A'), 0);
  assert.equal(mix.keyCompat(null, '8A'), 0);
});

test('bpmCompat keeps its tiers, counting half and double time', () => {
  assert.equal(mix.bpmCompat(120, 120), 1);
  assert.equal(mix.bpmCompat(120, 123.5), 1, '2.9 %');
  assert.equal(mix.bpmCompat(120, 123.7), 0.6, 'past the 3 % line');
  assert.equal(mix.bpmCompat(120, 127), 0.6, '5.8 %');
  assert.equal(mix.bpmCompat(120, 127.3), 0.3, 'past the 6 % line');
  assert.equal(mix.bpmCompat(120, 134), 0.3, '11.7 %');
  assert.equal(mix.bpmCompat(120, 134.5), 0, 'past the 12 % line: unrelated');
  assert.equal(mix.bpmCompat(120, 61), 1, 'half-time: plays as 122');
  assert.equal(mix.bpmCompat(120, 242), 1, 'double-time: plays as 121');
  for (const [a, b] of [[null, 120], [120, null], [0, 120], [120, 0], [-1, 120], [NaN, 120]] as Array<[number | null, number | null]>) {
    assert.equal(mix.bpmCompat(a, b), 0, `${a} / ${b}`);
    assert.equal(mix.tempoMatch(a, b), null);
  }
  assert.deepEqual(mix.tempoMatch(122, 61), { factor: 2, playsAs: 122, share: 0 });
  assert.deepEqual(mix.tempoMatch(122, 244), { factor: 0.5, playsAs: 122, share: 0 });
  assert.equal(mix.tempoMatch(122, 124)?.factor, 1);
});

test('the fit is mixCompat in five bands, with every floor clear of a score', () => {
  const tempos = [1, 0.6, 0.3, 0];
  const keys = [1, 0.8, 0];
  const scores = tempos.flatMap(t => keys.map(k => 0.6 * t + 0.4 * k));
  assert.equal(new Set(scores.map(s => s.toFixed(2))).size, 12, 'twelve scores exist');
  for (const s of scores) for (const [, floor] of FIT_FLOORS) {
    assert.ok(Math.abs(s - floor) > 0.02, `floor ${floor} is not a score (${s})`);
  }
  const fitAt = (t: number, k: number) => fitOf(0.6 * t + 0.4 * k);
  assert.equal(fitAt(1, 1), 5, 'locked tempo, same key');
  assert.equal(fitAt(1, 0.8), 4, 'locked tempo, one step');
  assert.equal(fitAt(0.6, 1), 3, 'near tempo, same key');
  assert.equal(fitAt(0.6, 0.8), 3, 'near tempo, one step');
  assert.equal(fitAt(1, 0), 2, 'locked tempo, unrelated key');
  assert.equal(fitAt(0.3, 1), 2, 'loose tempo, same key');
  assert.equal(fitAt(0.3, 0.8), 2, 'loose tempo, one step');
  assert.equal(fitAt(0, 1), 1, 'unrelated tempo, same key');
  assert.equal(fitAt(0.6, 0), 1, 'near tempo, unrelated key');
  assert.equal(fitAt(0, 0.8), 1);
  assert.equal(fitAt(0.3, 0), 1);
  assert.equal(fitAt(0, 0), 1);
  assert.equal(CLOSE_ENOUGH_FIT, 3);
  assert.deepEqual(([1, 2, 3, 4, 5] as const).map(isCloseEnough), [false, false, true, true, true]);
});

test('a fit is the pick paths\' own score for the pair, and never rises as the pair drifts', () => {
  const cur = { bpm: 122, key: '8A' };
  for (const key of WHEEL) {
    let last = 5;
    for (let bpm = 122; bpm <= 140; bpm += 0.5) {
      const f = mixFit(cur, { bpm, key });
      assert.ok(f);
      assert.equal(f.fit, fitOf(mix.mixCompat(cur, { bpm, key })), `${bpm} ${key}`);
      assert.ok(f.fit <= last, `${bpm} ${key}: a wider tempo gap never fits better`);
      last = f.fit;
    }
  }
  // The score is built from mixCompat's parts, one key parse per distinct key:
  // it must still be mixCompat's answer, at every tempo and for either seam key.
  for (const from of WHEEL) for (const to of WHEEL) for (let bpm = 40; bpm <= 300; bpm += 3.7) {
    const out = { bpm: 122, key: '1A', keyEnd: from };
    const inn = { bpm, key: '1B', keyStart: to };
    const f = mixFit(out, inn);
    assert.ok(f);
    assert.equal(f.compat, Math.round(mix.mixCompat(out, inn) * 100) / 100, `${from} → ${to} at ${bpm}`);
    assert.equal(f.fit, fitOf(mix.mixCompat(out, inn)));
    assert.equal(f.keySteps, mix.camelotSteps(from, to));
  }
  for (const bpm of [122, 125, 128, 134]) {
    const fits = [0, 1, 2, 3].map(steps => mixFit(cur, { bpm, key: `${8 + steps}A` })!.fit);
    assert.deepEqual(fits, [...fits].sort((a, b) => b - a), `${bpm}: a wider key gap never fits better`);
  }
});

test('the reason names the tempo as it plays and the two keys', () => {
  const cur = { bpm: 122, key: '8A' };
  const why = (bpm: number, key: string) => mixFit(cur, { bpm, key })?.why;
  assert.equal(why(122, '8A'), 'same tempo · same key');
  assert.equal(why(124, '9A'), '+2 BPM · 8A to 9A');
  assert.equal(why(119, '7A'), '−3 BPM · 8A to 7A');
  assert.equal(why(122, '8B'), 'same tempo · 8A to 8B, relative major');
  assert.equal(mixFit({ bpm: 122, key: '8B' }, { bpm: 122, key: '8A' })?.why, 'same tempo · 8B to 8A, relative minor');
  assert.equal(why(61, '8A'), 'half-time, plays as 122 · same key');
  assert.equal(why(244, '9A'), 'double-time, plays as 122 · 8A to 9A');

  assert.deepEqual(mixFit(cur, { bpm: 124.4, key: '9A' }), {
    fit: 4, compat: 0.92, deltaBpm: 2.4, factor: 1, playsAs: 124.4, tempoShare: 2.4000000000000057 / 122,
    keySteps: 1, keyFrom: '8A', keyTo: '9A', why: '+2 BPM · 8A to 9A',
  });
  assert.equal(mixFit(cur, { bpm: 60, key: '8A' })?.deltaBpm, -2, 'half-time: 60 plays as 120');
  assert.equal(mixFit(cur, { bpm: 60, key: '8A' })?.factor, 2);
});

test('the pair compared is the seam: the key one track ends in, the key the next opens in', () => {
  const f = mixFit({ bpm: 122, key: '8A', keyEnd: '9A' }, { bpm: 122, key: '2A', keyStart: '9A' });
  assert.equal(f?.keySteps, 0);
  assert.equal(f?.fit, 5);
  assert.deepEqual(mix.seamKeys({ bpm: 1, key: '8A', keyEnd: '9A' }, { bpm: 1, key: '2A' }), { from: '9A', to: '2A' });
});

test('a track with no tempo or no Camelot key cannot be ranked', () => {
  assert.deepEqual(mixMissing({ bpm: 122, key: '8A' }), []);
  assert.deepEqual(mixMissing({ bpm: null, key: '8A' }), ['bpm']);
  assert.deepEqual(mixMissing({ bpm: 0, key: '8A' }), ['bpm']);
  assert.deepEqual(mixMissing({ bpm: 122, key: null }), ['key']);
  assert.deepEqual(mixMissing({ bpm: 122, key: 'F#m' }), ['key'], 'a note name is not a key the station mixes on');
  assert.deepEqual(mixMissing({ bpm: null, key: null }), ['bpm', 'key']);
  assert.equal(mixFit({ bpm: 122, key: '8A' }, { bpm: null, key: '8A' }), null);
  assert.equal(mixFit({ bpm: 122, key: '8A' }, { bpm: 122, key: 'Am' }), null);
  assert.equal(mixFit({ bpm: null, key: '8A' }, { bpm: 122, key: '8A' }), null);
});

test('the tempo windows hold every tempo bpmCompat relates, and little else', () => {
  const windows = tempoWindows(122);
  const inside = (bpm: number) => windows.some(w => bpm >= w.min && bpm <= w.max);
  for (let bpm = 20; bpm <= 400; bpm += 0.25) {
    if (mix.bpmCompat(122, bpm) > 0) assert.ok(inside(bpm), `${bpm} is related and inside`);
    else if (inside(bpm)) assert.ok(Math.abs(mix.tempoMatch(122, bpm)!.share - 0.12) < 1e-9, `${bpm} is only on an edge`);
  }
  const sorted = [...windows].sort((a, b) => a.min - b.min);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].min > sorted[i - 1].max, 'no overlap: a track is read once');
});

test('best first: the fit, then the score, the nearer tempo, the nearer key', () => {
  const cur = { bpm: 122, key: '8A' };
  const of = (bpm: number, key: string) => mixFit(cur, { bpm, key })!;
  const ranked = [of(134, '3B'), of(127, '8A'), of(124, '9A'), of(122, '8A'), of(123, '2A'), of(116, '7A'), of(121, '8B')].sort(byFit);
  assert.deepEqual(ranked.map(r => r.why), [
    'same tempo · same key',
    '−1 BPM · 8A to 8B, relative major',
    '+2 BPM · 8A to 9A',
    '+5 BPM · same key',
    '−6 BPM · 8A to 7A',
    '+1 BPM · 8A to 2A',
    '+12 BPM · 8A to 3B',
  ]);
});

// ── The library ─────────────────────────────────────────────────────────────

function track(id: string, o: Record<string, unknown> = {}) {
  const r: Record<string, unknown> = { id, title: id, artist: 'Act', album: 'Record', moods: ['warm'], genres: ['house'], ...o };
  for (const k of ['genres', 'moods', 'key_ranges_json']) if (Array.isArray(r[k])) r[k] = JSON.stringify(r[k]);
  const keys = Object.keys(r);
  d.prepare(`INSERT INTO tracks (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => r[k]));
}
const at = (bpm: number | null, musical_key: string | null, o: Record<string, unknown> = {}) => ({ bpm, musical_key, ...o });

track('target', at(122, '8A', { title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity', duration_sec: 468 }));
// Fit 5.
track('a-same', at(122, '8A'));
track('d-half', at(61, '8A'));
// No walk has tagged it yet: it can air, so it can be suggested.
track('u-untagged', at(122, '8A', { moods: null }));
// Fit 4.
track('b-adj', at(124, '9A'));
track('c-rel', at(121, '8B'));
track('e-double', at(244, '7A'));
// Fit 3.
track('f-near', at(127, '8A'));
track('g-near-adj', at(116, '7A'));
// Fit 2.
track('h-locked-far', at(123, '2A'));
track('i-loose', at(133, '8A'));
track('j-loose-adj', at(110, '9A'));
// Fit 1.
track('k-near-far', at(126, '3A'));
track('l-loose-far', at(134, '3B'));
// Never listed: an unrelated tempo (as written, halved and doubled), nothing
// measured, a key that is not a Camelot code.
track('m-fast', at(150, '8A'));
track('m-slow', at(90, '8A'));
track('n-no-key', at(122, null));
track('n-note-name', at(122, 'Am'));
track('n-no-bpm', at(null, '8A'));
track('n-zero-bpm', at(0, '8A'));
// Never listed: what a pick may not be offered.
track('x-blocked', at(122, '8A', { title: 'Blocked One' }));
track('x-ruled', at(122, '8A', { genres: ['christmas'] }));
track('x-held', at(122, '8A'));
// The station's own hourly mixdown, indexed by an old tagger (#273).
track('x-archive', at(122, '8A', { title: '14-00', artist: null, album: null }));
// Targets of their own.
track('t-no-bpm', at(null, '8A'));
track('t-note-name', at(128, 'F#m'));
track('t-nothing', at(null, null, { moods: null }));
// 30 s long, so its key ranges reach its end: it is in A minor (8A) overall
// and ends in E minor (9A).
track('t-ends-9a', at(122, '8A', {
  duration_sec: 30,
  key_ranges_json: [{ startMs: 0, endMs: 20000, tonic: 'A', mode: 'minor' }, { startMs: 20000, endMs: 30000, tonic: 'E', mode: 'minor' }],
}));
// Far from everything above.
track('z-alone', at(40, '5B'));

const app = express();
app.use(router);
const { server, url: base } = await listen(app);
server.unref();
after(async () => { db.close(); await removeTempDir(dir); });

const auth = { Authorization: `Basic ${Buffer.from('mixes-admin:mixes-pass').toString('base64')}` };
async function get<T = MixesAnswer>(path: string, status = 200): Promise<T> {
  const r = await fetch(`${base}${path}`, { headers: auth });
  assert.equal(r.status, status, path);
  return await r.json() as T;
}
const ids = (rows: Array<{ id: string }>) => rows.map(r => r.id);
/** The row with this id, which the answer must hold. */
function rowOf(a: MixesAnswer, id: string): MixRow {
  const row = a.rows.find(r => r.id === id);
  assert.ok(row, `${id} is listed`);
  return row;
}

// The rows a test is about: the other tests' targets and the x- rows are
// candidates too wherever they are measured, and have tests of their own.
const listed = (rows: Array<{ id: string }>) => ids(rows).filter(id => !/^[tx]-/.test(id));

beforeEach(async () => {
  for (const e of blocklist.list()) await blocklist.remove(e.type, e.id);
  for (const r of blocklist.listRules()) await blocklist.removeRule(r.id);
  held.recordHeldRows([]);
});

// ── The route ───────────────────────────────────────────────────────────────

test('admin only, and it needs a target the library holds', async () => {
  assert.equal((await fetch(`${base}/library/mixes?after=target`)).status, 401);
  assert.match((await get<Failure>('/library/mixes', 400)).error, /after is required/);
  assert.match((await get<Failure>('/library/mixes?after=', 400)).error, /after is required/);
  assert.deepEqual(await get<Failure>('/library/mixes?after=nope', 404), { error: 'this track is not in the library' });
});

test('ranks the library against the target, best first, with the reason on each row', async () => {
  const a = await get('/library/mixes?after=target&limit=200');
  assert.equal(a.analysed, true);
  assert.deepEqual(a.missing, []);
  assert.deepEqual(a.against, { bpm: 122, key: '8A' });
  assert.equal(a.target.id, 'target');
  assert.equal(a.target.title, 'Open Eye Signal');
  assert.equal(a.target.blockedBy, null);

  assert.deepEqual(listed(a.rows), [
    'a-same', 'd-half', 'u-untagged',
    'e-double', 'c-rel', 'b-adj',
    'f-near', 'g-near-adj',
    'h-locked-far', 'i-loose', 'j-loose-adj',
    'k-near-far', 'l-loose-far',
  ]);
  const fits = (list: string[]) => list.map(id => rowOf(a, id).fit);
  assert.deepEqual(fits(['a-same', 'd-half', 'u-untagged']), [5, 5, 5]);
  assert.deepEqual(fits(['e-double', 'c-rel', 'b-adj']), [4, 4, 4]);
  assert.deepEqual(fits(['f-near', 'g-near-adj']), [3, 3]);
  assert.deepEqual(fits(['h-locked-far', 'i-loose', 'j-loose-adj']), [2, 2, 2]);
  assert.deepEqual(fits(['k-near-far', 'l-loose-far']), [1, 1]);

  const pick = (id: string) => {
    const { fit, closeEnough, compat, deltaBpm, factor, keySteps, why } = rowOf(a, id);
    return { fit, closeEnough, compat, deltaBpm, factor, keySteps, why };
  };
  assert.deepEqual(pick('a-same'), { fit: 5, closeEnough: true, compat: 1, deltaBpm: 0, factor: 1, keySteps: 0, why: 'same tempo · same key' });
  assert.deepEqual(pick('d-half'), { fit: 5, closeEnough: true, compat: 1, deltaBpm: 0, factor: 2, keySteps: 0, why: 'half-time, plays as 122 · same key' });
  assert.deepEqual(pick('e-double'), { fit: 4, closeEnough: true, compat: 0.92, deltaBpm: 0, factor: 0.5, keySteps: 1, why: 'double-time, plays as 122 · 8A to 7A' });
  assert.deepEqual(pick('b-adj'), { fit: 4, closeEnough: true, compat: 0.92, deltaBpm: 2, factor: 1, keySteps: 1, why: '+2 BPM · 8A to 9A' });
  assert.deepEqual(pick('c-rel'), { fit: 4, closeEnough: true, compat: 0.92, deltaBpm: -1, factor: 1, keySteps: 1, why: '−1 BPM · 8A to 8B, relative major' });
  assert.deepEqual(pick('g-near-adj'), { fit: 3, closeEnough: true, compat: 0.68, deltaBpm: -6, factor: 1, keySteps: 1, why: '−6 BPM · 8A to 7A' });
  assert.deepEqual(pick('h-locked-far'), { fit: 2, closeEnough: false, compat: 0.6, deltaBpm: 1, factor: 1, keySteps: 6, why: '+1 BPM · 8A to 2A' });
  assert.deepEqual(pick('l-loose-far'), { fit: 1, closeEnough: false, compat: 0.18, deltaBpm: 12, factor: 1, keySteps: 6, why: '+12 BPM · 8A to 3B' });
});

test('each row is the Library\'s own row, so it reads as it does in Browse', async () => {
  const browse = library.filter({ q: 'b-adj', limit: 5 }).rows.find(r => r.id === 'b-adj');
  assert.ok(browse);
  const row = rowOf(await get('/library/mixes?after=target&limit=200'), 'b-adj');
  // likeCount and likedByOperator are stamped by the route, as Browse's are.
  const added = ['blockedBy', 'closeEnough', 'compat', 'deltaBpm', 'factor', 'fit', 'keySteps', 'likeCount', 'likedByOperator', 'why'];
  assert.deepEqual(Object.keys(row).filter(k => !(k in browse)).sort(), added);
  const rest = Object.fromEntries(Object.entries(row).filter(([k]) => !added.includes(k)));
  assert.deepEqual(rest, JSON.parse(JSON.stringify(browse)));
  assert.equal(row.blockedBy, null, 'the field is always there, as on every Library row');
});

test('leaves out the target, an unrelated tempo and anything unmeasured', async () => {
  const { rows } = await get('/library/mixes?after=target&limit=200');
  const got = new Set(ids(rows));
  for (const id of ['target', 'm-fast', 'm-slow', 'n-no-key', 'n-note-name', 'n-no-bpm', 'n-zero-bpm', 't-note-name', 't-nothing', 'z-alone']) {
    assert.ok(!got.has(id), `${id} is not listed`);
  }
});

test('leaves out what a pick may not be offered: never-play, held, the station archive', async () => {
  const before = new Set(ids((await get('/library/mixes?after=target&limit=200')).rows));
  for (const id of ['x-blocked', 'x-ruled', 'x-held']) assert.ok(before.has(id), `${id} is listed until something keeps it off`);
  assert.ok(!before.has('x-archive'), 'the archive never is');

  await blocklist.add({ type: 'track', id: 'x-blocked', name: 'Blocked One' });
  await blocklist.addRule({ field: 'genre', values: ['christmas'], label: 'No carols' });
  held.recordHeldRows(['x-held']);
  const a = await get('/library/mixes?after=target&limit=200');
  const got = new Set(ids(a.rows));
  for (const id of ['x-blocked', 'x-ruled', 'x-held', 'x-archive']) assert.ok(!got.has(id), `${id} is left out`);
  assert.ok(got.has('a-same'));
  assert.ok(a.rows.every((r) => r.blockedBy === null));
});

test('a never-play target still ranks, badged', async () => {
  await blocklist.add({ type: 'track', id: 'target', name: 'Open Eye Signal' });
  const a = await get('/library/mixes?after=target');
  assert.equal(a.target.blockedBy?.kind, 'entry');
  assert.equal(a.analysed, true);
  assert.equal(a.rows[0].id, 'a-same');
});

test('a page is filled past the rows the never-play list takes out of its top', async () => {
  // Every fit-5 row, which is more than the page asked for.
  for (const id of ['a-same', 'd-half', 't-ends-9a', 'u-untagged', 'x-blocked', 'x-ruled', 'x-held']) await blocklist.add({ type: 'track', id });
  const { rows } = await get('/library/mixes?after=target&limit=2');
  assert.deepEqual(ids(rows), ['e-double', 'c-rel'], 'the best two that can air');
});

test('limit: 40 by default, the browse page\'s most at most, never less than one', async () => {
  for (let i = 0; i < 230; i++) track(`fill-${String(i).padStart(3, '0')}`, at(122 + (i % 7) * 0.1, '8A'));
  try {
    assert.equal((await get('/library/mixes?after=target')).rows.length, 40);
    assert.equal((await get('/library/mixes?after=target&limit=7')).rows.length, 7);
    assert.equal((await get('/library/mixes?after=target&limit=5000')).rows.length, 200);
    assert.equal((await get('/library/mixes?after=target&limit=0')).rows.length, 1);
    assert.equal((await get('/library/mixes?after=target&limit=-3')).rows.length, 1);
    assert.equal((await get('/library/mixes?after=target&limit=abc')).rows.length, 40);
    const page = (await get('/library/mixes?after=target&limit=200')).rows;
    assert.ok(page.every((r, i) => i === 0 || r.fit <= page[i - 1].fit), 'best first across the page');
    assert.deepEqual(ids((await get('/library/mixes?after=target&limit=7')).rows), ids(page).slice(0, 7), 'a shorter page is the head of a longer one');
  } finally {
    d.exec(`DELETE FROM tracks WHERE id LIKE 'fill-%'`);
  }
});

test('says so when the target is unanalysed, and which measurement is missing', async () => {
  const noBpm = await get('/library/mixes?after=t-no-bpm');
  assert.deepEqual(
    { analysed: noBpm.analysed, missing: noBpm.missing, against: noBpm.against, rows: noBpm.rows },
    { analysed: false, missing: ['bpm'], against: null, rows: [] },
  );
  assert.equal(noBpm.target.id, 't-no-bpm');
  assert.equal(noBpm.target.musicalKey, '8A');

  const noteName = await get('/library/mixes?after=t-note-name');
  assert.deepEqual([noteName.analysed, noteName.missing], [false, ['key']], 'a key that is not a Camelot code is no key to mix on');
  assert.equal(noteName.target.musicalKey, 'F#m', 'the row still shows what is stored');

  const nothing = await get('/library/mixes?after=t-nothing');
  assert.deepEqual([nothing.analysed, nothing.missing, nothing.rows], [false, ['bpm', 'key'], []]);
});

test('the target is mixed out of the key it ends in', async () => {
  const a = await get('/library/mixes?after=t-ends-9a&limit=200');
  assert.equal(a.target.musicalKey, '8A', 'its row shows the key of the whole track');
  assert.deepEqual(a.against, { bpm: 122, key: '9A' }, 'and it is ranked from the key it ends in');
  assert.deepEqual([rowOf(a, 'b-adj').fit, rowOf(a, 'b-adj').why], [5, '+2 BPM · same key']);
  assert.deepEqual([rowOf(a, 'a-same').fit, rowOf(a, 'a-same').why], [4, 'same tempo · 9A to 8A']);
});

test('nothing in reach is an empty list, not an error', async () => {
  const a = await get('/library/mixes?after=z-alone');
  assert.equal(a.analysed, true);
  assert.deepEqual(a.rows, []);
});

test('one row per recording: a second copy is left out, a tied pair lists the plain edition', async () => {
  const copy = (id: string, o: Record<string, unknown>) => track(id, { artist: 'Duo', duration_sec: 200, ...o });
  // Fit 5 and tied: the bonus copy ranks first on id alone.
  copy('dup-a-bonus', at(122, '8A', { title: 'Twin', album: 'Twin (Bonus Track Version)' }));
  copy('dup-b-plain', at(122, '8A', { title: 'TWIN', artist: 'Dúo', album: 'Twin', duration_sec: 201.5 }));
  // Not tied: the reissue ranks better, so it stays.
  copy('dup-c-deluxe', at(122, '8A', { title: 'Other', album: 'Other (Deluxe)' }));
  copy('dup-d-plain', at(124, '9A', { title: 'Other', album: 'Other' }));
  // Three seconds apart: two recordings.
  copy('dup-e-short', at(122, '8A', { title: 'Edit' }));
  copy('dup-f-long', at(122, '8A', { title: 'Edit', duration_sec: 203 }));
  // Another copy of the target is never what plays after it.
  track('dup-g-target', at(122, '8A', { title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity (Expanded)', duration_sec: 469 }));
  try {
    const got = ids((await get('/library/mixes?after=target&limit=200')).rows);
    assert.ok(got.includes('dup-b-plain') && !got.includes('dup-a-bonus'), 'the plain edition of a tied pair');
    assert.ok(got.includes('dup-c-deluxe') && !got.includes('dup-d-plain'), 'the better-ranked copy');
    assert.ok(got.includes('dup-e-short') && got.includes('dup-f-long'), 'durations past the slack are two songs');
    assert.ok(!got.includes('dup-g-target'), 'no copy of the target');

    // Copies are left out before the limit: the page still fills.
    const all = got.length;
    for (const limit of [1, 3, 5, 8]) {
      const page = ids((await get(`/library/mixes?after=target&limit=${limit}`)).rows);
      assert.equal(page.length, Math.min(limit, all), `limit ${limit}`);
      assert.ok(!page.includes('dup-g-target') && !(page.includes('dup-a-bonus') && page.includes('dup-b-plain')), `limit ${limit}`);
    }
  } finally {
    d.exec(`DELETE FROM tracks WHERE id LIKE 'dup-%'`);
  }
});

test('the target and every row carry likeCount and likedByOperator', async () => {
  await likes.operatorLike({ id: 'a-same', title: 'a-same' });
  await likes.recordLike({ track: { id: 'a-same' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.1' });
  await likes.recordLike({ track: { id: 'target' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.1' });
  try {
    type Liked = { id: string; likeCount: number; likedByOperator: boolean };
    const a = await get<{ target: Liked; rows: Liked[] }>('/library/mixes?after=target&limit=200');
    assert.deepEqual([a.target.likeCount, a.target.likedByOperator], [1, false]);
    const same = a.rows.find(r => r.id === 'a-same')!;
    assert.deepEqual([same.likeCount, same.likedByOperator], [2, true]);
    assert.ok(a.rows.every(r => typeof r.likeCount === 'number' && typeof r.likedByOperator === 'boolean'));
    assert.deepEqual([a.rows.find(r => r.id === 'b-adj')!.likeCount, a.rows.find(r => r.id === 'b-adj')!.likedByOperator], [0, false]);
  } finally {
    await likes.clear();
  }
});

// ── The read ────────────────────────────────────────────────────────────────

test('the candidate read walks idx_tracks_mix_track and opens only reviewed rows', () => {
  const checkPlan = () => {
    const plan = (d.prepare(`EXPLAIN QUERY PLAN ${db.MIX_POOL_SQL}`).all(100, 140, 100, 140) as Array<{ detail: string }>)
      .map(r => r.detail).join('\n');
    assert.match(plan, /SEARCH tracks USING COVERING INDEX idx_tracks_mix_track \(<expr>>\? AND <expr><\?\)/);
    // The one read of a full row is by id, from the reviews.
    assert.match(plan, /SEARCH t USING INDEX \w+ \(id=\?\)/);
    assert.doesNotMatch(plan, /SCAN (?:t|tracks)\b/);
    assert.match(plan, /bpm_upgrade_no_beat/);
  };
  checkPlan();
  d.exec('ANALYZE');
  try {
    checkPlan();
  } finally {
    d.exec('DELETE FROM sqlite_stat1');
  }
});

test('playback and Mixes ignore unreviewed edges and honour individual evidence', () => {
  track('edge-review', at(122, '8A', { head_bpm: 145, tail_bpm: 135, track_bpm: 122 }));
  const read = () => ['head', 'tail'].map(side => library.bpmKeyFor({ id: 'edge-review' }, side as 'head' | 'tail').bpm);
  try {
    assert.deepEqual(read(), [122, 122]);
    assert.ok(db.mixPool([{ min: 121, max: 123 }]).some(([id, bpm]) => id === 'edge-review' && bpm === 122));
    const stamp = (d.prepare(`SELECT json_array(rowid,file_size,file_path,duration_sec) AS stamp FROM tracks WHERE id=?`).get('edge-review') as { stamp: string }).stamp;
    const preview = JSON.stringify({ token: 'edge-token', individual: true, state: JSON.stringify([122, 145, 135, null, null, null]) });
    d.prepare(`INSERT INTO bpm_review(track_id,stamp,original_bpm,proposed_bpm,origin,decision,chosen_bpm,preview_json)
      VALUES (?,?,122,122,'librosa','keep',122,?)`).run('edge-review', stamp, preview);
    d.prepare(`INSERT INTO bpm_listening_evidence(track_id,stamp,token,reading,category,incorrect,choice)
      VALUES (?,?,?,'head','test',0,'proposed')`).run('edge-review', stamp, 'edge-token');
    assert.deepEqual(read(), [145, 122]);
    assert.ok(db.mixPool([{ min: 144, max: 146 }]).some(([id, bpm]) => id === 'edge-review' && bpm === 145));
    assert.ok(!db.mixPool([{ min: 121, max: 123 }]).some(([id]) => id === 'edge-review'), 'a reviewed Head replaces the Track tempo, never joins it');
    d.prepare(`INSERT INTO bpm_listening_evidence(track_id,stamp,token,reading,category,incorrect,choice)
      VALUES (?,?,?,'tail','test',0,'stored')`).run('edge-review', stamp, 'edge-token');
    assert.deepEqual(read(), [145, 135]);
    d.prepare('UPDATE tracks SET head_bpm=150 WHERE id=?').run('edge-review');
    assert.deepEqual(read(), [122, 135], 'only the changed edge loses its review');
    d.prepare("UPDATE tracks SET file_size=999, track_bpm_estimate='legacy-head' WHERE id=?").run('edge-review');
    assert.deepEqual(read(), [122, 122], 'Basic Librosa survives stale edge reviews');
    assert.ok(db.mixPool([{ min: 121, max: 123 }]).some(([id]) => id === 'edge-review'));
    for (const label of ['catalogue', 'tail', 'head-raw']) {
      d.prepare('UPDATE tracks SET track_bpm_estimate=? WHERE id=?').run(label, 'edge-review');
      assert.deepEqual(read(), [122, 122], `a ${label} estimate is still the song's tempo`);
      assert.ok(db.mixPool([{ min: 121, max: 123 }]).some(([id]) => id === 'edge-review'));
    }
    d.prepare('UPDATE tracks SET bpm=NULL, track_bpm=NULL, track_bpm_estimate=NULL WHERE id=?').run('edge-review');
    assert.deepEqual(read(), [null, null]);
    assert.equal(library.bpmKeyFor({ id: 'edge-review', bpm: 96 }).bpm, 96, 'an unmeasured row uses the file tag');
    assert.equal(library.bpmKeyFor({ id: 'edge-review', bpm: 0 }).bpm, null, 'a zero tag is no tempo');
  } finally {
    d.prepare('DELETE FROM tracks WHERE id=?').run('edge-review');
  }
});

test('without the index the answer is the same', async () => {
  const withIndex = ids((await get('/library/mixes?after=target&limit=200')).rows);
  d.exec('DROP INDEX idx_tracks_mix_track');
  try {
    assert.deepEqual(ids((await get('/library/mixes?after=target&limit=200')).rows), withIndex);
  } finally {
    db.ensureStatsIndexes();
  }
  const names = (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tracks_mix_track'`).all() as Array<{ name: string }>);
  assert.equal(names.length, 1, 'the next open builds it again');
});

test('an open drops the retired bpm-only idx_tracks_mix', () => {
  d.exec('CREATE INDEX IF NOT EXISTS idx_tracks_mix ON tracks(bpm, musical_key, id) WHERE bpm IS NOT NULL AND musical_key IS NOT NULL');
  db.ensureStatsIndexes();
  const names = (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tracks_mix'`).all() as Array<{ name: string }>);
  assert.equal(names.length, 0);
});

test('the pool read answers each measured track once, with its stored tempo and key', () => {
  const pool = db.mixPool(tempoWindows(122));
  assert.equal(new Set(pool.map(([id]) => id)).size, pool.length);
  const by = new Map(pool.map(row => [row[0], row]));
  assert.deepEqual(by.get('d-half'), ['d-half', 61, '8A']);
  assert.deepEqual(by.get('e-double'), ['e-double', 244, '7A']);
  assert.deepEqual(by.get('n-note-name'), ['n-note-name', 122, 'Am'], 'as stored: the rule reads the key');
  for (const id of ['m-fast', 'm-slow', 'n-no-key', 'n-no-bpm', 'n-zero-bpm', 'z-alone']) assert.ok(!by.has(id), id);
});
