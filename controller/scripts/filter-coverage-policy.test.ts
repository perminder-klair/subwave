// The rule behind #2701: which tracks coverage is judged on, how much is enough,
// and what the editor says when a filter stands down. The readers are driven end
// to end in filter-coverage-paths.test.ts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MIN_FILTER_COVERAGE_SHARE, MIN_FILTER_COVERAGE_TRACKS, coverageNeeded, hasFilterCoverage, judgedOnPlaylist,
  judgeFilterCoverage, measureFilterCoverage, playlistCoverageRows, standDownWarnings,
} from '../src/music/filter-coverage-policy.js';

type Row = { id: string; genre: string; genres: string[]; year: number; originalYear: null; yearUntrusted: boolean; moods: string[]; audioMoods: string[]; energy: string | null; vocalRanges: Array<{ startMs: number; endMs: number }> | null };
const row = (i: number, extra: Partial<Row> = {}): Row => ({
  id: `t${i}`, genre: 'Jazz', genres: ['Jazz'], year: 1994, originalYear: null, yearUntrusted: false,
  moods: [], audioMoods: [], energy: null, vocalRanges: null, ...extra,
});
const SHOW = { moods: ['calm'], energies: ['low'], vocals: 'instrumental' };
const JAZZ_90S = { genres: ['Jazz'], eras: [{ fromYear: 1990, toYear: 1999 }] };

test('only tracks passing the show\'s genre and era are judged', () => {
  const rows = [
    row(0), row(1, { moods: ['calm'] }),
    row(2, { genre: 'Rock', genres: ['Rock'], moods: ['calm'], energy: 'low', vocalRanges: [] }),
    row(3, { year: 2015, moods: ['calm'], energy: 'low', vocalRanges: [] }),
  ];
  assert.deepEqual(measureFilterCoverage(rows, JAZZ_90S), { total: 2, mood: 1, energy: 0, vocal: 0 });
  assert.deepEqual(measureFilterCoverage(rows, {}), { total: 4, mood: 3, energy: 2, vocal: 2 }, 'no genre or era: the library');
});

test('each facet counts what its filter reads', () => {
  const rows = [row(0, { audioMoods: ['calm'] }), row(1, { energy: 'high' }), row(2, { vocalRanges: [] }), row(3)];
  assert.deepEqual(measureFilterCoverage(rows, {}), { total: 4, mood: 1, energy: 1, vocal: 1 });
});

test('the filter applies from the minimum share, on a 427-track show', () => {
  const at = (tagged: number) => judgeFilterCoverage(
    SHOW, Array.from({ length: 427 }, (_, i) => row(i, i < tagged ? { moods: ['calm'] } : {})), JAZZ_90S,
  ).enforced.moods.length > 0;
  assert.equal(MIN_FILTER_COVERAGE_SHARE, 0.1);
  assert.equal(at(0), false);
  assert.equal(at(1), false);
  assert.equal(at(21), false, '5%');
  assert.equal(at(42), false);
  assert.equal(at(43), true, '10%');
  assert.equal(at(107), true, '25%');
});

test('the filter applies at 10% or 100 tracks, whichever is fewer', () => {
  assert.equal(MIN_FILTER_COVERAGE_TRACKS, 100);
  const on = (mood: number, total: number) => hasFilterCoverage({ total, mood, energy: 0, vocal: 0 }, 'mood');
  // Over 1,000 the count decides.
  assert.deepEqual([on(99, 1001), on(100, 1001)], [false, true]);
  assert.deepEqual([on(99, 26_210), on(100, 26_210)], [false, true]);
  assert.equal(on(2000, 50_000), true, '4% of a big library is plenty');
  assert.equal(on(3, 26_210), false, 'the reported station');
  // At and under 1,000 the share does.
  assert.deepEqual([on(99, 1000), on(100, 1000)], [false, true]);
  assert.deepEqual([on(4, 50), on(5, 50)], [false, true]);
  assert.deepEqual([on(5, 51), on(6, 51)], [false, true], 'just under 10% is under');
  assert.deepEqual([on(0, 1), on(1, 1)], [false, true]);
});

