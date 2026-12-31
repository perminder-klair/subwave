// The Observatory's history, packing and live reads (#observatory refresh):
// each node carries its airings, likes, era year and explicit tag; the packed
// form the map asks for decodes back to exactly the rows; a like moves the
// bulk read's ETag although it never touches library.db; the dossier carries
// the three neighbour lists and the history; and the live read names the
// latest airings.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import express from 'express';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { fingerprintOf, observatoryNodes, packNodes } from '../src/music/observatory-payload.js';
import { unpackObservatory } from '../../web/components/observatory/data.js';

test('packed nodes decode to the same rows, nulls and empty lists included', () => {
  const nodes = observatoryNodes(
    [
      {
        id: 'a', title: 'One', artist: 'Same', album: null, year: 1999, genres: ['Rock', 'Pop'], genre: 'Rock',
        durationSec: 200, moods: ['calm'], energy: 'low', source: 'llm', confidence: 0.81234, bpm: 120.456,
        musicalKey: '8A', analysisConfidence: null, loudnessLufs: -9.876, paceMean: 0.33333, vocal: 'vocal',
        mapX: 0.1234567, mapY: null, eraYear: 1987, explicit: true,
      },
      {
        id: 'b', title: null, artist: 'Same', album: 'LP', year: null, genres: [], genre: null,
        durationSec: null, moods: [], energy: null, source: null, confidence: null, bpm: null,
        musicalKey: null, analysisConfidence: null, loudnessLufs: null, paceMean: null, vocal: null,
        mapX: null, mapY: null, eraYear: null, explicit: null,
      },
    ],
    (row) => (row.id === 'a' ? { count: 3, lastPlayedAtMs: 1_700_000_000_123 } : null),
    { a: { count: 2, operator: true } },
  );
  const back = unpackObservatory(JSON.parse(JSON.stringify(packNodes(nodes))));
  assert.equal(back.length, 2);
  assert.deepEqual(back[1], { ...nodes[1], plays: 0, lastPlayedAt: null, likes: 0, likedByOperator: false });
  const a = back[0]!;
  assert.deepEqual(a.genres, ['Rock', 'Pop']);
  assert.equal(a.artist, 'Same');
  assert.equal(a.album, null);
  assert.equal(a.confidence, 0.812);
  assert.equal(a.bpm, 120.46);
  assert.equal(a.mapX, 0.12346);
  assert.equal(a.eraYear, 1987);
  assert.equal(a.explicit, true);
  assert.equal(a.plays, 3);
  assert.equal(a.lastPlayedAt, 1_700_000_000_123);
  assert.equal(a.likes, 2);
  assert.equal(a.likedByOperator, true);
  // The second row's artist shares the first's dictionary entry.
  const packed = packNodes(nodes);
  assert.equal(packed.strings.filter((s) => s === 'Same').length, 1);
});

test('a fingerprint is peak-scaled to whole numbers in [-127, 127]', () => {
  assert.deepEqual(fingerprintOf([0.5, -0.125, 0]), [127, -32, 0]);
  assert.deepEqual(fingerprintOf(new Float32Array([0, 0])), [0, 0]);
  assert.equal(fingerprintOf(null), null);
  assert.equal(fingerprintOf([]), null);
});

