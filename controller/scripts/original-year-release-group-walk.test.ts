// The library walk carries the album's MusicBrainz release and release-group
// ids (#2402), and a walk of a track added after the album was answered takes
// the remembered release-group year without another MusicBrainz request.

import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import test, { after } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const state = mkdtempSync(join(tmpdir(), 'subwave-rg-walk-'));
const navi = express();
navi.get('/rest/:endpoint', (req, res) => {
  const body = (b: Record<string, unknown>) => res.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...b } });
  if (req.params.endpoint === 'getAlbumList2') {
    const album = Number(req.query.offset ?? 0) > 0 ? [] : [{
      id: 'al-m', name: "Moanin'", artist: 'Art Blakey', musicBrainzId: 'rel-1', musicBrainzReleaseGroupId: 'rg-moanin',
    }];
    return body({ albumList2: { album } });
  }
  if (req.params.endpoint === 'getAlbum') {
    return body({
      album: {
        id: 'al-m', name: "Moanin'", artist: 'Art Blakey', year: 2022,
        musicBrainzId: 'rel-1', musicBrainzReleaseGroupId: 'rg-moanin',
        song: [1, 2].map(n => ({
          id: `m-${n}`, title: `Track ${n}`, artist: 'Art Blakey', album: "Moanin'", albumId: 'al-m',
          duration: 180, suffix: 'mp3',
        })),
      },
    });
  }
  return body({});
});
const server: Server = createServer(navi);
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));

process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.NAVIDROME_USER = 'tester';
process.env.NAVIDROME_PASS = 'tester';

const db = await import('../src/music/library-db.js');
const subsonic = await import('../src/music/subsonic.js');
const { walkNavidrome } = await import('../src/music/tag-library/flags.js');
const { releaseGroupAlbumKey } = await import('../src/music/original-year-policy.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  db.close();
  await new Promise<void>(r => server.close(() => r()));
  await removeTempDir(state);
});

test('the walk carries the album MBIDs and applies a remembered release-group year to a new track', async () => {
  await walkNavidrome();
  const first = db.getTrack('m-1')!;
  assert.equal(first.albumMusicBrainzId, 'rel-1');
  assert.equal(first.albumReleaseGroupId, 'rg-moanin');
  // Remember the album's answered year and add a new track to it.
  db.recordAlbumYearLookup(['rg:rg-moanin', 'rel:rel-1'], { firstYear: 1958, compilation: false });
  db.upsertTrackMeta('m-3', {
    title: 'Track 3', artist: 'Art Blakey', album: "Moanin'", albumId: 'al-m', year: 2022,
    albumMusicBrainzId: 'rel-1', albumReleaseGroupId: 'rg-moanin',
  });
  assert.equal(db.applyStoredAlbumYear('m-3', releaseGroupAlbumKey('rg-moanin', 'rel-1')!), true);
  const added = db.getTrack('m-3')!;
  assert.equal(added.originalYear, 1958);
  assert.equal(added.originalYearSource, 'musicbrainz-release-group');
  // The walk itself applies it on the next pass too.
  db.upsertTrackMeta('m-4', {
    title: 'Track 4', artist: 'Art Blakey', album: "Moanin'", albumId: 'al-m', year: 2022,
    albumMusicBrainzId: 'rel-1', albumReleaseGroupId: 'rg-moanin',
    originalYear: null,
  });
  assert.equal(db.applyStoredAlbumYear('m-4', releaseGroupAlbumKey('rg-moanin', 'rel-1')!), true);
  assert.equal(db.getTrack('m-4')!.originalYear, 1958);
});

test('iterateAllSongs yields the album MusicBrainz fields', async () => {
  const songs: Array<Record<string, unknown>> = [];
  for await (const s of subsonic.iterateAllSongs({ requireComplete: true })) songs.push(s as Record<string, unknown>);
  assert.equal(songs.length, 2);
  for (const s of songs) {
    assert.equal(s.albumMusicBrainzId, 'rel-1');
    assert.equal(s.albumReleaseGroupId, 'rg-moanin');
  }
});
