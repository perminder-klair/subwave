// The operator's transition ask (#2511, POST /dj/seam/ask; rules in
// broadcast/seam-ask-policy.ts). What regresses here does so on air, quietly:
//
//  - The press refuses exactly what the drain would take back, with the
//    drain's own strip code, because both read one veto (entryVeto, exitVeto).
//    A press that answered 200 for a sweep the drain then strips tells the desk
//    YOU on a pad that never airs.
//  - The ask lands only on a queued track the drain has not reached: a track
//    no longer queued is `track-changed`, a sent or drained one `handed-over`,
//    and neither changes anything.
//  - Asks ahead: with the next track handed over (the normal state under a
//    pair-aware drain), the ask lands on the row behind it, judged against the
//    row it follows, and the seam read says so (`asksAhead`, `takesAsk`).
//  - An entry ask is for the pair it was pressed on. A queue edit that puts
//    another track ahead of it lapses it (decided 2026-12-08, the conservative
//    reading): no effect airs on a pair the operator did not press it for.
//    An exit ask is the track's own ending and rides the track.
//  - At the drain the operator's side replaces the DJ's flags, while the seam
//    record and the anti-streak ledger keep the DJ's ask, and the variety strip
//    never takes the operator's gesture. Clearing the ask brings the DJ's back.
//  - The seam read credits it per side (`askedBy.entry`/`.exit`, `operatorAsk`),
//    and the press resets auto-return and writes its booth line.
//
// Run: npm test -- seam-ask

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-seam-ask-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const policy = await import('../src/broadcast/seam-ask-policy.js');
const { ENTRY_EFFECTS } = await import('../src/broadcast/queue/pure.js');
const { TRANSITION_EFFECTS } = await import('../src/settings/vocab.js');
const schemas = await import('../src/schemas/transitions.js');
const { queue } = await import('../src/broadcast/queue.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  await http.close();
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await removeTempDir(root);
});

type Track = Record<string, unknown>;

async function seed({ djMode = true, effects = {} as Record<string, boolean> } = {}) {
  await settings.load();
  const personas = settings.get().personas.map((p, i) => (i === 0 ? { ...p, djMode } : p));
  await settings.update({
    personas,
    maxTrackSeconds: 0,
    transitions: { pairDrain: true, effects: { ...Object.fromEntries(TRANSITION_EFFECTS.map(k => [k, true])), ...effects } },
  });
}

/** A track on air and one DJ pick queued behind it, not yet drained. */
function stage(next: Track = {}, { onAir = {} as Track, aiPicked = true, ledger = [] as string[] } = {}) {
  q.current = { track: { id: 'on-air', title: 'On air', artist: 'A', duration: 300, ...onAir }, startedAt: new Date().toISOString() };
  q._recentEffects = [...ledger];
  q._mixApplied = new WeakSet();
  const item = { ...(aiPicked ? { aiPicked: true } : {}), track: { id: 'next', title: 'Next', artist: 'B', duration: 240, ...next } };
  q.upcoming = [item];
  return item as { aiPicked?: boolean; sent?: boolean; stemSeam?: boolean; track: Track };
}

async function ask(body: Record<string, unknown>) {
  const res = await fetch(`${http.url}/dj/seam/ask`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, any> };
}

beforeEach(async () => {
  await seed();
});

// --- the vocabulary ----------------------------------------------------------

test('the mirrored side lists are the queue\'s, and cover every effect once', () => {
  assert.deepEqual([...schemas.SEAM_ENTRY_EFFECTS], [...ENTRY_EFFECTS]);
  assert.deepEqual([...schemas.SEAM_ENTRY_EFFECTS, ...schemas.SEAM_EXIT_EFFECTS].sort(), [...schemas.SEAM_EFFECTS].sort());
  for (const r of schemas.SEAM_ASK_REFUSALS) {
    if (r !== 'track-changed' && r !== 'handed-over') assert.ok(schemas.MIX_DROP_REASONS.includes(r), `${r} is a drain code`);
  }
});

