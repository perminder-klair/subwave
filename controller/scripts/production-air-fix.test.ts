import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-production-air-fix-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { generateBanter, banterFallbackReason } =
  await import('../src/llm/internal/prompts/banter.js');
const { completeProgrammeExchange } =
  await import('../src/broadcast/programme-exchange-policy.js');
const { linkDeferredBy, pendingTalkYieldsLink } =
  await import('../src/broadcast/track-link-priority.js');
const { exchangeDeliveryDeadline, PROGRAMME_INTRO_COMPLETE_BUDGET_MS, PROGRAMME_OUTRO_BUDGET_MS } =
  await import('../src/broadcast/exchange-delivery-policy.js');

const host = { id: 'host', name: 'Host', language: 'en', soul: 'Warm host' };
const guest = { id: 'guest', name: 'Guest', language: 'en', soul: 'Curious guest' };

test('trackLinkEvery=1 is written, loaded and exposed as the effective value', async () => {
  await settings.load();
  await settings.update({ djBehaviour: { trackLinkEvery: 1 } } as never);
  assert.equal(settings.get().djBehaviour.trackLinkEvery, 1);

  setCache(null);
  await settings.load();
  assert.equal(settings.get().djBehaviour.trackLinkEvery, 1);
});

test('a three-line programme exchange is complete only with host-open, guest, host-close', () => {
  const valid = [
    { persona: host, text: 'Welcome to the show.' },
    { persona: guest, text: 'Here is our question.' },
    { persona: host, text: 'Let us begin.' },
  ];
  assert.equal(completeProgrammeExchange(valid, host.id), true);
  assert.equal(completeProgrammeExchange(valid.slice(1), host.id), false);
  assert.equal(completeProgrammeExchange([
    valid[0],
    { persona: host, text: 'Another host line.' },
    valid[2],
  ], host.id), false);
});

test('invalid structured banter JSON retries once with a strict schema, then falls back to host', async () => {
  const calls: any[] = [];
  const lines = await generateBanter(
    { host, guests: [guest], show: null, current: null, context: null },
    { request: async (request: any) => {
      calls.push(request);
      throw new Error('invalid structured JSON');
    } },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].kind, 'generateBanterStrictRetry');
  assert.match(calls[1].prompt, /strict schema-valid JSON only/i);
  assert.equal(lines?.length, 1);
  assert.equal(lines?.[0].persona.id, host.id);
  assert.match(lines?.[0].text || '', /music continues/i);
  assert.match(banterFallbackReason(lines) || '', /structured-json-retry-failed/);
});

test('only mandatory programme speech can defer a due track link', () => {
  assert.equal(linkDeferredBy('station-id'), false);
  assert.equal(linkDeferredBy('banter'), false);
  assert.equal(linkDeferredBy('programme-feature'), false);
  assert.equal(pendingTalkYieldsLink('programme-intro'), true);
  assert.equal(pendingTalkYieldsLink('programme-outro'), true);
});

test('programme outro owns an independent realistic delivery deadline', () => {
  const at = 1_000;
  assert.equal(
    exchangeDeliveryDeadline('programme-outro', at).completeByMs - at,
    PROGRAMME_OUTRO_BUDGET_MS,
  );
  assert.ok(PROGRAMME_OUTRO_BUDGET_MS > 45_000);
});

test('programme intro allows a co-hosted remote render and retry', () => {
  const at = 1_000;
  assert.equal(
    exchangeDeliveryDeadline('programme-intro', at).completeByMs - at,
    PROGRAMME_INTRO_COMPLETE_BUDGET_MS,
  );
  assert.ok(PROGRAMME_INTRO_COMPLETE_BUDGET_MS >= 120_000);
});

test('deferred switch waits for outro then natural final-track end', async () => {
  session.start({
    at: new Date().toISOString(),
    time: { period: 'day', vibe: 'day', mood: 'calm' },
    weather: null,
    festival: null,
    dominantMood: 'calm',
    activeShow: null,
  } as any);
  session.attachProgramme({
    status: 'fallback',
    plan: null,
    beats: {},
    introAiredAt: null,
  });
  session.markProgrammeBeat('outro');

  let switched = 0;
  assert.equal(queue.deferAfterProgrammeFinalTrack(
    'test-switch',
    'test station switch',
    () => { switched += 1; },
  ), true);
  assert.equal(switched, 0);

  const finalTrack = { id: 'final', title: 'Final Track', artist: 'The Closer' };
  const airedAt = Date.now() - 2_000;
  session.markProgrammeOutroAired(finalTrack, 500, airedAt);
  queue.releaseProgrammeBoundaryActions();
  assert.equal(switched, 0, 'outro airing alone must not release the switch');

  assert.equal(session.markProgrammeFinalTrackEnded(finalTrack, Date.now()), true);
  queue.releaseProgrammeBoundaryActions();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(switched, 1);
  assert.equal(session.programmeFinalTrackBarrier().pending, false);
});

test('a programme track that crosses show change is forecast as uncut', async () => {
  const personaId = settings.get().personas[0].id;
  const boundaryMs = Date.now() + 10 * 60_000;
  const schedule: Record<number, (string | null)[]> = {};
  for (let day = 0; day < 7; day++) schedule[day] = Array(24).fill('closing');
  await settings.update({
    shows: [{
      id: 'closing',
      name: 'Closing Programme',
      topic: 'music',
      personaId,
      programme: true,
    }],
    schedule,
    scheduleOverride: {
      showId: null,
      startedAt: boundaryMs,
      expiresAt: boundaryMs + 60 * 60_000,
    },
  } as never);
  queue.current = {
    track: { id: 'on-air', title: 'On air', artist: 'Host', duration: 600 },
    startedAt: new Date(Date.now() - 590_000).toISOString(),
  } as never;
  const finalTrack = {
    track: { id: 'final-live', title: 'Final Live Track', artist: 'Artist', duration: 1_500 },
  } as never;
  queue.upcoming = [finalTrack];
  const trim = { cueInSec: null, cueOutSec: null };
  assert.equal(queue.mustFinishProgrammeTrackNaturally(finalTrack, 1_500, trim), true);
  assert.equal(queue.resolveBoundaryCut(finalTrack, 1_500, trim, 360), null);
});

after(async () => {
  queue.dropPendingVoice('test cleanup');
  await removeTempDir(root);
});
