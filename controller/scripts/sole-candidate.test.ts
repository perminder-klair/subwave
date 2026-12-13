// A guard re-pick offered one candidate takes it without a model call, and a
// runaway pick note never reaches the feed.
//
// Run: npm test -- sole-candidate

import assert from 'node:assert/strict';
import test from 'node:test';
import { runAlbumGuard } from '../src/broadcast/dj-agent/album-guard.js';
import { runArtistGuard } from '../src/broadcast/dj-agent/artist-guard.js';
import { genreKeysWithFamilies } from '../src/broadcast/dj-agent/genre-families.js';
import { runGenreGuard } from '../src/broadcast/dj-agent/genre-guard.js';
import { agenticSelectionReason, MAX_AGENTIC_NOTE_LENGTH, verifiedAgenticReason } from '../src/broadcast/dj-agent/leanings-review.js';
import { SOLE_CANDIDATE_NOTES, soleCandidatePick } from '../src/broadcast/dj-agent/sole-candidate.js';
import { albumKey, artistRootKey } from '../src/music/recency.js';

const bigPoppa = { id: 'b1', title: 'Big Poppa', artist: 'The Notorious B.I.G.', album: 'Ready to Die' };
const roots = { id: 'r1', title: 'The Seed', artist: 'The Roots', album: 'Phrenology' };
const dre = { id: 'd1', title: 'Bitches Ain\'t Shit', artist: 'Dr. Dre', album: 'The Chronic' };

test('soleCandidatePick: exactly one candidate, taken with a short fixed note', () => {
  const pick = soleCandidatePick(new Map([[dre.id, dre]]), 'album');
  assert.ok(pick);
  assert.equal(pick.id, 'd1');
  assert.equal(pick.soleCandidate, true);
  assert.equal(pick.transition, null);
  assert.ok(pick.reason.includes(SOLE_CANDIDATE_NOTES.album));
  assert.ok(pick.reason.includes('Dr. Dre'));
});

test('soleCandidatePick: the note names the rule that narrowed the candidates', () => {
  const note = (rule: 'artist' | 'album' | 'genre') => soleCandidatePick(new Map([[dre.id, dre]]), rule)!.reason;
  assert.match(note('artist'), /artist spacing rule/);
  assert.doesNotMatch(note('artist'), /album/);
  assert.match(note('album'), /artist and album spacing rules/);
  assert.match(note('genre'), /breaks the genre run/);
  assert.doesNotMatch(note('genre'), /artist|album/);
});

test('soleCandidatePick: zero or several candidates are left to the model', () => {
  assert.equal(soleCandidatePick(new Map(), 'artist'), null);
  assert.equal(soleCandidatePick(new Map([[dre.id, dre], [bigPoppa.id, bigPoppa]]), 'artist'), null);
});

test('soleCandidatePick: a non-English note carries no English copy', () => {
  const pick = soleCandidatePick(new Map([[dre.id, dre]]), 'genre', 'German');
  assert.ok(pick);
  assert.equal(pick.reason, '');
});

test('the fixed note survives the pick-note checks unchanged', () => {
  for (const rule of ['artist', 'album', 'genre'] as const) {
    const pick = soleCandidatePick(new Map([[dre.id, dre]]), rule)!;
    assert.equal(agenticSelectionReason(dre, pick.reason), pick.reason);
    assert.equal(verifiedAgenticReason(pick.reason, false, dre), pick.reason);
  }
  const pick = soleCandidatePick(new Map([[dre.id, dre]]), 'album')!;
  assert.equal(agenticSelectionReason(dre, pick.reason), pick.reason);
  assert.equal(verifiedAgenticReason(pick.reason, false, dre), pick.reason);
});

test('artist guard: one other-artist candidate is taken, and the log says no model call', async () => {
  const lines: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  const out = await runArtistGuard<typeof dre>({
    song: roots, object: { id: roots.id }, pickAnchor: null,
    seen: new Map([[roots.id, roots], [bigPoppa.id, bigPoppa]]),
    recentRoots: new Set([artistRootKey(roots)]), window: 5,
    repick: async (alt) => soleCandidatePick(alt, 'artist'),
    poolRescue: async () => 'empty',
    log: (l) => lines.push(l),
    logEvent: (_n, p) => events.push(p),
  });
  assert.equal(out.kind, 'repicked');
  assert.match(lines.join('\n'), /taken without a model call/);
  assert.equal(events[0].modelCall, false);
});