test('the body: a gesture names its side, normal and null take one, a contradiction is refused', () => {
  const ok = (b: unknown) => schemas.seamAskBodySchema.safeParse(b).success;
  assert.ok(ok({ expectId: 'x', effect: 'sweep' }));
  assert.ok(ok({ expectId: 'x', effect: 'washout', side: 'exit' }));
  assert.ok(ok({ expectId: 'x', effect: null, side: 'exit' }));
  assert.ok(ok({ expectId: 'x', effect: 'normal' }));
  assert.ok(!ok({ expectId: 'x', effect: 'sweep', side: 'exit' }), 'sweep is an entry gesture');
  assert.ok(!ok({ expectId: 'x', effect: 'loop', side: 'entry' }), 'loop is an exit gesture');
  assert.ok(!ok({ expectId: 'x', effect: 'reverse' }));
  assert.ok(!ok({ effect: 'sweep' }), 'expectId is required');
  assert.ok(!ok({ expectId: 'x' }), 'effect is required (null clears)');

  assert.equal(policy.askSide('chop'), 'entry');
  assert.equal(policy.askSide('loop'), 'exit');
  assert.equal(policy.askSide('normal'), 'entry');
  assert.equal(policy.askSide(null, 'exit'), 'exit');
});

test('one ask per side: a press sets or clears its own side and keeps the other', () => {
  let a = policy.nextOperatorAsk(undefined, 'entry', 'sweep', null);
  assert.deepEqual(a, { entry: 'sweep' });
  a = policy.nextOperatorAsk(a!, 'exit', 'washout', 'Desk');
  assert.deepEqual(a, { entry: 'sweep', exit: 'washout', by: 'Desk' });
  a = policy.nextOperatorAsk(a!, 'entry', 'blend', null);
  assert.deepEqual(a, { entry: 'blend', exit: 'washout', by: 'Desk' }, 'the latest sender is kept');
  a = policy.nextOperatorAsk(a!, 'entry', null, null);
  assert.deepEqual(a, { exit: 'washout', by: 'Desk' });
  assert.equal(policy.nextOperatorAsk(a!, 'exit', null, null), null, 'no side left: no ask');
});

// --- the press -----------------------------------------------------------------

test('a press lands on the next track, and the seam read credits the operator', async () => {
  const item = stage();
  const res = await ask({ expectId: 'next', effect: 'sweep' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { ok: true, trackId: 'next', side: 'entry', effect: 'sweep', operatorAsk: { entry: 'sweep', entryAfter: 'on-air' } });
  assert.deepEqual(item.track.operatorAsk, { entry: 'sweep', entryAfter: 'on-air' });
  assert.equal(item.track.sweep, undefined, 'the DJ\'s flags are untouched until the drain');

  const exit = await ask({ expectId: 'next', effect: 'washout' });
  assert.equal(exit.status, 200);
  assert.deepEqual(exit.body.operatorAsk, { entry: 'sweep', entryAfter: 'on-air', exit: 'washout' });

  const seam = schemas.seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());
  assert.deepEqual(seam.upcoming[0].askedBy, { entry: 'operator', exit: 'operator' });
  assert.deepEqual(seam.upcoming[0].operatorAsk, { entry: 'sweep', entryAfter: 'on-air', exit: 'washout' });

  const cleared = await ask({ expectId: 'next', effect: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.operatorAsk, { exit: 'washout' }, 'null clears the entry side by default');
  await ask({ expectId: 'next', effect: null, side: 'exit' });
  assert.equal(item.track.operatorAsk, undefined, 'both sides cleared: back to the DJ\'s');
  const after = schemas.seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());
  assert.equal(after.upcoming[0].operatorAsk, undefined);
  assert.equal(after.upcoming[0].askedBy, undefined, 'an undrained pick has no recorded ask to credit');
});

test('the seam read credits each side on its own', () => {
  assert.deepEqual(policy.askedBySide({ exit: 'loop' }, true), { entry: 'dj', exit: 'operator' },
    'an exit ask leaves the DJ\'s entry the DJ\'s');
  assert.deepEqual(policy.askedBySide({ entry: 'normal' }, true), { entry: 'operator', exit: 'dj' });
  assert.deepEqual(policy.askedBySide({ exit: 'washout' }, false), { exit: 'operator' },
    'no DJ credit on a side nobody chose');
  assert.equal(policy.askedBySide(undefined, false), null);
});

