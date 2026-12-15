// Regression test for the stale back-announce safety-net (shouldDropStaleLink).
// Run: `npm test -- stale-link`.
//
// Auto-pick links are written FORWARD-LOOKING: they introduce the track now
// starting and never name the just-played track (see llm prompts + dj-agent
// linkClause). That's because the link is rendered when the pick is made but
// doesn't air until the pick actually starts, and a listener request can slip
// ahead of the pick in between — so what "just played" isn't certain. A
// forward-looking line is correct whatever aired before it, so it always airs.
//
// shouldDropStaleLink is a precise SAFETY-NET for the model disobeying that
// instruction: it drops a link ONLY when the rendered text actually NAMES a
// predecessor (`linkPrev`) that is NOT what really played just before it. These
// asserts pin every branch — crucially, that a forward-looking link is NEVER
// suppressed (no silent hand-off) even when a request jumped ahead.
//

import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldDropCrossSessionLink, shouldDropObsoleteHostSpeech, shouldDropStaleLink } from '../src/broadcast/queue.js';

const X = { id: 'song-X', title: 'Track Xenon', artist: 'Artist X' };
const R = { id: 'song-R', title: 'Request Rondo', artist: 'Artist R' };

test('no linkPrev (a bare track, or a request queued into an empty station) → always airs', () => {
  assert.equal(shouldDropStaleLink({ linkPrev: null, introScript: 'anything' }, R), false);
  assert.equal(shouldDropStaleLink({ introScript: 'anything' }, R), false);
  assert.equal(shouldDropStaleLink({ linkPrev: null }, null), false);
});

test('forward-looking link (does NOT name the previous track) → airs even when a request jumped ahead', () => {
  // The whole point: a request bumped X out of the just-played slot (predecessor
  // is R), but the line never names X, so there is nothing stale to drop — it airs.
  assert.equal(
    shouldDropStaleLink({ linkPrev: X, introScript: "Here's a fresh one coming up for you now" }, R),
    false,
  );
});

test('link that NAMES the previous track + a request jumped ahead → dropped', () => {
  assert.equal(
    shouldDropStaleLink({ linkPrev: X, introScript: 'That was Track Xenon — now something new' }, R),
    true,
  );
});

test('names the previous track by ARTIST (not title) + request jumped ahead → dropped', () => {
  assert.equal(
    shouldDropStaleLink({ linkPrev: X, introScript: 'That was Artist X for you' }, R),
    true,
  );
});

test('link names the previous track but it IS what just played (common case) → airs', () => {
  assert.equal(
    shouldDropStaleLink({ linkPrev: X, introScript: 'That was Track Xenon' }, X),
    false,
  );
});

test('predecessor matched by id even when its title drifts (re-tag) → airs', () => {
  const sameIdNewTitle = { id: 'song-X', title: 'Track Xenon (Remaster)', artist: 'Artist X' };
  assert.equal(
    shouldDropStaleLink({ linkPrev: X, introScript: 'That was Track Xenon' }, sameIdNewTitle),
    false,
  );
});

test('id-less auto-playlist predecessor falls back to title match', () => {
  const prevNoId = { id: null, title: 'Track Xenon', artist: 'Artist X' };
  assert.equal(
    shouldDropStaleLink({ linkPrev: { id: null, title: 'Track Xenon', artist: 'Artist X' }, introScript: 'That was Track Xenon' }, prevNoId),
    false,
  );
});

test('short/common titles (<4 chars) do not trigger an incidental match', () => {
  const shortPrev = { id: 'song-OK', title: 'OK', artist: 'U2' };
  // "ok" and "u2" appear incidentally but are too short to count as naming it.
  assert.equal(
    shouldDropStaleLink({ linkPrev: shortPrev, introScript: 'OK everyone, here we go' }, R),
    false,
  );
});

// #2595: a request queued behind a station pick had its intro written naming
// that pick; the request was then moved to play next and the pick removed.
// push() stamps a request intro's linkPrev with the row it queued behind, so
// the line is judged like a link.
const GOON = { id: 'goon', title: 'Goon Squad', artist: 'Elvis Costello & The Attractions' };
const GLASS = { id: 'glass', title: 'The Glass Bead Game', artist: 'Thievery Corporation' };
const FLOWERS = { id: 'flowers', title: 'Flowers Bloom', artist: 'Mandalay' };
const ISSUE_LINE = 'And now, as we gently wash out from Elvis Costello\'s spirited "Goon Squad", here comes Mandalay with "Flowers Bloom"';