test('album guard: one other-album candidate is taken, and the log says no model call', async () => {
  const lines: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  const out = await runAlbumGuard<typeof dre>({
    song: bigPoppa,
    object: { id: bigPoppa.id },
    seen: new Map([[bigPoppa.id, bigPoppa], [dre.id, dre]]),
    recentAlbums: new Set([albumKey(bigPoppa)]),
    avoidArtistRoots: new Set(),
    albumKeyOf: albumKey,
    hours: 4,
    repick: async (alt) => soleCandidatePick(alt, 'album'),
    log: (l) => lines.push(l),
    logEvent: (_n, p) => events.push(p),
  });
  assert.equal(out.kind, 'repicked');
  assert.match(lines.join('\n'), /taken without a model call/);
  assert.equal(events[0].modelCall, false);
});

test('album guard: a model re-pick keeps the old log text', async () => {
  const lines: string[] = [];
  await runAlbumGuard<typeof dre>({
    song: bigPoppa, object: { id: bigPoppa.id },
    seen: new Map([[bigPoppa.id, bigPoppa], [dre.id, dre]]),
    recentAlbums: new Set([albumKey(bigPoppa)]), avoidArtistRoots: new Set(),
    albumKeyOf: albumKey, hours: 4,
    repick: async () => ({ id: dre.id }),
    log: (l) => lines.push(l), logEvent: () => {},
  });
  assert.doesNotMatch(lines.join('\n'), /without a model call/);
});

test('genre guard: one candidate outside the run is taken, and the log says no model call', async () => {
  const keys = (labels: readonly string[]) => genreKeysWithFamilies(labels);
  type Song = { id: string; title: string; artist: string; genres: string[] };
  const repeat: Song = { id: 'repeat', title: 'Repeat', artist: 'New Artist', genres: ['Reggae'] };
  const soul: Song = { id: 'soul', title: 'Other', artist: 'Other Artist', genres: ['Soul'] };
  const lines: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  let picked: { reason?: unknown } | null = null;
  const out = await runGenreGuard<Song>({
    song: repeat, seen: new Map([[repeat.id, repeat], [soul.id, soul]]),
    recentGenres: Array.from({ length: 4 }, () => keys(['Reggae'])),
    window: 4, genreKeysOf: s => keys(s.genres), recentRoots: new Set(),
    repick: async (alt) => (picked = soleCandidatePick(alt, 'genre')),
    log: l => lines.push(l), logEvent: (_n, p) => events.push(p),
  });
  assert.equal(out.kind, 'repicked');
  assert.match(lines.join('\n'), /genre run .* \(the only one, taken without a model call\)/);
  assert.equal(events[0].modelCall, false);
  assert.match(String(picked!.reason), /breaks the genre run/);
});

test('genre guard: a model re-pick keeps the old log text and event', async () => {
  const keys = (labels: readonly string[]) => genreKeysWithFamilies(labels);
  type Song = { id: string; title: string; artist: string; genres: string[] };
  const repeat: Song = { id: 'repeat', title: 'Repeat', artist: 'New Artist', genres: ['Reggae'] };
  const soul: Song = { id: 'soul', title: 'Other', artist: 'Other Artist', genres: ['Soul'] };
  const lines: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  await runGenreGuard<Song>({
    song: repeat, seen: new Map([[repeat.id, repeat], [soul.id, soul]]),
    recentGenres: Array.from({ length: 4 }, () => keys(['Reggae'])),
    window: 4, genreKeysOf: s => keys(s.genres), recentRoots: new Set(),
    repick: async () => ({ id: soul.id }),
    log: l => lines.push(l), logEvent: (_n, p) => events.push(p),
  });
  assert.doesNotMatch(lines.join('\n'), /without a model call/);
  assert.equal('modelCall' in events[0], false);
});

const chain = 'The user instruction explicitly forbids the provided candidate, so Big Poppa by The Notorious B.I.G. is out. '
  + 'Wait, the prompt says "Choose a track from a DIFFERENT album". I will proceed with the only available candidate. '.repeat(4);

test('a runaway reason that names the track is replaced with plain copy', () => {
  assert.ok(chain.length > MAX_AGENTIC_NOTE_LENGTH);
  const note = agenticSelectionReason(bigPoppa, chain);
  assert.ok(note.length < MAX_AGENTIC_NOTE_LENGTH);
  assert.doesNotMatch(note, /Wait|instruction/);
  assert.match(note, /Big Poppa.*Notorious B\.I\.G\./);
  assert.doesNotMatch(verifiedAgenticReason(chain, false, bigPoppa), /Wait|instruction/);
});

test('an honest long note under the cap is kept', () => {
  const detailed = 'The Last Dinner Party — This Is the Killer Speaking: its theatrical vocal and taut guitar arrangement sharpen the current flow without abandoning its melodic thread.';
  assert.equal(agenticSelectionReason({ artist: 'The Last Dinner Party', title: 'This Is the Killer Speaking' }, detailed), detailed);
});
