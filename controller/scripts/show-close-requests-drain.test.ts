// A show that closes requests meets the queue. POST /request refuses while one
// is on air, but a listener request queued before it starts, or still being
// matched when it starts, would otherwise air inside it. So the drain judges an
// unsent listener request again, on today's forecast, by the clean show's rule,
// and drops one that would air in a closing show, saying so in the booth log.
// Operator pushes and rows the mixer already has stay, and a station with no
// closing show pays nothing. The route half is show-close-requests.test.ts.
// Run: `npm test -- show-close-requests-drain`.

import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-close-requests-drain-'));
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = 'close-requests-drain-mixer.invalid';

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

await settings.load();
await library.load();
const defaults = settings.get();

after(async () => {
  library.shutdown();
  // The queue's debounced persist.
  await new Promise(resolve => setTimeout(resolve, 650));
  await removeTempDir(root);
});

const SONG = { id: 'req', title: 'Harbour Lights', artist: 'The Fixture Band', duration: 240 };
const REMAINING_SEC = 180;

// A real Queue with the on-air clock set, and a takeover by the closing show
// starting `fromSec` from now. `closes: false` is the same show with requests open.
function stage({ fromSec = 0, closes = true } = {}) {
  const now = Date.now();
  setCache({
    ...defaults,
    shows: [{ id: 'set', name: 'Late Set', closeRequests: closes }],
    scheduleOverride: { showId: 'set', startedAt: now + fromSec * 1000, expiresAt: now + 3_600_000 },
  } as never);
  const q = Object.create(queue);
  q.current = { track: { id: 'air', title: 'Air', artist: 'A', duration: 240 }, startedAt: new Date(now - (240 - REMAINING_SEC) * 1000).toISOString() };
  q.upcoming = [];
  q.history = [];
  q.djLog = [];
  q.senderBusy = true;
  return q;
}

async function drain(q: any) {
  q.senderBusy = false;
  await q.drainToLiquidsoap(true);
}
const mixerHolds = (id: string) => existsSync(config.liquidsoap.queueFile)
  && readFileSync(config.liquidsoap.queueFile, 'utf8').includes(`subsonic_id="${id}"`);
const queued = (q: any) => q.upcoming.map((i: any) => i.track.id);
const booth = (q: any) => q.djLog.map((e: any) => e.message as string);

beforeEach(() => rmSync(config.liquidsoap.queueFile, { force: true }));

test('a listener request that would air in a closing show is dropped, and the booth says why', async () => {
  const q = stage();
  await q.push({ track: SONG, requestedBy: 'Robin' });
  await drain(q);
  assert.deepEqual(queued(q), []);
  assert.equal(mixerHolds('req'), false);
  assert.ok(
    booth(q).some((l: string) => /Harbour Lights — The Fixture Band \(listener request for Robin dropped: it would air during "Late Set", which closes requests\)/.test(l)),
    booth(q).join(' | '),
  );
});

test('a request that airs well before the closing show starts stays', async () => {
  // 180s out and the show 900s away: the same look-ahead the clean show uses.
  const q = stage({ fromSec: 900 });
  await q.push({ track: SONG, requestedBy: 'Robin' });
  await drain(q);
  assert.deepEqual(queued(q), ['req']);
  assert.equal(mixerHolds('req'), true);
});

test('a request on a show that keeps requests open is untouched', async () => {
  const q = stage({ closes: false });
  await q.push({ track: SONG, requestedBy: 'Robin' });
  await drain(q);
  assert.deepEqual(queued(q), ['req']);
  assert.equal(mixerHolds('req'), true);
});

test('an operator push on a closing show plays', async () => {
  const q = stage();
  await q.push({ track: SONG, requestedBy: 'studio', operator: true });
  await drain(q);
  assert.deepEqual(queued(q), ['req']);
  assert.equal(mixerHolds('req'), true);
});

test('a request the mixer already has, or is committed to, is left alone', async () => {
  for (const state of [{ sent: true }, { bedded: true }, { pauseDelaySec: 12 }, { lengthPolicyCommitted: true }]) {
    const q = stage();
    await q.push({ track: SONG, requestedBy: 'Robin' });
    Object.assign(q.upcoming[0], state);
    assert.equal(q.closedShowHolding(q.upcoming[0]), null, JSON.stringify(state));
    assert.equal(await q.dropAboveCeiling(q.upcoming[0]), false, JSON.stringify(state));
    assert.deepEqual(queued(q), ['req'], JSON.stringify(state));
  }
});

test('the last check before the write holds a request the show now closes on', async () => {
  const q = stage();
  await q.push({ track: SONG, requestedBy: 'Robin' });
  assert.equal(q.drainIneligible(q.upcoming[0]), true);
  stage({ closes: false });
  assert.equal(q.drainIneligible(q.upcoming[0]), false);
});

test('with no closing show anywhere the check works out no forecast', async () => {
  const q = stage({ closes: false });
  await q.push({ track: SONG, requestedBy: 'Robin' });
  q.airForecastSec = () => assert.fail('a forecast was worked out for a station with no closing show');
  assert.equal(q.closedShowHolding(q.upcoming[0]), null);
});