test('#2595: a request intro naming a pick that was moved past and removed → dropped', () => {
  assert.equal(shouldDropStaleLink({ linkPrev: GOON, introScript: ISSUE_LINE, track: FLOWERS }, GLASS), true);
});

test('#2595: the same request intro with its predecessor left in place → airs', () => {
  assert.equal(shouldDropStaleLink({ linkPrev: GOON, introScript: ISSUE_LINE, track: FLOWERS }, GOON), false);
});

test('#2595: a forward-only request intro airs after its predecessor was removed', () => {
  assert.equal(
    shouldDropStaleLink({ linkPrev: GOON, introScript: 'Here comes Mandalay with "Flowers Bloom", just for you', track: FLOWERS }, GLASS),
    false,
  );
});

test('same artist as the predecessor: naming the artist alone is not a back-announce', () => {
  const ALISON = { id: 'alison', title: 'Alison', artist: 'Elvis Costello & The Attractions' };
  // The request is by the removed pick's artist, so its own credit names it.
  assert.equal(
    shouldDropStaleLink({ linkPrev: GOON, introScript: 'Here\'s Elvis Costello & The Attractions with "Alison", for Sam', track: ALISON }, GLASS),
    false,
  );
  // One credit containing the other is the same act.
  assert.equal(
    shouldDropStaleLink({ linkPrev: GOON, introScript: 'Elvis Costello now, with "Alison"', track: { ...ALISON, artist: 'Elvis Costello' } }, GLASS),
    false,
  );
  // The predecessor's TITLE still names it.
  assert.equal(
    shouldDropStaleLink({ linkPrev: GOON, introScript: 'After "Goon Squad", more Elvis Costello with "Alison"', track: ALISON }, GLASS),
    true,
  );
  // A different artist's credit is still a match on the artist.
  assert.equal(
    shouldDropStaleLink({ linkPrev: GOON, introScript: 'That was Elvis Costello & The Attractions. Now Mandalay', track: FLOWERS }, GLASS),
    true,
  );
});

test('a Carol link held across a Carol → Dante show change is dropped', () => {
  assert.equal(
    shouldDropCrossSessionLink({ introKind: 'link', introSessionKey: 'show:bedtime' }, 'show:dante'),
    true,
  );
});

test('a Lucy link is also dropped between her adjacent Dawn Chorus and Get up and Go! shows', () => {
  assert.equal(
    shouldDropCrossSessionLink({ introKind: 'link', introSessionKey: 'show:dawn-chorus' }, 'show:get-up-and-go'),
    true,
  );
});

test('a link remains eligible within its originating show session', () => {
  assert.equal(
    shouldDropCrossSessionLink({ introKind: 'link', introSessionKey: 'show:dawn-chorus' }, 'show:dawn-chorus'),
    false,
  );
});

test('request acknowledgements and legacy links without a session stamp are unaffected', () => {
  assert.equal(
    shouldDropCrossSessionLink({ introKind: 'dj-speak', introSessionKey: 'show:bedtime' }, 'show:dante'),
    false,
  );
  assert.equal(shouldDropCrossSessionLink({ introKind: 'link' }, 'show:dante'), false);
});

const liveHost = { showKey: 'show:relay', personaId: 'p_sara', revision: 3 };

test('an explicit earlier host revision is obsolete even when the persona id returned', () => {
  assert.equal(shouldDropObsoleteHostSpeech({
    introHostSpeech: { showKey: 'show:relay', personaId: 'p_sara', revision: 1 },
  }, liveHost), true);
});

test('current explicit host speech and independent speech remain eligible', () => {
  assert.equal(shouldDropObsoleteHostSpeech({ introHostSpeech: liveHost }, liveHost), false);
  assert.equal(shouldDropObsoleteHostSpeech({
    introHostSpeech: { showKey: 'show:other', personaId: 'p_old', revision: 1 },
  }, liveHost), false, 'cross-show links remain under the existing session-key policy');
  assert.equal(shouldDropObsoleteHostSpeech({ introKind: 'station-id', introPersona: { id: 'p_old' } }, liveHost), false);
});

test('legacy known-author links drop only within the same live show', () => {
  assert.equal(shouldDropObsoleteHostSpeech({
    aiPicked: true, introKind: 'link', requestedBy: null,
    introPersona: { id: 'p_old' }, introSessionKey: 'show:relay',
  }, liveHost), true);
  assert.equal(shouldDropObsoleteHostSpeech({
    aiPicked: true, introKind: 'link', requestedBy: null,
    introPersona: { id: 'p_old' }, introSessionKey: 'show:other',
  }, liveHost), false);
});
