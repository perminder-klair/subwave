import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { pickerScope, seedCandidatesOutside, type PickerScope } from '../src/llm/tools.js';
import * as blocklist from '../src/music/blocklist.js';
import { genreKeysFor } from '../src/music/genre-facts.js';
import * as library from '../src/music/library.js';
import { upsertTrackAudioVector, upsertTrackEnrichment } from '../src/music/library-db.js';
import { trackKey } from '../src/music/recency.js';
import { zonedParts } from '../src/time.js';

// Nearest first: 70 low Reggae, 320 high Soul, then 12 low Soul. The Soul a
// low-energy show may air lies past the first read, even widened for a lock (300).
const row = (id: string, genre: string, energy: string) => ({ id, title: id, artist: `artist ${id}`, genres: [genre], energy, duration: 240 });
const seed = row('seed', 'Reggae', 'low');
const reggae = Array.from({ length: 70 }, (_, i) => row(`reggae-${i}`, 'Reggae', 'low'));
const loud = Array.from({ length: 320 }, (_, i) => row(`loud-${i}`, 'Soul', 'high'));
const calm = Array.from({ length: 12 }, (_, i) => row(`calm-${i}`, 'Soul', 'low'));
const calmIds = calm.map(s => s.id);
const vector = (offset: number) => Array.from({ length: 512 }, (_, i) => i === 0 ? 1 : i === 1 ? offset : 0);

before(async () => {
  await library.load();
  [seed, ...reggae, ...loud, ...calm].forEach((song, i) => {
    library.set(song.id, song);
    upsertTrackAudioVector(song.id, vector(i / 400));
  });
});
after(() => library.shutdown());

const outside = (song: { id?: unknown }) => {
  const keys = genreKeysFor(song as never);
  return keys.size > 0 && !keys.has('reggae');
};
const offer = async (scope: Partial<PickerScope> = {}, keep = outside) =>
  [...(await seedCandidatesOutside(pickerScope({ energyLock: ['low'], ...scope }), seed.id, keep)).keys()];

test('a dense genre and a strict energy limit still leave a full offer, all of it inside the limit', async () => {
  const ids = await offer();
  assert.equal(ids.length, 8);
  assert.ok(ids.every(id => calmIds.includes(id)), ids.join(' '));
});

test('excluded and blocked tracks are never offered', async (t) => {
  t.after(() => blocklist.remove('track', 'calm-0'));
  await blocklist.add({ type: 'track', id: 'calm-0' });
  const excludedIds = new Set(['calm-1', 'calm-2', 'calm-3', 'calm-4', 'calm-5', 'calm-6']);
  const ids = await offer({ excludedIds });
  assert.deepEqual([...ids].sort(), ['calm-10', 'calm-11', 'calm-7', 'calm-8', 'calm-9']);
});

test('a never-play tag known only from Last.fm keeps a track out', async (t) => {
  upsertTrackEnrichment('calm-7', { lastfmTags: ['Christmas'], lyricExcerpt: null });
  const rule = await blocklist.addRule({ label: 'No Christmas', field: 'tag', values: ['Christmas'] });
  t.after(() => blocklist.removeRule(rule.id));
  const ids = await offer({ excludedIds: new Set(['calm-0', 'calm-1', 'calm-2', 'calm-3', 'calm-4', 'calm-5', 'calm-6']) });
  assert.deepEqual([...ids].sort(), ['calm-10', 'calm-11', 'calm-8', 'calm-9']);
});

test('a rule keeps a track out only while it is in force, by show and by season', async (t) => {
  upsertTrackEnrichment('calm-1', { lastfmTags: ['Polka'], lyricExcerpt: null });
  const { month } = zonedParts();
  const rules = [
    await blocklist.addRule({ label: 'Not on Next', field: 'artist', values: ['artist calm-0'], showIds: ['s_next'] }),
    await blocklist.addRule({ label: 'Polka in season only', field: 'tag', values: ['Polka'],
      season: { from: { month, day: 1 }, to: { month: month % 12 + 1, day: 28 } } }),
    await blocklist.addRule({ label: 'Out of season', field: 'artist', values: ['artist calm-2'],
      season: { from: { month: (month + 5) % 12 + 1, day: 1 }, to: { month: (month + 5) % 12 + 1, day: 28 } } }),
  ];
  t.after(async () => { for (const rule of rules) await blocklist.removeRule(rule.id); });
  assert.equal(blocklist.isBlocked(library.get('calm-0')), false, 'no show is on air');
  assert.equal(blocklist.isBlocked(library.get('calm-1')), false, 'in season');
  assert.equal(blocklist.isBlocked(library.get('calm-2')), true, 'out of season');
  assert.deepEqual((await offer({ excludedIds: new Set(calmIds.slice(4)) })).sort(), ['calm-0', 'calm-1', 'calm-3']);
});

test('recent tracks stay out by id and by title key, with nothing fresh to offer instead', async () => {
  assert.deepEqual(await offer({ recentIds: new Set(calmIds) }), []);
  assert.deepEqual(await offer({ recentKeys: new Set(calm.map(s => trackKey(s))) }), []);
});

test('no track outside the run gives an empty offer', async () => {
  assert.deepEqual(await offer({}, () => false), []);
  assert.deepEqual(await offer({ energyLock: ['medium'] }), []);
});

test('the per-artist cap holds across the reads, and its last place stays open', async () => {
  // Two tracks by one artist in the first read, eight more of theirs in the
  // wider one: one more fits, and other artists get the rest of the room.
  const near = ['reggae-0', 'reggae-1'];
  const far = calmIds.slice(0, 8);
  for (const id of [...near, ...far]) library.set(id, { ...calm[0], id, title: id, artist: 'Same Artist' });
  // Theirs too, but outside the energy limit: they take no place from the rest.
  for (const { id } of loud.slice(0, 5)) library.set(id, { ...loud[0], id, title: id, artist: 'Same Artist' });
  const ids = await offer();
  const same = ids.filter(id => library.get(id).artist === 'Same Artist');
  assert.equal(same.length, 3);
  assert.ok(near.every(id => same.includes(id)), ids.join(' '));
  assert.deepEqual(ids.filter(id => !same.includes(id)).sort(), ['calm-10', 'calm-11', 'calm-8', 'calm-9']);
});