test('the tracks needed never drift by one on a float product', () => {
  for (let total = 1; total <= 2000; total++) {
    assert.equal(coverageNeeded(total), Math.min(100, Math.floor((total + 9) / 10)), String(total));
  }
});

test('only a strict playlist that resolved is what coverage is judged on', () => {
  assert.equal(judgedOnPlaylist({ playlistStrict: true }, [row(0)]), true);
  assert.equal(judgedOnPlaylist({ playlistStrict: false }, [row(0)]), false);
  assert.equal(judgedOnPlaylist({ playlistStrict: true }, []), false);
  assert.equal(judgedOnPlaylist({ playlistStrict: true }, null), false);
});

test('a playlist is judged on its library rows, not on the raw children', () => {
  const raw = [0, 1, 2].map(i => ({ id: `t${i}`, genre: 'Jazz', year: 1994, moods: [] }));
  const tagged = { moods: ['calm'], energy: 'low', vocalRanges: [] };
  const rows = playlistCoverageRows(raw, [row(0, tagged), row(1, { audioMoods: ['calm'] }), row(9, tagged)]);
  assert.deepEqual(rows.map(r => r.id), ['t0', 't1', 't2'], 'playlist tracks only, one the library lacks included');
  assert.deepEqual(measureFilterCoverage(rows, JAZZ_90S), { total: 3, mood: 2, energy: 1, vocal: 1 });
});

test('coverage never asks whether the data matches', () => {
  const { enforced } = judgeFilterCoverage(SHOW, [row(0, { moods: ['dark'], energy: 'high', vocalRanges: [{ startMs: 0, endMs: 60_000 }] })], JAZZ_90S);
  assert.deepEqual(enforced, { moods: ['calm'], energies: ['low'], vocals: 'instrumental' });
});

test('facets stand down one by one', () => {
  const { enforced } = judgeFilterCoverage(SHOW, [row(0, { moods: ['calm'] })], JAZZ_90S);
  assert.deepEqual(enforced, { moods: ['calm'], energies: [], vocals: '' });
});

test('nothing passing genre and era stands every filter down', () => {
  const { coverage, enforced } = judgeFilterCoverage(SHOW, [], JAZZ_90S);
  assert.equal(hasFilterCoverage(coverage!, 'mood'), false);
  assert.deepEqual(enforced, { moods: [], energies: [], vocals: '' });
  assert.match(standDownWarnings({ moods: ['calm'] }, coverage).join(), /^No track matches/);
});

test('a show with none of the three filters is never measured', () => {
  const rows = new Proxy([] as Row[], { get() { throw new Error('rows were read'); } });
  assert.equal(judgeFilterCoverage({ moods: [], energies: [], vocals: '' }, rows, JAZZ_90S).coverage, null);
});

test('the editor names the numbers, only for filters that are set and standing down', () => {
  const coverage = { total: 1427, mood: 0, energy: 1427, vocal: 3 };
  assert.deepEqual(standDownWarnings({ moods: ['calm'], energies: ['low'], vocals: 'vocal' }, coverage), [
    "0 of 1,427 tracks matching this show's genres and years have mood tags, so the mood filter is not active. It needs 100.",
    "3 of 1,427 tracks matching this show's genres and years have vocal analysis, so the vocal filter is not active. It needs 100.",
  ]);
  assert.deepEqual(standDownWarnings({ moods: ['calm'] }, { ...coverage, total: 427 }), [
    "0 of 427 tracks matching this show's genres and years have mood tags, so the mood filter is not active. It needs 43.",
  ]);
  assert.deepEqual(standDownWarnings({ moods: ['calm'] }, { ...coverage, total: 30, mood: 1 }, true), [
    "1 of 30 tracks in this show's pinned playlists matching this show's genres and years have mood tags, so the mood filter is not active. It needs 3.",
  ]);
  assert.deepEqual(standDownWarnings({}, coverage), []);
});
