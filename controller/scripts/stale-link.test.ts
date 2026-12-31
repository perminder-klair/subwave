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
import { boundaryCarriesTrackVoice, shouldDropCrossSessionLink, shouldDropObsoleteHostSpeech, shouldDropStaleLink } from '../src/broadcast/queue.js';
import { requestIntroSeesRow, staleLinkNamed } from '../src/broadcast/queue/pure.js';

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

// #2610: a request intro is judged against every row its prompt saw behind
// it (linkSeen: the track on air, then each upcoming AI pick and listener
// request), not only linkPrev. X on air, picks Y and Z queued, then the
// request R.
const PUMP = { id: 'pump', title: 'Pump It Up', artist: 'Nick Lowe' };
const SEEN = [GLASS, GOON, PUMP];
const request = (introScript: string, extra: Record<string, unknown> = {}) =>
  ({ linkPrev: PUMP, linkSeen: SEEN, introScript, track: FLOWERS, ...extra });

test('#2610: a line naming the track that was on air, with two picks played first → dropped, naming it', () => {
  const line = 'That was Thievery Corporation with "The Glass Bead Game", and now Mandalay';
  assert.equal(shouldDropStaleLink(request(line), PUMP), true);
  assert.equal(staleLinkNamed(request(line), PUMP)?.id, GLASS.id, 'the row the line named, for the booth log');
});

test('#2610: a line naming the first queued pick, the last one played first → dropped', () => {
  assert.equal(staleLinkNamed(request('After "Goon Squad", here comes Mandalay'), PUMP)?.id, GOON.id);
});

test('#2610: a line naming the row that really plays first, or nothing behind it → airs', () => {
  assert.equal(shouldDropStaleLink(request('After Nick Lowe\'s "Pump It Up", here comes Mandalay'), PUMP), false);
  assert.equal(shouldDropStaleLink(request('Here comes Mandalay with "Flowers Bloom", just for you'), PUMP), false);
});

test('#2610: the #2595 case still drops when every row is judged', () => {
  // R moved to play next and Z removed: X plays first, and the line names Z.
  assert.equal(staleLinkNamed(request('After "Pump It Up", here comes Mandalay'), GLASS)?.id, PUMP.id);
});

test('#2610: an item without linkSeen (a link, or a request saved before) is judged on linkPrev alone', () => {
  const line = 'That was Thievery Corporation, and now Mandalay';
  assert.equal(shouldDropStaleLink({ linkPrev: PUMP, introScript: line, track: FLOWERS }, PUMP), false);
  assert.equal(shouldDropStaleLink({ linkPrev: PUMP, linkSeen: null, introScript: line, track: FLOWERS }, PUMP), false);
});

test('#2610: the bed decision reads linkSeen through the same guard', () => {
  const line = 'That was Thievery Corporation, and now Mandalay';
  assert.equal(boundaryCarriesTrackVoice(request(line), PUMP), false);
  assert.equal(boundaryCarriesTrackVoice(request('Here comes Mandalay'), PUMP), true);
});

test('#2610: a seen row by the true predecessor\'s artist is named only by its title', () => {
  const CRUEL = { id: 'cruel', title: 'Cruel to Be Kind', artist: 'Nick Lowe' };
  const seen = { linkSeen: [GLASS, CRUEL, PUMP] };
  assert.equal(shouldDropStaleLink(request('Nick Lowe there, and now Mandalay', seen), PUMP), false);
  assert.equal(staleLinkNamed(request('After "Cruel to Be Kind", here comes Mandalay', seen), PUMP)?.id, CRUEL.id);
  // The same rule for linkPrev itself: a request by its artist jumped ahead.
  const LOWE_REQUEST = { id: 'heart', title: 'Heart of the City', artist: 'Nick Lowe' };
  assert.equal(shouldDropStaleLink({ linkPrev: PUMP, introScript: 'More Nick Lowe now', track: FLOWERS }, LOWE_REQUEST), false);
  assert.equal(shouldDropStaleLink({ linkPrev: PUMP, introScript: 'After "Pump It Up", more', track: FLOWERS }, LOWE_REQUEST), true);
});

test('#2610: a seen row by the request\'s own artist is named only by its title', () => {
  const BEAUTIFUL = { id: 'beautiful', title: 'Beautiful', artist: 'Mandalay' };
  const seen = { linkSeen: [GLASS, BEAUTIFUL, PUMP] };
  assert.equal(shouldDropStaleLink(request('More Mandalay now, with "Flowers Bloom"', seen), PUMP), false);
  assert.equal(staleLinkNamed(request('After "Beautiful", more Mandalay', seen), PUMP)?.id, BEAUTIFUL.id);
});

test('#2610: a seen row that is another version of the item\'s own song is not named by its title', () => {
  const COHEN = { id: 'cohen', title: 'Hallelujah', artist: 'Leonard Cohen' };
  const BUCKLEY = { id: 'buckley', title: 'Hallelujah', artist: 'Jeff Buckley' };
  const cover = { linkPrev: PUMP, linkSeen: [GLASS, COHEN, PUMP], track: BUCKLEY };
  assert.equal(shouldDropStaleLink({ ...cover, introScript: 'Here is Jeff Buckley with "Hallelujah"' }, PUMP), false);
  assert.equal(shouldDropStaleLink({ ...cover, introScript: 'Leonard Cohen\'s "Hallelujah", sung by Jeff Buckley' }, PUMP), false,
    'the song\'s writer is its credit, not a back-announce');
  // The other seen rows are still judged.
  assert.equal(staleLinkNamed({ ...cover, introScript: 'That was Thievery Corporation; here is Jeff Buckley' }, PUMP)?.id, GLASS.id);
});