test('a drained DJ pick with an operator exit ask reads as split credit', async () => {
  const item = stage({ sweep: true });
  item.track.operatorAsk = { exit: 'washout' };
  queue.applyMixTransition(item as never);
  const seam = schemas.seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());
  assert.deepEqual(seam.upcoming[0].askedBy, { entry: 'dj', exit: 'operator' });
  assert.equal(seam.upcoming[0].transitionAsk, 'sweep');
});

test('a moved queue, a handed-over track and a drained one change nothing', async () => {
  stage();
  let res = await ask({ expectId: 'gone', effect: 'sweep' });
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'track-changed');

  q.upcoming = [];
  res = await ask({ expectId: 'next', effect: 'sweep' });
  assert.equal(res.body.reason, 'track-changed', 'nothing queued');

  const sent = stage();
  sent.sent = true;
  res = await ask({ expectId: 'next', effect: 'sweep' });
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'handed-over');
  assert.equal(sent.track.operatorAsk, undefined);

  const drained = stage();
  q._mixApplied.add(drained);
  res = await ask({ expectId: 'next', effect: null });
  assert.equal(res.body.reason, 'handed-over', 'even a clear: the drain has read the flags');
});

test('the press refuses what the drain would strip, in the drain\'s own code', async () => {
  const locked = { bpm: 120, musicalKey: '8A' };
  const refused = async (reason: string, body: Record<string, unknown>) => {
    const res = await ask({ expectId: 'next', ...body });
    assert.equal(res.status, 409, `${reason}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.reason, reason);
    assert.equal(typeof res.body.error, 'string');
    assert.equal(q.upcoming[0]?.track.operatorAsk, undefined, `${reason} set nothing`);
  };

  stage(locked, { onAir: locked });
  await refused('pair-fit', { effect: 'sweep' });
  const fits = await ask({ expectId: 'next', effect: 'blend' });
  assert.equal(fits.status, 200, 'a locked pair suits a blend');

  stage({}, { onAir: { loop: true } });
  await refused('yields-to-exit', { effect: 'sweep' });
  stage({}, { onAir: { washout: true } });
  await refused('yields-to-exit', { effect: 'dissolve' });

  // A cold ending's 4 s exit is too short a seam for any entry gesture.
  stage({}, { onAir: { crossSec: 4 } });
  await refused('short-canvas', { effect: 'sweep' });
  await refused('short-canvas', { effect: 'chop' });
  assert.equal((await ask({ expectId: 'next', effect: 'washout' })).status, 200, 'the track\'s own exit is another seam');
  stage({}, { onAir: { crossSec: 6 } });
  assert.equal((await ask({ expectId: 'next', effect: 'sweep' })).status, 200, 'six seconds carries it');

  stage({}, { onAir: { showFade: true } });
  await refused('show-boundary', { effect: 'chop' });
  assert.equal((await ask({ expectId: 'next', effect: 'washout' })).status, 200, 'a show-change cut leaves the track\'s own exit');

  const stem = stage();
  stem.stemSeam = true;
  await refused('stem-seam', { effect: 'blend' });

  stage({ bpm: null });
  await refused('no-tempo', { effect: 'loop' });

  stage();
  q.current = null;
  await refused('no-predecessor', { effect: 'sweep' });

  await seed({ effects: { chop: false } });
  stage();
  await refused('switched-off', { effect: 'chop' });

  await seed({ djMode: false });
  stage();
  await refused('dj-mode-off', { effect: 'sweep' });
  const plain = await ask({ expectId: 'next', effect: 'normal' });
  assert.equal(plain.status, 200, 'a plain crossfade needs no effect kit');
});

// --- asks ahead ------------------------------------------------------------------

/** The normal state under a pair-aware drain: a track on air, the next one
 *  handed over, and one more queued behind it that the drain has not reached. */
function stagePair(ahead: Track = {}, { first = {} as Track, onAir = {} as Track } = {}) {
  const held = stage(first, { onAir });
  held.sent = true;
  q._mixApplied.add(held);
  const item = { aiPicked: true, track: { id: 'ahead', title: 'Ahead', artist: 'C', duration: 200, ...ahead } };
  q.upcoming.push(item);
  return { held, item: item as { aiPicked?: boolean; sent?: boolean; stemSeam?: boolean; track: Track } };
}
const seamNow = async () => schemas.seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());

test('with the next track handed over, the ask lands on the row behind it', async () => {
  const { held, item } = stagePair();
  const locked = await ask({ expectId: 'next', effect: 'sweep' });
  assert.equal(locked.body.reason, 'handed-over', 'the handed-over row is still refused');
  assert.equal(held.track.operatorAsk, undefined);

  const res = await ask({ expectId: 'ahead', effect: 'sweep' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { ok: true, trackId: 'ahead', side: 'entry', effect: 'sweep', operatorAsk: { entry: 'sweep', entryAfter: 'next' } });
  assert.deepEqual(item.track.operatorAsk, { entry: 'sweep', entryAfter: 'next' });
  assert.equal((await ask({ expectId: 'ahead', effect: 'loop' })).status, 409, 'its exit is judged on its own tempo: none here');

  const seam = await seamNow();
  assert.equal(seam.asksAhead, true, 'the read says the station takes asks ahead');
  assert.deepEqual(seam.upcoming.map(u => u.takesAsk), [undefined, true], 'and which rows an ask can land on');
  assert.deepEqual(seam.upcoming[1].askedBy, { entry: 'operator' });

  queue.applyMixTransition(item as never);
  assert.equal(item.track.sweep, true, 'the drain arms it against the row it follows');
});

test('an ask ahead is judged against the row it follows, not the track on air', async () => {
  const locked = { bpm: 120, musicalKey: '8A' };
  // The pair (next, ahead) is locked; the track on air is not.
  stagePair(locked, { first: locked });
  assert.equal((await ask({ expectId: 'ahead', effect: 'sweep' })).body.reason, 'pair-fit');
  assert.equal((await ask({ expectId: 'ahead', effect: 'blend' })).status, 200);

  // The handed-over predecessor's armed exit is what the entry yields to.
  stagePair({}, { first: { loop: true } });
  assert.equal((await ask({ expectId: 'ahead', effect: 'sweep' })).body.reason, 'yields-to-exit');
  stagePair({}, { first: { showFade: true } });
  assert.equal((await ask({ expectId: 'ahead', effect: 'chop' })).body.reason, 'show-boundary');
});

test('behind an undrained row, the press reads the exit the operator asked of it', async () => {
  stage({ bpm: 120 });
  const second = { aiPicked: true, track: { id: 'ahead', title: 'Ahead', artist: 'C', duration: 200 } as Track };
  q.upcoming.push(second);
  assert.equal((await ask({ expectId: 'next', effect: 'loop' })).status, 200);
  const res = await ask({ expectId: 'ahead', effect: 'sweep' });
  assert.equal(res.body.reason, 'yields-to-exit', 'the loop asked on the row ahead owns that seam');
  assert.equal(q.upcoming[0].track.loop, undefined, 'read off the ask: the DJ\'s flags are untouched');

  const dj = stage({ loop: true, bpm: 120 });
  q.upcoming.push(second);
  dj.track.operatorAsk = { exit: 'normal' };
  assert.equal((await ask({ expectId: 'ahead', effect: 'sweep' })).status, 200, 'a plain exit asked over the DJ\'s loop frees the seam');
});

test('a track queued twice is named by its open copy', async () => {
  const held = stage();
  held.sent = true;
  const copy = { aiPicked: true, track: { id: 'next', title: 'Next', artist: 'B', duration: 240 } as Track };
  q.upcoming.push(copy);
  const res = await ask({ expectId: 'next', effect: 'sweep' });
  assert.equal(res.status, 200);
  assert.equal(held.track.operatorAsk, undefined);
  assert.deepEqual(copy.track.operatorAsk, { entry: 'sweep', entryAfter: 'next' });

  assert.deepEqual(policy.askTarget([{ id: 'a', handedOver: true }, { id: 'b', handedOver: false }], 'b'), { index: 1 });
  assert.equal(policy.askTarget([{ id: 'a', handedOver: true }], 'a').reason, 'handed-over');
  assert.equal(policy.askTarget([{ id: 'a', handedOver: false }], 'z').reason, 'track-changed');
});

test('a row a queue edit took back is unsent and still handed over', async () => {
  const { held } = stagePair();
  held.sent = false; // takeBackForResend: the drain will send it again
  assert.equal((await ask({ expectId: 'next', effect: 'sweep' })).body.reason, 'handed-over');
  assert.deepEqual((await seamNow()).upcoming.map(u => u.takesAsk), [undefined, true], 'so the read marks it by the drain, not by `sent`');
});

// --- a queue edit after the press ------------------------------------------------

test('an entry ask lapses when another track is put ahead; an exit ask rides the track', async () => {
  const { held, item } = stagePair({ bpm: 120 });
  await ask({ expectId: 'ahead', effect: 'chop' });
  await ask({ expectId: 'ahead', effect: 'loop' });
  assert.deepEqual(item.track.operatorAsk, { entry: 'chop', entryAfter: 'next', exit: 'loop' });

  // A move or a play-next puts another row between them.
  const moved = { track: { id: 'moved', title: 'Moved', artist: 'D', duration: 200 } as Track };
  q.upcoming = [held, moved, item];
  let seam = await seamNow();
  assert.deepEqual(seam.upcoming[2].operatorAsk, { exit: 'loop' }, 'the read stops showing the entry ask');
  assert.deepEqual(seam.upcoming[2].askedBy, { exit: 'operator' });

  // The order comes back before the drain: so does the ask.
  q.upcoming = [held, item];
  seam = await seamNow();
  assert.equal(seam.upcoming[1].operatorAsk?.entry, 'chop');

  // The drain reaches it behind the other track: the entry is the DJ's.
  q.upcoming = [held, moved, item];
  item.track.sweep = true;
  queue.applyMixTransition(item as never);
  assert.equal(item.track.chop, undefined, 'the operator\'s chop airs on no pair it was not pressed for');
  assert.equal(item.track.sweep, true, 'the DJ\'s entry stands');
  assert.equal(item.track.loop, true, 'the exit ask is the track\'s own ending');
  assert.deepEqual(item.track.operatorAsk, { exit: 'loop' });
  assert.equal(item.track.mixDrops, undefined, 'a lapse is not a strip');
});

test('removing the row ahead lapses the entry ask too', async () => {
  const { item } = stagePair();
  await ask({ expectId: 'ahead', effect: 'dissolve' });
  q.upcoming = [item]; // the handed-over row was removed: it now follows the track on air
  const seam = await seamNow();
  assert.equal(seam.upcoming[0].operatorAsk, undefined);
  assert.equal(seam.upcoming[0].takesAsk, true, 'and a new press can land');
  queue.applyMixTransition(item as never);
  assert.equal(item.track.dissolve, undefined);
  assert.equal(item.track.operatorAsk, undefined);
  assert.equal(item.track.djGestures, undefined, 'nothing was overlaid');
});

test('a press after a move replaces the lapsed entry ask, for the new pair', async () => {
  const { held, item } = stagePair();
  await ask({ expectId: 'ahead', effect: 'chop' });
  q.upcoming = [item, held];
  const exit = await ask({ expectId: 'ahead', effect: 'washout' });
  assert.deepEqual(exit.body.operatorAsk, { exit: 'washout' }, 'the lapsed entry goes with the next press');
  const entry = await ask({ expectId: 'ahead', effect: 'sweep' });
  assert.deepEqual(entry.body.operatorAsk, { exit: 'washout', entry: 'sweep', entryAfter: 'on-air' });
});

test('a drained row resent behind another track loses the operator\'s entry gesture', async () => {
  const { held, item } = stagePair();
  item.track.sweep = true;
  await ask({ expectId: 'ahead', effect: 'chop' });
  queue.applyMixTransition(item as never);
  assert.equal(item.track.chop, true);
  // A queue edit takes the row back and moves it; the drain runs it again.
  const moved = { track: { id: 'moved', title: 'Moved', artist: 'D', duration: 200 } as Track };
  q.upcoming = [held, moved, item];
  queue.applyMixTransition(item as never);
  assert.equal(item.track.chop, undefined, 'the pair it was pressed for is gone');
  assert.equal(item.track.sweep, undefined, 'a plain crossfade: the DJ\'s entry went at the overlay');
  assert.equal(item.track.operatorAsk, undefined);

  // Resent in the same place, it keeps it.
  const same = stagePair();
  await ask({ expectId: 'ahead', effect: 'chop' });
  queue.applyMixTransition(same.item as never);
  queue.applyMixTransition(same.item as never);
  assert.equal(same.item.track.chop, true);
});

test('an ask stored before entryAfter never lapses, as before', () => {
  assert.deepEqual(policy.standingAsk({ entry: 'sweep' }, 'anything'), { entry: 'sweep' });
  assert.equal(policy.standingAsk({ entry: 'sweep', entryAfter: 'a' }, 'b'), undefined);
  assert.deepEqual(policy.standingAsk({ entry: 'sweep', entryAfter: 'a', exit: 'loop', by: 'Desk' }, 'b'), { exit: 'loop', by: 'Desk' });
  assert.deepEqual(policy.standingAsk({ entry: 'normal', entryAfter: null }, null), { entry: 'normal', entryAfter: null });
});

// --- the drain -------------------------------------------------------------------

test('at the drain the operator\'s side replaces the DJ\'s, and the record keeps the DJ\'s ask', async () => {
  const item = stage({ sweep: true, washout: true });
  item.track.operatorAsk = { entry: 'chop' };
  queue.applyMixTransition(item as never);
  assert.equal(item.track.chop, true, 'the operator\'s entry gesture is armed');
  assert.equal(item.track.sweep, undefined, 'the DJ\'s entry gesture is replaced');
  assert.equal(item.track.washout, true, 'the side the operator left is the DJ\'s');
  assert.equal(item.track.transitionAsk, 'sweep', 'the seam record keeps what the DJ asked for');
  assert.deepEqual(q._recentEffects, ['sweep'], 'the ledger counts the model\'s choice');
  assert.equal(item.track.mixDrops, undefined, 'an override is not a strip');

  const plain = stage({ washout: true });
  plain.track.operatorAsk = { exit: 'normal' };
  queue.applyMixTransition(plain as never);
  assert.equal(plain.track.washout, undefined, 'normal takes the DJ\'s exit gesture off');
});

test('the variety strip never takes the operator\'s gesture', async () => {
  const item = stage({ sweep: true }, { ledger: ['sweep', 'sweep'] });
  item.track.operatorAsk = { entry: 'sweep' };
  queue.applyMixTransition(item as never);
  assert.equal(item.track.sweep, true);

  const dj = stage({ sweep: true }, { ledger: ['sweep', 'sweep'] });
  queue.applyMixTransition(dj as never);
  assert.equal(dj.track.sweep, undefined, 'the model\'s third sweep is still stripped');
});

test('the drain judges the ask again: a pair that changed since the press is a recorded drop', async () => {
  const locked = { bpm: 120, musicalKey: '8A' };
  const item = stage(locked, { onAir: locked });
  item.track.operatorAsk = { entry: 'sweep' };
  queue.applyMixTransition(item as never);
  assert.equal(item.track.sweep, undefined);
  assert.deepEqual(item.track.mixDrops, [{ effect: 'sweep', reason: 'pair-fit' }]);
});

test('an entry gesture needs six seconds of the previous exit, or the station\'s own crossfade', async () => {
  const short = { crossSec: 4 } as never;
  const fits = () => true;
  for (const kind of ENTRY_EFFECTS) {
    assert.equal(policy.entryVeto(kind, short, fits, 10), 'short-canvas', `${kind} over a 4 s exit`);
    assert.equal(policy.entryVeto(kind, { crossSec: 6 } as never, fits, 10), null, `${kind} over a 6 s exit`);
    // No stamp yet (the drain has not reached the predecessor) or none at all
    // (it airs the station crossfade): nothing to judge.
    assert.equal(policy.entryVeto(kind, {} as never, fits, 10), null);
  }
  // A station that runs 4 s crossfades chose short seams: a seam as long as
  // the station's is not refused for length, a shorter one still is.
  assert.equal(policy.entryVeto('sweep', short, fits, 4), null);
  assert.equal(policy.entryVeto('sweep', { crossSec: 3 } as never, fits, 4), 'short-canvas');
  // The previous exit owning the seam is still the first reason, and the pair
  // is only asked about once the seam has room.
  assert.equal(policy.entryVeto('sweep', { crossSec: 4, loop: true } as never, fits, 10), 'yields-to-exit');
  let asked = false;
  policy.entryVeto('sweep', short, () => { asked = true; return false; }, 10);
  assert.equal(asked, false, 'the pair is not read for a seam already refused');

  // At the drain: the DJ's sweep over a cold ending's 4 s exit is a recorded drop.
  const item = stage({ sweep: true }, { onAir: { crossSec: 4 } });
  queue.applyMixTransition(item as never);
  assert.equal(item.track.sweep, undefined);
  assert.deepEqual(item.track.mixDrops, [{ effect: 'sweep', reason: 'short-canvas' }]);
  assert.equal(schemas.MIX_DROP_REASON_LABELS['short-canvas'], 'Seam too short');
});

test('a resent row keeps what its first pass stripped, as the DJ\'s does', async () => {
  const resend = (operatorAsk?: Record<string, string>) => {
    const item = stage({ sweep: true }, { onAir: { loop: true } });
    if (operatorAsk) item.track.operatorAsk = operatorAsk;
    queue.applyMixTransition(item as never);
    assert.equal(item.track.sweep, undefined, 'the first pass yields to the loop');
    // A queue edit takes the row back and moves it behind a plain track: the
    // drain runs it again, against a neighbour with no loop.
    q.current.track = { id: 'moved', title: 'Moved', artist: 'C', duration: 300 };
    queue.applyMixTransition(item as never);
    return { track: item.track, ledger: [...q._recentEffects] };
  };
  const { track: dj, ledger: djLedger } = resend();
  const { track: op, ledger: opLedger } = resend({ entry: 'sweep' });
  assert.equal(op.sweep, dj.sweep, 'the operator\'s stripped sweep is not armed again');
  assert.equal(op.sweep, undefined);
  assert.deepEqual(op.mixDrops, [{ effect: 'sweep', reason: 'yields-to-exit' }]);
  assert.deepEqual(opLedger, djLedger, 'the ledger counts the resend as it would with no ask');
  assert.deepEqual(djLedger, ['sweep', 'normal']);
});

test('under an ask the ledger counts the DJ\'s choice after the same strips', async () => {
  const ledgerAfter = (operatorAsk?: Record<string, string>) => {
    const item = stage({ sweep: true });
    item.stemSeam = true;
    if (operatorAsk) item.track.operatorAsk = operatorAsk;
    queue.applyMixTransition(item as never);
    return [...q._recentEffects];
  };
  const dj = ledgerAfter();
  assert.deepEqual(ledgerAfter({ exit: 'normal' }), dj, 'a stem-seam strip of the DJ\'s sweep counts alike with an ask');
  assert.deepEqual(dj, ['normal']);
});

test('a row the drain reached before a restart is still handed over', async () => {
  const item = stage({ sweep: true });
  item.track.operatorAsk = { entry: 'chop' };
  queue.applyMixTransition(item as never);
  q._mixApplied = new WeakSet(); // a restart forgets which rows the drain reached
  const res = await ask({ expectId: 'next', effect: 'blend' });
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'handed-over');
});

// --- the record of the press -------------------------------------------------------

test('a press writes its booth line; a refusal writes none', async () => {
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
  const lines = () => (session.getSession() as any).messages.filter((m: any) => m.kind === 'operator' && m.meta?.action === 'transition');
  const count = () => lines().length;
  const before = count();
  stage();
  await ask({ expectId: 'next', effect: 'dissolve' });
  const turns = lines();
  assert.equal(turns.length, before + 1);
  assert.equal(turns.at(-1).text, 'Dissolve into the next track, asked by the operator: "Next" by B');
  assert.equal(turns.at(-1).meta.effect, 'dissolve');
  await ask({ expectId: 'gone', effect: 'sweep' });
  assert.equal(count(), before + 1);

  stagePair();
  await ask({ expectId: 'ahead', effect: 'sweep' });
  assert.equal(lines().at(-1).text, 'Sweep into "Ahead" by C, asked by the operator', 'an ask ahead never says "the next track"');
  await ask({ expectId: 'ahead', effect: null });
  assert.equal(lines().at(-1).text, 'Transition into "Ahead" by C left to the DJ');
});
