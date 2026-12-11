// The Library's Albums, Artists and Mixes helpers (library/catalogue.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  albumMeta,
  defaultMixTarget,
  fitPips,
  missingText,
  parseAlbumPage,
  parseArtistPage,
  parseListing,
  parseMixes,
} from './catalogue';

test('pages cache in the Track-list shape, so patchAllRows reaches them', () => {
  const album = parseAlbumPage({ album: { id: 'a' }, tracks: [{ id: '1' }, { id: '2' }], genres: ['rock'] });
  assert.deepEqual(album.rows.map(r => r.id), ['1', '2']);
  assert.equal(album.total, 2);
  assert.deepEqual(album.moods, []);
  const artist = parseArtistPage({ artist: { id: 'x' }, albums: [], tracks: [{ id: '1' }], total: 340 });
  assert.equal(artist.total, 340, 'the artist total counts every track, not the page');
  const mixes = parseMixes({ target: { id: 't' }, analysed: false, missing: ['key'], rows: [] });
  assert.equal(mixes.analysed, false);
  assert.equal(mixes.against, null);
  assert.deepEqual(parseListing({ total: 9, rows: [1] }), { total: 9, rows: [1] });
  assert.deepEqual(parseListing(null), { total: 0, rows: [] });
});

test('album words leave out what is unknown', () => {
  assert.equal(albumMeta({ year: 1997, trackCount: 12, durationSec: 3240, blockedCount: 0 }), '1997 · 12 tracks · 54 min');
  assert.equal(albumMeta({ year: null, trackCount: 1, durationSec: null, blockedCount: 1 }), '1 track · 1 never play');
});

test('the Mixes default is the last queued track, else the one on air', () => {
  assert.equal(defaultMixTarget({ upcoming: [{ subsonic_id: 'a' }, { subsonic_id: 'b', title: 'B' }], current: { subsonic_id: 'c' } })?.id, 'b');
  assert.deepEqual(defaultMixTarget({ upcoming: [], current: { subsonic_id: 'c', title: 'C', artist: 'X' } }), { id: 'c', title: 'C', artist: 'X', where: 'on air' });
  assert.equal(defaultMixTarget({}), null);
});

test('fit pips and the missing words', () => {
  assert.equal(fitPips(3), '●●●○○');
  assert.equal(fitPips(9), '●●●●●');
  assert.match(missingText(['bpm', 'key']), /tempo or a musical key/);
  assert.equal(missingText([]), '');
});
