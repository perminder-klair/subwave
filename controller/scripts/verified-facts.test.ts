// Contract tests for the post-selection PersonaLink fact packet.
// Run: npm test -- verified-facts

import assert from 'node:assert/strict';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = createTempDir(join(tmpdir(), 'subwave-verified-facts-'));
process.env.STATE_DIR = root;
const {
  sleeveNotesFor, contextSleeveNotesFor, releaseYearMentionEligible, selectSleeveNotes, stationHistoryNoteFor,
} = await import('../src/llm/internal/prompts/sleeve-notes.js');
const { linkPrompt } = await import('../src/llm/internal/prompts/scripts.js');

const track = (over: Record<string, unknown> = {}) => ({
  title: 'After Laughter (Comes Tears)', artist: 'Wendy Rene',
  album: 'After Laughter Comes Tears', year: 2012, originalYear: 1964,
  yearUntrusted: false, ...over,
});

assert.deepEqual(sleeveNotesFor(track()), [
  'Album: After Laughter Comes Tears.', 'Release year: 1964.',
]);
assert.deepEqual(contextSleeveNotesFor(track()), ['Album: After Laughter Comes Tears.', 'Release year: 1964.']);
assert.deepEqual(contextSleeveNotesFor(track({ album: '', year: null, originalYear: null }), 'First station play.'),
  ['First station play.'], 'sparse metadata retains only the supplied station fact');
assert.deepEqual(contextSleeveNotesFor(track(), 'First station play.').slice(0, 2), [
  'First station play.', 'Album: After Laughter Comes Tears.',
], 'a qualifying first play must not be displaced by routine album/year metadata');
assert.deepEqual(selectSleeveNotes(sleeveNotesFor(track())), [
  'Album: After Laughter Comes Tears.', 'Release year: 1964.',
]);
assert.deepEqual(selectSleeveNotes(sleeveNotesFor(track()), false), [
  'Album: After Laughter Comes Tears.',
]);

// The release year counts from the station's year (#2513): never the host clock.
assert.deepEqual(sleeveNotesFor(track(), 2026), [
  'Album: After Laughter Comes Tears.', 'Release year: 1964 (62 years ago).',
]);
assert.deepEqual(sleeveNotesFor(track({ originalYear: 2026, year: 2026 }), 2026).at(-1), 'Release year: 2026 (this year).');
assert.deepEqual(sleeveNotesFor(track({ originalYear: 2025, year: 2025 }), 2026).at(-1), 'Release year: 2025 (last year).');
assert.ok(!sleeveNotesFor(track({ originalYear: 2027, year: 2027 }), 2026).some((n) => n.startsWith('Release year:')),
  'a year after the station\'s is bad metadata, dropped');
// No station year: the bare year, judged against no clock at all, so a host
// clock still in the old year never drops a release the station already has.
assert.deepEqual(sleeveNotesFor(track({ originalYear: 2999, year: 2999 })).at(-1), 'Release year: 2999.');
assert.deepEqual(contextSleeveNotesFor(track(), null, 2026), [
  'Album: After Laughter Comes Tears.', 'Release year: 1964 (62 years ago).',
]);
assert.deepEqual(selectSleeveNotes(sleeveNotesFor(track(), 2026), false), [
  'Album: After Laughter Comes Tears.',
], 'a counted year is still the release-year note the gate withholds');

const yearGateContext = { date: { iso: '2026-09-08' }, clock: { hhmm: '11:30' } };
assert.equal(releaseYearMentionEligible(track(), yearGateContext, 'regular'), true);
assert.equal(
  releaseYearMentionEligible(track({ id: 'stable-gate' }), yearGateContext, 'occasional'),
  releaseYearMentionEligible(track({ id: 'stable-gate' }), yearGateContext, 'occasional'),
);
for (const frequency of ['occasional', 'rare'] as const) {
  const results = Array.from({ length: 48 }, (_, i) => releaseYearMentionEligible(
    track({ id: `gate-${i}` }), yearGateContext, frequency,
  ));
  assert.ok(results.some(Boolean), `${frequency} should leave some links eligible`);
  assert.ok(results.some((eligible) => !eligible), `${frequency} should withhold some links`);
}

const airingIndex = {
  byId: new Map([
    ['other-track', Date.now()],
    ['rare-track', Date.now() - 91 * 86_400_000],
    ['recent-track', Date.now() - 29 * 86_400_000],
  ]),
  byKey: new Map(),
};
const march2026 = Date.UTC(2026, 2, 1, 12);
const september2026 = Date.UTC(2026, 8, 1, 12);
assert.equal(stationHistoryNoteFor({ id: 'first-track', year: 2025 }, airingIndex, march2026), 'First station play.');
assert.equal(stationHistoryNoteFor({ id: 'first-track', year: 2024 }, airingIndex, march2026), null);
assert.equal(stationHistoryNoteFor({ id: 'first-track', year: 2026 }, airingIndex, september2026), 'First station play.');
assert.equal(stationHistoryNoteFor({ id: 'first-track', year: 2025 }, airingIndex, september2026), null);
assert.equal(stationHistoryNoteFor({ id: 'first-track', year: 2026, yearUntrusted: true }, airingIndex, september2026), null);
assert.equal(stationHistoryNoteFor({ id: 'rare-track', year: 2026 }, airingIndex, september2026), null);

const prompt = linkPrompt({
  current: track(), clockIsAirTime: true,
  context: {
    date: { dayLabel: 'Friday', season: 'summer' },
    clock: { display: '8:30 pm', hhmm: '20:30' },
    time: { vibe: 'sustained energy' },
    activeShow: { name: 'Night Drive', moods: ['euphoric'] },
  },
});
assert.match(prompt, /Task: Give a brief spoken introduction to the track now playing/);
assert.match(prompt, /Music facts are limited to the exact entries in Verified facts/);
assert.match(prompt, /day of week is for accuracy, not generic atmosphere/);
assert.match(prompt, /First station play” is not a premiere or a world premiere/);
assert.match(prompt, /Prefer a plain, accurate introduction to invented atmosphere/);
assert.match(prompt, /must never be a closing or end-of-segment tag/);
assert.match(prompt, /Approximate air time: around half past 8pm/);
assert.match(prompt, /Current show: "Night Drive"/);
assert.match(prompt, /Track on air:\n- After Laughter \(Comes Tears\) by Wendy Rene/);
assert.doesNotMatch(prompt, /sustained energy|euphoric/);

const extendedPrompt = linkPrompt({
  current: track(), context: {},
  extendedSleeveNote: {
    wording: 'The recording features an unusual collaboration.', entityType: 'recording',
    category: 'musical-connections', attribution: 'Wikipedia',
  },
});
assert.match(extendedPrompt, /Task: Write a natural, brief DJ introduction to the track now playing/);
assert.match(extendedPrompt, /Music facts are limited to the supplied Verified Facts, Sleeve Notes, Story Spark and episode source data/);
assert.match(extendedPrompt, /Sleeve Notes:\n- Album: After Laughter Comes Tears\./);
assert.match(extendedPrompt, /Story Spark — optional research material for this link/);
assert.match(extendedPrompt, /About: the recording now playing/);
assert.match(extendedPrompt, /Supported fact: The recording features an unusual collaboration\./);
assert.match(extendedPrompt, /Source: Wikipedia/);
assert.match(extendedPrompt, /weave a complete supported detail into the introduction wherever it flows naturally/);
assert.match(extendedPrompt, /If a supported detail and track identification cannot both fit naturally, pass on the Spark/);
await removeTempDir(root);
console.log('verified facts: all tests passed');
