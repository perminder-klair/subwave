import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EMPTY_URL_STATE, parseObsUrl, writeObsUrl, type ObsUrlState } from './url-state';

const full: ObsUrlState = {
  q: 'night drive',
  sound: 'rainy piano',
  color: 'aired',
  energy: ['low', 'high'],
  moods: ['calm', 'hazy, warm'],
  genres: ['Hip-Hop', 'Rock & Roll'],
  sources: ['manual'],
  keys: ['8A', '11B'],
  decades: [1980, 2010],
  flags: ['never-aired', 'liked'],
  analysed: true,
  track: 'abc123',
  view: { k: 2.5, tx: -120.4, ty: 33 },
};

test('a written view reads back as the same view', () => {
  assert.deepEqual(parseObsUrl(writeObsUrl(full)), full);
});

test('an untouched view writes a bare query string', () => {
  assert.equal(writeObsUrl(EMPTY_URL_STATE), '');
  assert.equal(writeObsUrl({ ...EMPTY_URL_STATE, view: { k: 1, tx: 0, ty: 0 } }), '');
});

test('a value with a comma or an ampersand survives, because lists repeat the parameter', () => {
  const back = parseObsUrl(writeObsUrl({ ...EMPTY_URL_STATE, genres: ['Rock, Pop', 'R&B'] }));
  assert.deepEqual(back.genres, ['Rock, Pop', 'R&B']);
});

test('parameters it does not own are kept', () => {
  const qs = writeObsUrl({ ...EMPTY_URL_STATE, q: 'x' }, 'utm=1&q=old&g=Gone');
  const sp = new URLSearchParams(qs);
  assert.equal(sp.get('utm'), '1');
  assert.equal(sp.get('q'), 'x');
  assert.deepEqual(sp.getAll('g'), []);
});

test('junk in the URL is dropped, never trusted', () => {
  const s = parseObsUrl('color=rainbow&e=extreme&e=low&key=13A&key=8a&dec=1985&dec=1990&f=bogus&f=liked&v=0,1,2&an=yes');
  assert.equal(s.color, 'energy');
  assert.deepEqual(s.energy, ['low']);
  assert.deepEqual(s.keys, ['8A']);
  assert.deepEqual(s.decades, [1990]);
  assert.deepEqual(s.flags, ['liked']);
  assert.equal(s.view, null);
  assert.equal(s.analysed, false);
});