test('the bulk, dossier and live reads carry the station history', async () => {
  const stateDir = createTempDir(join(tmpdir(), 'subwave-observatory-live-'));
  process.env.STATE_DIR = stateDir;

  const db = await import('../src/music/library-db.js');
  const library = await import('../src/music/library.js');
  const likes = await import('../src/broadcast/likes.js');
  const { router } = await import('../src/routes/library.js');
  let server: Server | null = null;

  try {
    await db.open({ embeddingDim: 768 });
    db.upsertTrackMeta('aired', {
      title: 'Aired Song', artist: 'Band', album: 'Record', year: 2011, originalYear: 1984,
      genres: ['Rock'], duration: 200, explicitStatus: 'explicit',
    });
    db.upsertTrackTags('aired', { moods: ['driving'], energy: 'high', source: 'manual', confidence: 1 });
    db.upsertTrackMeta('quiet', { title: 'Never Aired', artist: 'Band', album: 'Record', year: 2011, genres: ['Rock'], duration: 180 });
    db.upsertTrackTags('quiet', { moods: ['calm'], energy: 'low', source: 'manual', confidence: 1 });
    const now = Date.now();
    for (const ago of [3, 2, 1]) {
      db.recordPlay({
        trackId: 'aired', title: 'Aired Song', artist: 'Band', album: 'Record',
        playedAt: new Date(now - ago * 3_600_000).toISOString(), source: 'ai', requestedBy: null, showId: null, showName: null,
      });
    }

    const app = express();
    app.use(express.json());
    app.use(router);
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const rows = await fetch(`${base}/library/observatory`);
    assert.equal(rows.status, 200);
    const rowsBody = (await rows.json()) as { tracks: Array<Record<string, unknown>> };
    const aired = rowsBody.tracks.find((t) => t.id === 'aired')!;
    const quiet = rowsBody.tracks.find((t) => t.id === 'quiet')!;
    assert.equal(aired.plays, 3);
    assert.ok(Math.abs((aired.lastPlayedAt as number) - (now - 3_600_000)) < 2_000, 'last aired is the newest airing');
    assert.equal(aired.eraYear, 1984, 'the original year, never the file year');
    assert.equal(aired.explicit, true);
    assert.equal(quiet.plays, 0);
    assert.equal(quiet.lastPlayedAt, null);
    assert.equal(quiet.explicit, null);

    const cols = await fetch(`${base}/library/observatory?shape=columns`);
    const colsBody = (await cols.json()) as { packed: Parameters<typeof unpackObservatory>[0]; tracks?: unknown };
    assert.equal(colsBody.tracks, undefined, 'the packed form replaces the rows');
    const unpacked = unpackObservatory(colsBody.packed);
    assert.deepEqual(
      unpacked.map((t) => [t.id, t.plays, t.eraYear, t.explicit]),
      rowsBody.tracks.map((t) => [t.id, t.plays, t.eraYear, t.explicit]),
    );

    // A like lives outside library.db; the tag must still move.
    const tag = cols.headers.get('etag')!;
    const again = await fetch(`${base}/library/observatory?shape=columns`, { headers: { 'If-None-Match': tag } });
    assert.equal(again.status, 304, 'unchanged is a 304');
    await likes.load();
    await likes.operatorLike({ id: 'quiet', title: 'Never Aired', artist: 'Band' });
    const afterLike = await fetch(`${base}/library/observatory?shape=columns`, { headers: { 'If-None-Match': tag } });
    assert.equal(afterLike.status, 200, 'a like moves the tag');
    const liked = unpackObservatory(((await afterLike.json()) as { packed: Parameters<typeof unpackObservatory>[0] }).packed)
      .find((t) => t.id === 'quiet')!;
    assert.equal(liked.likes, 1);
    assert.equal(liked.likedByOperator, true);

    const detail = await fetch(`${base}/library/observatory/track/aired`);
    assert.equal(detail.status, 200);
    const d = (await detail.json()) as Record<string, any>;
    assert.equal(d.track.plays, 3);
    assert.equal(d.track.explicitStatus, 'explicit');
    assert.equal(d.track.blockedBy, null);
    assert.ok(Array.isArray(d.soundsLike) && Array.isArray(d.mixNext) && Array.isArray(d.mixesInto));
    assert.equal(d.textFingerprint, null, 'no vector, no fingerprint');
    assert.equal('textEmbedding' in d, false, 'the raw vectors are no longer sent');
    assert.equal(d.era.originalYear, 1984);
    assert.equal(d.era.year, 2011, 'the file year rides beside the era year it lost to');
    assert.equal(d.airings.length, 3);
    assert.ok(d.airings[0].playedAt > d.airings[2].playedAt, 'newest airing first');
    assert.equal(typeof d.playout.trimOn, 'boolean');
    assert.ok('cueInSec' in d.playout && 'decodedDurationMs' in d.playout);
    assert.ok(Array.isArray(d.facets));
    assert.equal(d.file.id, 'aired');
    assert.equal(d.grid.bars, null, 'an unanalysed track has no grid');

    const live = await fetch(`${base}/library/observatory/live`);
    assert.equal(live.status, 200);
    const l = (await live.json()) as { onAir: unknown; upcoming: unknown[]; recent: Array<{ id: string }> };
    assert.equal(l.recent.length, 3);
    assert.ok(l.recent.every((r) => r.id === 'aired'));
    assert.ok(Array.isArray(l.upcoming));

    // The split form: the rows hold still through an airing, a like and a
    // lyrics lookup, and the history names them by place.
    const readMap = (tag?: string) =>
      fetch(`${base}/library/observatory?shape=map`, tag ? { headers: { 'If-None-Match': tag } } : undefined);
    const readHistory = async () =>
      (await (await fetch(`${base}/library/observatory/history`)).json()) as {
        rev: string;
        played: { at: number[]; plays: number[]; lastSec: number[] };
        liked: { at: number[]; likes: number[]; operator: number[] };
        mapProjection: { running: boolean };
        moodVocab: string[];
      };
    const map = await readMap();
    const mapTag = map.headers.get('etag')!;
    const mapBody = (await map.json()) as { rev: string; packed: Parameters<typeof unpackObservatory>[0]; stats: { total: number } };
    const mapRows = unpackObservatory(mapBody.packed);
    assert.equal(mapBody.stats.total, 2);
    assert.equal('plays' in mapRows[0]!, false, 'the rows carry no history');
    const at = mapRows.findIndex((t) => t.id === 'aired');
    const before = await readHistory();
    assert.equal(before.rev, mapBody.rev);
    assert.deepEqual(before.played.at, [at], 'only a track that has aired is listed');
    assert.deepEqual(before.played.plays, [3]);
    assert.equal(before.played.lastSec[0], Math.floor((now - 3_600_000) / 1000));
    assert.deepEqual([before.liked.at, before.liked.likes, before.liked.operator], [[1 - at], [1], [1]]);
    assert.equal(before.mapProjection.running, false);
    assert.ok(before.moodVocab.length > 0);

    await library.recordPlay({
      trackId: 'quiet', title: 'Never Aired', artist: 'Band', album: 'Record',
      playedAt: new Date(now).toISOString(), source: 'ai', requestedBy: null, showId: null, showName: null,
    });
    db.setExternalLyrics('quiet', { source: 'lrclib', syncedLrc: null, plainText: 'la', instrumental: false, externalId: null });
    await likes.operatorLike({ id: 'aired', title: 'Aired Song', artist: 'Band' });
    const token = db.mapToken();
    assert.equal((await readMap(mapTag)).status, 304, 'an airing, a lyrics row and a like leave the map alone');
    db.recordPlay({
      trackId: 'quiet', title: 'Never Aired', artist: 'Band', album: 'Record',
      playedAt: new Date(now).toISOString(), source: 'ai', requestedBy: null, showId: null, showName: null,
    });
    assert.equal(db.mapToken(), token);
    const after = await readHistory();
    assert.equal(after.rev, mapBody.rev);
    assert.equal(after.liked.at.length, 2);

    // A write the map does not show rebuilds it to the same rev; one it shows moves it.
    db.setLyricOffset('quiet', 250);
    assert.notEqual(db.mapToken(), token, 'an unlisted writer moves the token');
    assert.equal((await readMap(mapTag)).status, 304, 'the same content is still a 304');
    db.upsertTrackTags('quiet', { moods: ['dreamy'], energy: 'low', source: 'manual', confidence: 1 });
    assert.equal((await readHistory()).rev, mapBody.rev, 'the history answers for the map last built');
    const moved = await readMap(mapTag);
    assert.equal(moved.status, 200);
    const movedBody = (await moved.json()) as { rev: string; packed: Parameters<typeof unpackObservatory>[0]; stats: { byMood: Record<string, number> } };
    assert.notEqual(movedBody.rev, mapBody.rev);
    assert.deepEqual(unpackObservatory(movedBody.packed).find((t) => t.id === 'quiet')!.moods, ['dreamy']);
    assert.equal(movedBody.stats.byMood.dreamy, 1, 'the counts are read with the rows, not from a held value');
    assert.equal((await readHistory()).rev, movedBody.rev);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    library.shutdown();
    await removeTempDir(stateDir);
  }
});
