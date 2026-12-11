// A request ledger that cannot be written at boot must not stop the controller:
// reconcileRequestLedgerAtBoot() warns, keeps the replacement journal on disk for
// the next boot, and closes only Alexa admission (routes/request.ts).
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, mock } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'request-ledger-boot-'));
process.env.STATE_DIR = stateDir;
globalThis.fetch = async () => new Response(null, { status: 503 });

const previousId = 'boot-alexa-previous';
const stagedId = 'boot-alexa-staged';
const identity = 'boot-hashed-alexa-identity';
const ledgerFile = join(stateDir, 'request-ledger.json');
writeFileSync(ledgerFile, JSON.stringify({
  version: 2,
  salt: 'boot-test-salt',
  records: [
    { id: previousId, createdAt: 1, updatedAt: 2, status: 'resolved', source: 'alexa', requester: 'anon', text: 'old request', alexaIdentity: identity },
    { id: stagedId, createdAt: 3, updatedAt: 3, status: 'pending', source: 'alexa', requester: 'anon', text: 'replacement request' },
  ],
  latestAlexa: { [identity]: previousId },
  replacementRecoveries: {
    [stagedId]: { previousId, replacementId: stagedId, identity },
  },
}, null, 2) + '\n');

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const ledger = await import('../src/broadcast/request-ledger.js');
const {
  reconcileRequestLedgerAtBoot, submitListenerRequest, replaceLatestAlexaRequest,
} = await import('../src/routes/request.js');

after(async () => {
  chmodSync(stateDir, 0o755);
  await removeTempDir(stateDir);
});

const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;

test('a ledger write that fails at boot closes only Alexa admission and keeps the journal', { skip: runningAsRoot && 'root ignores directory permissions' }, async () => {
  await settings.load();
  await settings.update({
    requests: { enabled: true, perIpHourlyCap: 8, globalHourlyCap: 50, onePendingPerIp: true, maxPending: 6 },
    llm: { pauseWhenEmpty: false },
  });
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.history = [];
  queue.current = null;
  const journalBefore = readFileSync(ledgerFile, 'utf8');

  // The atomic write stages a temp file beside the ledger, so a read-only state
  // dir fails it the way a full or read-only volume would.
  chmodSync(stateDir, 0o555);
  let settled: boolean;
  try {
    settled = await reconcileRequestLedgerAtBoot();
  } finally {
    chmodSync(stateDir, 0o755);
  }
  assert.equal(settled, false, 'boot reports the ledger as unsettled instead of throwing');

  assert.equal(readFileSync(ledgerFile, 'utf8'), journalBefore, 'the journal on disk is untouched for the next boot');
  assert.equal(ledger.get(stagedId)?.status, 'pending', 'the in-memory ledger rolled back with the failed write');
  assert.equal(ledger.latestForAlexa(identity)?.id, previousId);

  const alexa = await submitListenerRequest({ text: 'A song please', name: '', ip: `alexa:${identity}`, source: 'alexa', alexaIdentity: identity });
  assert.equal(alexa.accepted, false);
  assert.equal(!alexa.accepted && alexa.statusCode, 503);
  const replace = await replaceLatestAlexaRequest(identity, 'Another song');
  assert.equal(replace.accepted, false);
  assert.equal(!replace.accepted && replace.statusCode, 503);

  mock.method(requestAgent, 'run', async () => {
    const id = 'boot-web-song';
    const track = { id, artist: 'River Band', title: id, duration: 180 };
    return { object: { kind: 'track', id, ack: 'Found it.', intro: '' }, steps: 1, toolCalls: [], extras: { seen: new Map([[id, track]]) } };
  });
  try {
    const web = await submitListenerRequest({ text: 'A song please', name: '', ip: '203.0.113.20', source: 'browser' });
    assert.equal(web.accepted, true, 'web listener requests stay open');
    if (web.accepted) assert.equal((await web.completion).success, true);
  } finally {
    mock.restoreAll();
  }
});

test('a later boot that can write settles the kept journal and reopens Alexa admission', async () => {
  assert.equal(await reconcileRequestLedgerAtBoot(), true);
  const stored = JSON.parse(readFileSync(ledgerFile, 'utf8'));
  assert.deepEqual(stored.replacementRecoveries, {});
  assert.equal(ledger.get(stagedId)?.status, 'interrupted');
  assert.equal(ledger.latestForAlexa(identity)?.id, previousId);

  mock.method(requestAgent, 'run', async () => {
    const id = 'boot-alexa-song';
    const track = { id, artist: 'River Band', title: id, duration: 180 };
    return { object: { kind: 'track', id, ack: 'Found it.', intro: '' }, steps: 1, toolCalls: [], extras: { seen: new Map([[id, track]]) } };
  });
  try {
    const alexa = await submitListenerRequest({ text: 'A song please', name: '', ip: 'alexa:boot-second', source: 'alexa', alexaIdentity: 'boot-second' });
    assert.equal(alexa.accepted, true, 'Alexa admission is open again');
    if (alexa.accepted) assert.equal((await alexa.completion).phase, 'queued');
  } finally {
    mock.restoreAll();
  }
});
