// A listener request's intro that names the row it queued behind is dropped
// when a queue edit takes that row away before the request airs (#2595).
//
// The case seen live: a request queued behind a station pick had its intro
// written naming that pick ("as we wash out from 'Goon Squad'…"). The request
// was moved to play next (POST /dj/queue/move) and the pick removed
// (DELETE /dj/queue/:trackId with qid + expectRev); the intro then aired over
// the request, back-announcing a track that never played. push() now stamps a
// request intro's linkPrev with the row it queues behind, so airIntro's
// shouldDropStaleLink covers it as it covers a pick's link.
//
// #2607: the row is the one ahead when the intro's PROMPT is built, not when
// the request lands. Model calls are slow, and a station pick queued while the
// intro is written would otherwise become the stamp, so a line naming the
// row before it aired straight after a track it never mentioned. Both request
// seams (the stateless routes' generateQueuedRequestIntro and the agent's
// runRequest) read queue.requestIntroAhead() up front and hand it on.
//
// #2610: the same read gives linkSeen, the other rows the prompt shows behind
// the request: the track on air and each upcoming AI pick and listener
// request. The request agent is shown the track on air and every queued pick's
// note, so with two picks queued an intro back-announcing the track on air
// ("that was X, and now…") aired after the second pick: only linkPrev was
// judged. An operator's rows (a track, a block, a steer's opening tracks) are
// never shown, so they stay out, or a line saying a common word one of their
// titles is ("hello", "tonight") would be dropped.
//
// Driven over HTTP against the real dj router, as scripts/queue-edit.test.ts
// is, with a fake Liquidsoap answering the mixer's telnet commands.
//
// Run: npm test -- request-intro-stale-link

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';
import { deferred } from './test-utils/async.js';

// A fake Liquidsoap with an empty dj_queue: every row here is unsent.
const mixer = createServer(socket => socket.once('data', () => socket.end('OK\r\nEND\r\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-request-intro-stale-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { queue } = await import('../src/broadcast/queue.js');
const mode = await import('../src/broadcast/station-mode.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { generateQueuedRequestIntro } = await import('../src/broadcast/request-intro.js');
const { requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const { runRequest } = await import('../src/broadcast/dj-agent.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
const realSpeak = q._speak;
const realRequestRun = requestAgent.run;
let spoken: string[] = [];

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  q._speak = realSpeak;
  requestAgent.run = realRequestRun;
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await removeTempDir(root);
});

const GLASS = { id: 'glass', title: 'The Glass Bead Game', artist: 'Thievery Corporation', duration: 240 };
const GOON = { id: 'goon', title: 'Goon Squad', artist: 'Elvis Costello & The Attractions', duration: 200 };
const FLOWERS = { id: 'flowers', title: 'Flowers Bloom', artist: 'Mandalay', duration: 260 };
const PUMP = { id: 'pump', title: 'Pump It Up', artist: 'Nick Lowe', duration: 200 };
// An operator block's rows, whose names are common words.
const HELLO = { id: 'hello', title: 'Hello', artist: 'Adele', duration: 295 };
const TONIGHT = { id: 'tonight', title: 'Tonight', artist: 'Kings of Leon', duration: 240 };
const JUPITER = { id: 'jupiter', title: 'Drops of Jupiter', artist: 'Train', duration: 260 };
const FORWARD_LINE = 'Here comes Mandalay with "Flowers Bloom", just for you, Jas.';
const ISSUE_LINE = 'And now, as we gently wash out from Elvis Costello\'s spirited "Goon Squad", here comes Mandalay with "Flowers Bloom".';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(() => {
  requestAgent.run = realRequestRun;
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.senderBusy = false;
  queue.pickerBusy = false;
  queue.upcoming = [];
  queue.history = [];
  queue.current = { track: GLASS } as any;
  spoken = [];
  // Record what reaches TTS, then stop there: the line was not dropped.
  q._speak = async (text: string) => { spoken.push(text); throw new Error('stop at TTS'); };
});

/** GLASS on air, the station's GOON queued, then a listener's FLOWERS behind it. */
async function stageIssue(introScript: string) {
  assert.ok(await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true }) > 0);
  assert.ok(await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript }) > 0);
  const request = queue.upcoming.find(i => i.track.id === FLOWERS.id)!;
  return request;
}

