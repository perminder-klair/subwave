import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSynapseLinks,
  layoutTracks,
  mulberry32,
  trackGenres,
  type ObsTrack,
  type RawTrack,
} from '../components/observatory/data';
import { fetchObservatory } from './observatory';

const stats = { total: 2, distinctArtists: 1, byMood: {}, byEnergy: {}, byGenre: {}, bySource: {}, withEmbedding: 0, withAudioEmbedding: 0, updatedAt: null };
const packed = (ids: string[]) => ({
  format: 'columns-v1',
  n: ids.length,
  strings: ['Rock'],
  columns: [{ key: 'id', kind: 'text' }, { key: 'genres', kind: 'dict-list' }],
  data: { id: ids, genres: ids.map(() => [0]) },
});
const history = (rev: string, plays: number[]) => ({
  rev,
  played: { at: plays.map((_, i) => i), plays, lastSec: plays.map(() => 1_700_000_000) },
  liked: { at: [1], likes: [2], operator: [1] },
  mapProjection: { running: false },
  moodVocab: ['calm'],
});

// Answers each path from its list, repeating the last, and records the asks.
function station(answers: { map: unknown[]; history: unknown[] }) {
  const asked: string[] = [];
  const next = (list: unknown[]) => (list.length > 1 ? list.shift() : list[0]);
  const fetcher = async (path: string) => {
    asked.push(path);
    const body = next(path.includes('/history') ? answers.history : answers.map);
    return body instanceof Response ? body : Response.json(body);
  };
  return { asked, fetcher };
}
const signal = new AbortController().signal;

test('the map and its history are asked for together and land as one library', async () => {
  const s = station({ map: [{ rev: 'a', packed: packed(['x', 'y']), stats }], history: [history('a', [3])] });
  const lib = await fetchObservatory(s.fetcher, 4000, signal);
  assert.deepEqual(s.asked, ['/library/observatory?shape=map&max=4000', '/library/observatory/history?max=4000']);
  assert.deepEqual(
    lib.tracks.map((t) => [t.id, t.plays, t.lastPlayedAt, t.likes, t.likedByOperator]),
    [['x', 3, 1_700_000_000_000, 0, false], ['y', 0, null, 2, true]],
  );
  assert.equal(lib.hasHistory, true);
  assert.equal(lib.toneScale.maxPlays, 3);
  assert.deepEqual(lib.moodVocab, ['calm']);
});

test('an unchanged map keeps its layout, and only a track that aired is a new object', async () => {
  const s = station({ map: [{ rev: 'a', packed: packed(['x', 'y']), stats }], history: [history('a', [3]), history('a', [4])] });
  const first = await fetchObservatory(s.fetcher, null, signal);
  const second = await fetchObservatory(s.fetcher, null, signal, first);
  assert.equal(second.centers, first.centers, 'the galaxy rebuilds its geometry on this');
  assert.equal(second.tracks[1], first.tracks[1]);
  assert.equal(second.tracks[0]!.plays, 4);
  assert.equal(second.tracks[0]!.x, first.tracks[0]!.x);

  const moved = station({ map: [{ rev: 'b', packed: packed(['x', 'y', 'z']), stats }], history: [history('b', [])] });
  const third = await fetchObservatory(moved.fetcher, null, signal, second);
  assert.equal(third.tracks.length, 3);
  assert.notEqual(third.centers, second.centers);
  assert.equal(third.tracks[0]!.plays, 0, 'no history carries over from other rows');
});

test('a history of other rows is asked for again, never applied', async () => {
  const s = station({ map: [{ rev: 'b', packed: packed(['x', 'y']), stats }], history: [history('a', [9]), history('b', [1])] });
  assert.equal((await fetchObservatory(s.fetcher, null, signal)).tracks[0]!.plays, 1);
  const never = station({ map: [{ rev: 'b', packed: packed(['x', 'y']), stats }], history: [history('a', [9])] });
  await assert.rejects(fetchObservatory(never.fetcher, null, signal), /kept changing/);
  const down = station({ map: [{ rev: 'b', packed: packed(['x', 'y']), stats }], history: [new Response('{}', { status: 500 })] });
  await assert.rejects(fetchObservatory(down.fetcher, null, signal), /failed \(500\)/);
});

test('a controller older than the split answers with rows, and its missing history read is no error', async () => {
  const s = station({
    map: [{ tracks: [{ id: 'x', genres: ['Rock'], plays: 5 }], stats, moodVocab: ['calm'], mapProjection: { running: true } }],
    history: [new Response('{}', { status: 404 })],
  });
  const lib = await fetchObservatory(s.fetcher, null, signal);
  assert.equal(lib.tracks[0]!.plays, 5);
  assert.equal(lib.hasHistory, true);
  assert.equal(lib.mapProjection!.running, true);
});

// The nearest neighbour each link was drawn to before the cells became numbers.
function linksByString(tracks: ObsTrack[]): [number, number][] {
  const genres = (t: ObsTrack) => (trackGenres(t).length ? trackGenres(t) : ['—']);
  const cell = (v: number) => Math.floor(v / 64);
  const grid = new Map<string, number[]>();
  tracks.forEach((t, i) => {
    for (const g of genres(t)) {
      const key = `${g}|${cell(t.x)}|${cell(t.y)}`;
      grid.set(key, [...(grid.get(key) ?? []), i]);
    }
  });
  const pairs = new Map<string, [number, number]>();
  tracks.forEach((t, i) => {
    let best = -1;
    let bd = Infinity;
    let budget = 96;
    const checked = genres(t).length > 1 ? new Set<number>() : null;
    probe: for (const g of genres(t)) {
      for (const [dx, dy] of [[0, 0], [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]]) {
        for (const j of grid.get(`${g}|${cell(t.x) + dx!}|${cell(t.y) + dy!}`) ?? []) {
          if (j === i || checked?.has(j)) continue;
          checked?.add(j);
          const d = (t.x - tracks[j]!.x) ** 2 + (t.y - tracks[j]!.y) ** 2;
          if (d < bd) [bd, best] = [d, j];
          if (--budget <= 0) break probe;
        }
      }
    }
    if (best >= 0) {
      const pair: [number, number] = [Math.min(i, best), Math.max(i, best)];
      if (!pairs.has(pair.join())) pairs.set(pair.join(), pair);
    }
  });
  return [...pairs.values()];
}

test('the star links are the ones the string-keyed grid drew', () => {
  const rng = mulberry32(7);
  for (const mapped of [true, false]) {
    const raw = Array.from({ length: 1500 }, (_, i) => ({
      id: `t${i}`,
      genres: Array.from({ length: Math.floor(rng() * 4) }, () => `G${Math.floor(rng() * 6)}`),
      ...(mapped ? { mapX: rng() ** 2, mapY: rng() } : {}),
    })) as unknown as RawTrack[];
    const { tracks, soundMap } = layoutTracks(raw);
    assert.equal(soundMap, mapped);
    const links = buildSynapseLinks(tracks);
    assert.ok(links.length > 500);
    assert.deepEqual(links, linksByString(tracks));
  }
});
