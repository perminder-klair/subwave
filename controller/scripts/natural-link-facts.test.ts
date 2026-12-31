// Natural-mode track introductions must be grounded in musical substance, not
// only the clock, the day and the release year (#2934).
// Run: `npm test -- natural-link-facts`

import assert from 'node:assert/strict';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-natural-link-facts-'));

const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { linkPrompt } = await import('../src/llm/internal/prompts/scripts.js');
const { musicalFactsFor } = await import('../src/llm/internal/prompts/sleeve-notes.js');

after(() => library.shutdown());

test('musical facts come from the library row and its measured acoustics', async () => {
  await library.load();
  library.set('natural-facts-1', {
    title: 'Sunset', artist: 'Act', album: 'Record', year: 1998,
    genres: ['Trip-Hop', 'Downtempo'], moods: ['night'], energy: 'low',
  });
  db.upsertTrackAnalysis('natural-facts-1', { bpm: 92, musicalKey: '8A', vocalRanges: [] });
  db.setTrackAudioMoodLabelsBulk([{ id: 'natural-facts-1', moods: ['calm', 'reflective'] }]);
  library.shutdown();
  await library.load();

  const track = { id: 'natural-facts-1', title: 'Sunset', artist: 'Act', album: 'Record', year: 1998 };
  const facts = musicalFactsFor(track);
  assert.ok(facts.some((f) => f === 'Genre tags: Trip-Hop, Downtempo.'), facts.join('\n'));
  assert.ok(facts.some((f) => f === 'Measured sound: mid-tempo, minor key, instrumental.'), facts.join('\n'));
  // Mood and energy labels stay out of the link writer: the DJ treating them
  // as copy is what verified facts exists to stop (#1633, #2934).
  assert.ok(!facts.some((f) => /mood|energy|calm|reflective|night/i.test(f)), facts.join('\n'));
  assert.ok(!facts.some((f) => /Last\.fm|Discogs/.test(f)), 'no crowd tags when none stored');

  const prompt = linkPrompt({ current: track, context: { date: { dayLabel: 'Thursday', iso: '2026-09-10' } } });
  assert.match(prompt, /Track features \(verified library and audio-analysis data\):/);
  assert.match(prompt, /- Genre tags: Trip-Hop, Downtempo\./);
  assert.doesNotMatch(prompt, /Station tags|calm|reflective/);
  assert.match(prompt, /Track on air:\n- Sunset by Act\./);
});

test('crowd tags reach the facts under their own labels', async () => {
  await library.load();
  library.set('natural-facts-2', { title: 'Other', artist: 'Act', album: 'Record', year: 2001, genres: ['Soul'] });
  db.requireDb().prepare('UPDATE tracks SET lastfm_tags = ?, discogs_tags = ? WHERE id = ?')
    .run(JSON.stringify(['shoegaze', 'dream pop']), JSON.stringify(['trip hop']), 'natural-facts-2');
  library.shutdown();
  await library.load();

  const facts = musicalFactsFor({ id: 'natural-facts-2', title: 'Other', artist: 'Act' });
  assert.ok(facts.some((f) => f === 'Discogs tags: trip hop.'), facts.join('\n'));
  assert.ok(facts.some((f) => f === 'Last.fm tags: shoegaze, dream pop.'), facts.join('\n'));
});

test('a track the library knows nothing about adds no Track features section', () => {
  const prompt = linkPrompt({ current: { title: 'Unknown', artist: 'Nobody' }, context: null });
  assert.doesNotMatch(prompt, /Track features \(verified library and audio-analysis data\):/);
  assert.match(prompt, /Track on air:\n- Unknown by Nobody\./);
});

test('the writer can build on musical facts and is told not to default to clock/day filler', () => {
  const prompt = linkPrompt({
    current: { title: 'Unknown', artist: 'Nobody' },
    context: { date: { dayLabel: 'Thursday', iso: '2026-09-10' }, clock: { hhmm: '08:10', display: '8:10 am' } },
    clockIsAirTime: true,
  });
  assert.match(prompt, /When Track features are supplied, treat them as verified facts/);
  assert.match(prompt, /Time of day, the day of the week, release age and programme talk are available subjects, but they are not the default/);
  assert.match(prompt, /straightforward identification is preferable to generic filler/);
  assert.match(prompt, /Each line should be specific to this recording/);
});
