// A guard re-pick offered one candidate takes it without a model call, and a
// runaway pick note never reaches the feed.
//
// Run: npm test -- sole-candidate

import assert from 'node:assert/strict';
import test from 'node:test';
import { runAlbumGuard } from '../src/broadcast/dj-agent/album-guard.js';
import { runArtistGuard } from '../src/broadcast/dj-agent/artist-guard.js';
import { agenticSelectionReason, MAX_AGENTIC_NOTE_LENGTH, verifiedAgenticReason } from '../src/broadcast/dj-agent/leanings-review.js';
import { SOLE_CANDIDATE_NOTE, soleCandidatePick } from '../src/broadcast/dj-agent/sole-candidate.js';
import { albumKey, artistRootKey } from '../src/music/recency.js';

const bigPoppa = { id: 'b1', title: 'Big Poppa', artist: 'The Notorious B.I.G.', album: 'Ready to Die' };
const roots = { id: 'r1', title: 'The Seed', artist: 'The Roots', album: 'Phrenology' };
const dre = { id: 'd1', title: 'Bitches Ain\'t Shit', artist: 'Dr. Dre', album: 'The Chronic' };

test('soleCandidatePick: exactly one candidate, taken with a short fixed note', () => {
  const pick = soleCandidatePick(new Map([[dre.id, dre]]));
  assert.ok(pick);
  assert.equal(pick.id, 'd1');
  assert.equal(pick.soleCandidate, true);
  assert.equal(pick.transition, null);
  assert.ok(pick.reason.includes(SOLE_CANDIDATE_NOTE));
  assert.ok(pick.reason.includes('Dr. Dre'));
});

test('soleCandidatePick: zero or several candidates are left to the model', () => {
  assert.equal(soleCandidatePick(new Map()), null);
  assert.equal(soleCandidatePick(new Map([[dre.id, dre], [bigPoppa.id, bigPoppa]])), null);
});

test('soleCandidatePick: a non-English note carries no English copy', () => {
  const pick = soleCandidatePick(new Map([[dre.id, dre]]), 'German');
  assert.ok(pick);
  assert.equal(pick.reason, '');
});

test('the fixed note survives the pick-note checks unchanged', () => {
  const pick = soleCandidatePick(new Map([[dre.id, dre]]))!;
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
    repick: async (alt) => soleCandidatePick(alt),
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
    repick: async (alt) => soleCandidatePick(alt),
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