// #2610: a linkSeen row is named only by a whole word. linkPrev keeps the
// substring test it had before, links and request intros alike.
const named = (line: string, row: { id: string; title: string; artist: string }) =>
  shouldDropStaleLink({ linkPrev: PUMP, linkSeen: [row], introScript: line, track: FLOWERS }, PUMP);
const namedAsPrev = (line: string, row: { id: string; title: string; artist: string }) =>
  shouldDropStaleLink({ linkPrev: row, introScript: line, track: FLOWERS }, GLASS);
const RADIOHEAD = { id: 'creep', title: 'Creep', artist: 'Radiohead' };
const SPLIN = { id: 'splin', title: 'Выхода нет', artist: 'Сплин' };
const INFLECTED = [
  ['Po Radioheadu tu máme Mandalay', RADIOHEAD, 'Czech'],
  ['Nach Radioheads Klassiker jetzt Mandalay', RADIOHEAD, 'German'],
  ['Radioheadin jälkeen Mandalay', RADIOHEAD, 'Finnish'],
  ['После Сплина — Mandalay', SPLIN, 'Russian'],
] as const;

test('#2610: linkPrev keeps the substring test — a name with an inflected ending → dropped', () => {
  for (const [line, row, language] of INFLECTED) assert.equal(namedAsPrev(line, row), true, language);
  // So a name inside a longer word still trips it, as before #2610.
  assert.equal(namedAsPrev('Catch the train with Mandalay', { id: 'rain', title: 'Rain', artist: 'Someone Else' }), true);
});

test('#2610: a linkSeen row is matched on whole words, so an inflected name of one airs', () => {
  for (const [line, row, language] of INFLECTED) assert.equal(named(line, row), false, language);
});

test('#2610: linkSeen rows, whole words only — a title inside a longer word does not name it', () => {
  const HOME = { id: 'home', title: 'Home', artist: 'Someone Else' };
  const RAIN = { id: 'rain', title: 'Rain', artist: 'Someone Else' };
  const BLUR = { id: 'song2', title: 'Song 2', artist: 'Blur' };
  assert.equal(named('Catch the train with Mandalay', RAIN), false);
  assert.equal(named('A blurry start to the hour with Mandalay', BLUR), false);
  assert.equal(named('Homeward now with Mandalay', HOME), false);
});

test('#2610: linkSeen rows, whole words still match at spaces, punctuation and every occurrence', () => {
  const HOME = { id: 'home', title: 'Home', artist: 'Someone Else' };
  const HELP = { id: 'help', title: 'Help!', artist: 'The Beatles' };
  assert.equal(named('That was "Home", and now Mandalay', HOME), true);
  assert.equal(named('Homeward bound, but first: home.', HOME), true, 'a later whole occurrence counts');
  assert.equal(named('After Help! here is Mandalay', HELP), true, 'a title ending in punctuation');
  assert.equal(named('The Beatles\' finest, and now Mandalay', HELP), true, 'a possessive');
  assert.equal(named('THAT WAS HOME', HOME), true, 'case is folded');
  // The limit of a word test: a title that is a common word matches the word.
  assert.equal(named('Welcome home, Jas: here comes Mandalay', HOME), true);
});

test('#2610: linkSeen rows, scripts without spaces and a change of script are word edges', () => {
  const GOON_SQUAD = { id: 'goon', title: 'Goon Squad', artist: 'Elvis Costello & The Attractions' };
  const JIHEN = { id: 'jihen', title: '群青日和', artist: '東京事変' };
  assert.equal(named('Goon Squadに続いて、Mandalayです', GOON_SQUAD), true, 'Japanese runs on into the name');
  assert.equal(named('Goon Squad를 들었어요', GOON_SQUAD), true, 'a Korean particle');
  assert.equal(named('我们刚听了東京事変的歌', JIHEN), true, 'a Han name inside a Han line');
  assert.equal(named('שמענו לRadiohead', RADIOHEAD), true, 'a Hebrew particle glued in front');
  assert.equal(named('песня Radioheadа', RADIOHEAD), true, 'a Cyrillic case ending glued after');
  assert.equal(named('Radioheadesque, and now Mandalay', RADIOHEAD), false, 'a Latin ending is the same word');
});

test('#2610: linkSeen takes the AI\'s picks and listener requests, never an operator\'s row', () => {
  assert.equal(requestIntroSeesRow({ aiPicked: true, requestedBy: null }), true, 'an AI pick');
  assert.equal(requestIntroSeesRow({ requestedBy: 'Sam' }), true, 'a listener request');
  assert.equal(requestIntroSeesRow({ requestedBy: 'studio', operator: true }), false, 'an operator\'s track');
  assert.equal(
    requestIntroSeesRow({ requestedBy: 'studio', operator: true, block: { id: 'b', label: 'Adele', index: 1, size: 11 } }),
    false, 'an operator block',
  );
  assert.equal(requestIntroSeesRow({ aiPicked: true, steer: 'steer-1' }), false, 'a steer\'s opening track');
  assert.equal(requestIntroSeesRow({}), false, 'a row nobody queued by name');
  assert.equal(requestIntroSeesRow(null), false);
  // A row recovered from a queue.json written before `operator` reads as it
  // did then: a request.
  assert.equal(requestIntroSeesRow({ requestedBy: 'studio' }), true);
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