/** Play the request next, then remove the pick it jumped: the sidecar's two edits. */
async function moveNextAndRemovePick(request: any) {
  const moved = await call('POST', '/dj/queue/move', { qid: request.qid, to: 'next', expectRev: queue.queueRevision() });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const pick = queue.upcoming.find(i => i.track.id === GOON.id)!;
  const removed = await call('DELETE', `/dj/queue/${GOON.id}?qid=${pick.qid}&expectRev=${queue.queueRevision()}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(queue.upcoming.map(i => i.track.id), [FLOWERS.id]);
}

test('push() stamps a request intro with the row it queued behind', async () => {
  const request = await stageIssue(ISSUE_LINE);
  assert.deepEqual(request.linkPrev, { id: GOON.id, title: GOON.title, artist: GOON.artist });
});

test('a request queued with nothing ahead of it takes the track on air', async () => {
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: 'Here is Mandalay.' });
  assert.deepEqual(queue.upcoming[0].linkPrev, { id: GLASS.id, title: GLASS.title, artist: GLASS.artist });
});

test('no script, an operator row, or a caller\'s own linkPrev: no request stamp', async () => {
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request' });
  assert.equal(queue.upcoming.at(-1)!.linkPrev, null, 'a bare request claims nothing');
  assert.equal(queue.upcoming.at(-1)!.linkSeen, null);
  queue.upcoming = [];
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'studio', operator: true, introScript: 'Here is Mandalay.' });
  assert.equal(queue.upcoming.at(-1)!.linkPrev, null, 'an operator\'s line is exempt');
  assert.equal(queue.upcoming.at(-1)!.linkSeen, null);
  queue.upcoming = [];
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', introScript: 'Here is Mandalay.', linkPrev: GLASS });
  assert.equal(queue.upcoming.at(-1)!.linkPrev!.id, GLASS.id, 'an explicit linkPrev wins');
  assert.equal(queue.upcoming.at(-1)!.linkSeen, null, 'and is judged alone, as a caller from before #2610 was');
});

test('#2610: a request queued with no linkPrev of its own takes the rows its prompt is shown as linkSeen', async () => {
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: PUMP as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: 'Here is Mandalay.' });
  const request = queue.upcoming.at(-1)!;
  assert.equal(request.linkPrev!.id, PUMP.id);
  assert.deepEqual(request.linkSeen!.map(row => row.id), [GLASS.id, GOON.id, PUMP.id]);
  assert.deepEqual(request.linkSeen![0], { id: GLASS.id, title: GLASS.title, artist: GLASS.artist }, 'slimmed to what the guard reads');
});

test('#2595: moved to play next, the pick it named removed → the intro is dropped', async () => {
  const request = await stageIssue(ISSUE_LINE);
  await moveNextAndRemovePick(request);
  // GLASS ends and FLOWERS starts: what played before it is GLASS.
  await queue.airIntro(request, GLASS as any);
  assert.deepEqual(spoken, [], 'the stale back-announce never reached TTS');
  assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /Dropped stale link before "Flowers Bloom" — it named "Goon Squad"/.test(e.message)),
    'the booth log says why');
});

test('the same edits with a forward-only request intro → the intro airs', async () => {
  const request = await stageIssue('Here comes Mandalay with "Flowers Bloom", just for you, Jas.');
  await moveNextAndRemovePick(request);
  await queue.airIntro(request, GLASS as any);
  assert.equal(spoken.length, 1, 'the line went on to TTS');
});

test('no edits: the request airs after the pick it named → the intro airs', async () => {
  const request = await stageIssue(ISSUE_LINE);
  await queue.airIntro(request, GOON as any);
  assert.equal(spoken.length, 1, 'the back-announce is true, so it airs');
});

// --- #2607: the row ahead is read when the prompt is built ---

/** The station's GOON queued ahead; the intro's prompt is built against it. */
async function queueThePickTheModelSees() {
  assert.ok(await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true }) > 0);
}

/** The pick cycle lands PUMP while the model is still writing. */
async function queueAPickWhileWriting() {
  assert.ok(await queue.push({ track: PUMP as any, intent: 'ai pick', aiPicked: true }) > 0);
}

function requestRow() {
  return queue.upcoming.find(i => i.track.id === FLOWERS.id)!;
}

function contextForPrompts() {
  return {
    at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' },
    weather: null, festival: null, dominantMood: 'calm', activeShow: null,
  } as any;
}

test('#2607: requestIntroAhead\'s linkPrev is the last upcoming row, else the track on air', async () => {
  assert.deepEqual(queue.requestIntroAhead().linkPrev, { id: GLASS.id, title: GLASS.title, artist: GLASS.artist });
  await queueThePickTheModelSees();
  assert.deepEqual(queue.requestIntroAhead().linkPrev, { id: GOON.id, title: GOON.title, artist: GOON.artist });
  queue.upcoming = [];
  queue.current = null;
  assert.equal(queue.requestIntroAhead().linkPrev, null);
});

test('#2610: requestIntroAhead\'s linkSeen is the track on air, then each upcoming AI pick and listener request', async () => {
  assert.deepEqual(queue.requestIntroAhead().linkSeen.map(row => row.id), [GLASS.id]);
  await queueThePickTheModelSees();
  await queue.push({ track: HELLO as any, requestedBy: 'studio', operator: true, allowDuplicate: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Sam', intent: 'listener request' });
  await queue.push({ track: TONIGHT as any, intent: 'ai pick', aiPicked: true, steer: 'steer-1' });
  await queueAPickWhileWriting();
  assert.deepEqual(queue.requestIntroAhead().linkSeen.map(row => row.id), [GLASS.id, GOON.id, FLOWERS.id, PUMP.id],
    'an operator\'s track and a steer\'s opening track are not shown to the prompt');
  queue.upcoming = queue.upcoming.filter(i => i.track.id !== PUMP.id);
  assert.equal(queue.requestIntroAhead().linkPrev!.id, TONIGHT.id, 'linkPrev is the row ahead, whatever queued it');
  queue.upcoming = [];
  await queueThePickTheModelSees();
  await queueAPickWhileWriting();
  queue.history = [{ track: FLOWERS } as any];
  assert.ok(!queue.requestIntroAhead().linkSeen.some(row => row.id === FLOWERS.id), 'recently played tracks stay out');
  queue.upcoming = [];
  queue.current = null;
  assert.deepEqual(queue.requestIntroAhead().linkSeen, []);
});

test('#2607: a pick queued after the prompt, with the push-time stamp → linkPrev vouches for it, linkSeen still drops the line', async () => {
  await queueThePickTheModelSees();
  await queueAPickWhileWriting();
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: ISSUE_LINE });
  assert.equal(requestRow().linkPrev!.id, PUMP.id, 'push() alone vouches for the row it lands behind');
  await queue.airIntro(requestRow(), PUMP as any);
  // Before #2610 this aired: linkPrev was the only row judged. The fallback's
  // linkSeen holds the pick the line named, so it no longer does; every
  // request path still passes the rows its prompt saw.
  assert.deepEqual(spoken, []);
  assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /it named "Goon Squad" but "Pump It Up" actually played first/.test(e.message)));
});

test('#2607: the same race with the prompt-time row passed → the stale line is dropped', async () => {
  await queueThePickTheModelSees();
  const { linkPrev } = queue.requestIntroAhead();
  await queueAPickWhileWriting();
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: ISSUE_LINE, linkPrev });
  assert.equal(requestRow().linkPrev!.id, GOON.id);
  await queue.airIntro(requestRow(), PUMP as any);
  assert.deepEqual(spoken, []);
  assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /it named "Goon Squad" but "Pump It Up" actually played first/.test(e.message)));
});

describe('#2607: the request seams read the row ahead before the model writes', () => {
  beforeEach(async () => {
    await settings.load();
    await settings.update({ tts: { enabled: true }, llm: { pickerAgent: true } } as never);
    session.start(contextForPrompts());
  });

  /** The stateless routes' seam, then the push exactly as routes/request.ts makes it. */
  async function statelessRequest(line: string) {
    await queueThePickTheModelSees();
    const writing = deferred<string>();
    let prompted = false;
    const pending = generateQueuedRequestIntro(
      { track: FLOWERS, context: contextForPrompts(), requestedBy: 'Jas' },
      'play Mandalay',
      async () => { prompted = true; return writing.promise; },
    );
    while (!prompted) await new Promise(resolve => setImmediate(resolve));
    await queueAPickWhileWriting();
    writing.resolve(line);
    const intro = await pending;
    assert.equal(intro.introScript, line);
    assert.ok(await queue.push({
      track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: intro.introScript,
      introKind: 'dj-speak', introPersona: intro.introPersona, introHostSpeech: intro.introHostSpeech,
      linkPrev: intro.linkPrev, linkSeen: intro.linkSeen,
    }) > 0);
    return requestRow();
  }

  test('stateless: a pick queued while the intro is written → the stale intro is dropped', async () => {
    const request = await statelessRequest(ISSUE_LINE);
    assert.equal(request.linkPrev!.id, GOON.id, 'the row the prompt was built against');
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, [], 'the back-announce of Goon Squad never follows Pump It Up');
  });

  test('stateless: the same race with a forward-only intro → the intro airs', async () => {
    const request = await statelessRequest(FORWARD_LINE);
    await queue.airIntro(request, PUMP as any);
    assert.equal(spoken.length, 1);
  });

  test('both route pushes hand on the rows the intro seam captured', () => {
    const route = readFileSync(join(process.cwd(), 'src/routes/request.ts'), 'utf8');
    assert.equal(route.match(/linkPrev: generatedIntro\.linkPrev/g)?.length, 2);
    assert.equal(route.match(/linkSeen: generatedIntro\.linkSeen/g)?.length, 2);
  });

  /** The agent path, with the model call held open while a pick lands. */
  async function agentRequest(line: string) {
    await queueThePickTheModelSees();
    const model = deferred<any>();
    let running = false;
    requestAgent.run = async () => { running = true; return model.promise; };
    const pending = runRequest(queue, { requester: 'Jas', text: 'play Mandalay' });
    while (!running) await new Promise(resolve => setImmediate(resolve));
    await queueAPickWhileWriting();
    model.resolve({
      object: { kind: 'track', id: FLOWERS.id, ack: 'Found it.', intro: line },
      steps: 1, toolCalls: [], extras: { seen: new Map([[FLOWERS.id, FLOWERS]]) },
    });
    await pending;
    const request = requestRow();
    assert.ok(request, 'the request was queued');
    return request;
  }

  test('agent: a pick queued during the run → the stale intro is dropped', async () => {
    const request = await agentRequest(ISSUE_LINE);
    assert.equal(request.linkPrev!.id, GOON.id, 'the row the run\'s prompt was built against');
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, []);
  });

  test('agent: the same race with a forward-only intro → the intro airs', async () => {
    const request = await agentRequest(FORWARD_LINE);
    await queue.airIntro(request, PUMP as any);
    assert.equal(spoken.length, 1);
  });
});

// --- #2610: the intro is judged against every row its prompt saw behind it ---

// GLASS (X) on air, the station's GOON (Y) and PUMP (Z) queued, then FLOWERS
// (R). The agent's tail names the track on air and its window carries every
// queued pick's note, so the line can name any of them.
const NAMES_ON_AIR = 'That was Thievery Corporation with "The Glass Bead Game", and now, for Jas, here comes Mandalay with "Flowers Bloom".';
const NAMES_FIRST_PICK = 'After Elvis Costello\'s "Goon Squad", here comes Mandalay with "Flowers Bloom" for Jas.';
const NAMES_LAST_PICK = 'After Nick Lowe\'s "Pump It Up", here comes Mandalay with "Flowers Bloom" for Jas.';

describe('#2610: a request intro naming a row its prompt saw behind it', () => {
  beforeEach(async () => {
    await settings.load();
    await settings.update({ tts: { enabled: true }, llm: { pickerAgent: true } } as never);
    session.start(contextForPrompts());
  });

  async function queueTwoPicks() {
    assert.ok(await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true }) > 0);
    assert.ok(await queue.push({ track: PUMP as any, intent: 'ai pick', aiPicked: true }) > 0);
  }

  /** An operator block of three tracks, then the station's picks behind it. */
  async function queueABlockThen(...picks: (typeof PUMP)[]) {
    const block = [HELLO, TONIGHT, JUPITER];
    for (const [index, track] of block.entries()) {
      assert.ok(await queue.push({
        track: track as any, requestedBy: 'studio', operator: true, allowDuplicate: true,
        block: { id: 'block-1', label: 'Operator block', index: index + 1, size: block.length },
      }) > 0);
    }
    for (const pick of picks) assert.ok(await queue.push({ track: pick as any, intent: 'ai pick', aiPicked: true }) > 0);
  }

  /** The agent path with both picks queued before the run. */
  async function agentRequestBehindTwoPicks(line: string) {
    return agentRequestBehind(line, queueTwoPicks);
  }

  async function agentRequestBehind(line: string, queueAhead: () => Promise<void>) {
    await queueAhead();
    let messages: any[] = [];
    requestAgent.run = async (args: any) => {
      messages = args.messages;
      return {
        object: { kind: 'track', id: FLOWERS.id, ack: 'Found it.', intro: line },
        steps: 1, toolCalls: [], extras: { seen: new Map([[FLOWERS.id, FLOWERS]]) },
      } as any;
    };
    await runRequest(queue, { requester: 'Jas', text: 'play Mandalay' });
    const request = requestRow();
    assert.ok(request, 'the request was queued');
    assert.equal(request.introScript, line, 'the line reached the row as written');
    return { request, tail: String(messages.at(-1)?.content ?? '') };
  }

  test('agent: the prompt names the track on air while two picks sit ahead', async () => {
    const { request, tail } = await agentRequestBehindTwoPicks(NAMES_ON_AIR);
    assert.match(tail, /currently playing "The Glass Bead Game" by Thievery Corporation/);
    assert.deepEqual(queue.upcoming.map(i => i.track.id), [GOON.id, PUMP.id, FLOWERS.id]);
    assert.equal(request.linkPrev!.id, PUMP.id);
    assert.deepEqual(request.linkSeen!.map(row => row.id), [GLASS.id, GOON.id, PUMP.id]);
  });

  test('agent: "that was X" with Y and Z played first → dropped, and the booth log names X', async () => {
    const { request } = await agentRequestBehindTwoPicks(NAMES_ON_AIR);
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, [], 'the back-announce of the earlier track never reached TTS');
    assert.ok(queue.djLog.some(e => e.kind === 'link-skip'
      && /it named "The Glass Bead Game" but "Pump It Up" actually played first/.test(e.message)),
    'the booth line names the row the line named, not linkPrev');
  });

  test('agent: a line naming Y, the first queued pick, with Z played first → dropped', async () => {
    const { request } = await agentRequestBehindTwoPicks(NAMES_FIRST_PICK);
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, []);
    assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /it named "Goon Squad"/.test(e.message)));
  });

  test('agent: a line naming Z, the track that really plays first → airs', async () => {
    const { request } = await agentRequestBehindTwoPicks(NAMES_LAST_PICK);
    await queue.airIntro(request, PUMP as any);
    assert.equal(spoken.length, 1);
  });

  test('agent: a forward-only line → airs', async () => {
    const { request } = await agentRequestBehindTwoPicks(FORWARD_LINE);
    await queue.airIntro(request, PUMP as any);
    assert.equal(spoken.length, 1);
  });

  test('stateless: the intro seam captures every row ahead, and "that was X" is dropped', async () => {
    await queueTwoPicks();
    const intro = await generateQueuedRequestIntro(
      { track: FLOWERS, context: contextForPrompts(), requestedBy: 'Jas' },
      'play Mandalay',
      async () => NAMES_ON_AIR,
    );
    assert.deepEqual(intro.linkSeen.map(row => row.id), [GLASS.id, GOON.id, PUMP.id]);
    assert.ok(await queue.push({
      track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: intro.introScript,
      introKind: 'dj-speak', introPersona: intro.introPersona, introHostSpeech: intro.introHostSpeech,
      linkPrev: intro.linkPrev, linkSeen: intro.linkSeen,
    }) > 0);
    await queue.airIntro(requestRow(), PUMP as any);
    assert.deepEqual(spoken, []);
  });

  // An operator block is never shown to the request prompt, so a common word
  // that is one of its titles or credits does not drop the line.
  for (const [line, word] of [
    ['Hello Jas, here comes Mandalay with "Flowers Bloom".', 'Adele\'s "Hello"'],
    ['Something special tonight, Jas: Mandalay with "Flowers Bloom".', 'Kings of Leon\'s "Tonight"'],
    ['The request train keeps rolling, Jas: here is Mandalay with "Flowers Bloom".', 'Train'],
  ] as const) {
    test(`agent: an operator block holding ${word} queued ahead → "${line.slice(0, 24)}…" airs`, async () => {
      const { request } = await agentRequestBehind(line, () => queueABlockThen(PUMP));
      assert.equal(request.linkPrev!.id, PUMP.id);
      assert.deepEqual(request.linkSeen!.map(row => row.id), [GLASS.id, PUMP.id], 'the block\'s rows stay out');
      await queue.airIntro(request, PUMP as any);
      assert.equal(spoken.length, 1, 'the line went on to TTS');
    });
  }

  test('agent: a queued AI pick behind an operator block still counts → dropped', async () => {
    const { request } = await agentRequestBehind(NAMES_FIRST_PICK, () => queueABlockThen(GOON, PUMP));
    assert.deepEqual(request.linkSeen!.map(row => row.id), [GLASS.id, GOON.id, PUMP.id]);
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, []);
    assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /it named "Goon Squad"/.test(e.message)));
  });

  test('agent: another listener\'s queued request still counts → dropped', async () => {
    const BEAUTIFUL = { id: 'beautiful', title: 'Beautiful Day', artist: 'U2', duration: 246 };
    const { request } = await agentRequestBehind('After U2\'s "Beautiful Day", here comes Mandalay with "Flowers Bloom" for Jas.', async () => {
      assert.ok(await queue.push({ track: BEAUTIFUL as any, requestedBy: 'Sam', intent: 'listener request' }) > 0);
      assert.ok(await queue.push({ track: PUMP as any, intent: 'ai pick', aiPicked: true }) > 0);
    });
    assert.deepEqual(request.linkSeen!.map(row => row.id), [GLASS.id, BEAUTIFUL.id, PUMP.id]);
    await queue.airIntro(request, PUMP as any);
    assert.deepEqual(spoken, []);
  });

  test('a request saved before #2610 (no linkSeen) is judged on linkPrev alone', async () => {
    const { request } = await agentRequestBehindTwoPicks(NAMES_ON_AIR);
    delete request.linkSeen;
    await queue.airIntro(request, PUMP as any);
    assert.equal(spoken.length, 1, 'today\'s behaviour, the gap #2610 closes for new rows');
  });

  test('taking the line off the row clears linkSeen with linkPrev', async () => {
    const { request } = await agentRequestBehindTwoPicks(NAMES_ON_AIR);
    (queue as any).clearLink(request);
    assert.equal(request.linkPrev, null);
    assert.equal(request.linkSeen, null);
  });
});
