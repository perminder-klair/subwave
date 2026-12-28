// Background Stem Beats preparation (#2723), driven through queue.push().
//
// When a held track's successor is queued, push() starts the pair's Stem Beats
// render at once, so it runs while the drain prepares speech and the rest of
// the handoff. The drain then reuses that render, checked again against what
// it was made from, never a second one. A render nobody arms is discarded and
// its files removed: the recheck rejects it, or the pair it was made for
// breaks up while it runs.
//
// Nothing renders in the background for a pair Stem Blend can mix: that one is
// the drain's, with Stem Beats as the backup if it fails.
//
// The render, the pair's plan and Stem Blend's verdict are stubbed on the
// queue's own seams (`_renderStemBeats`, `_planStemBeats`, `_stemBlendSuits`); what a render does is
// broadcast/stem-beats.ts, and every decision here is
// broadcast/stem-beats-prep-policy.ts (scripts/stem-beats-prep-policy.test.ts).
//
// Run: npm test -- stem-beats-background

import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { failingMusicServer } from './test-utils/http.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-stem-beats-background-'));
process.env.STATE_DIR = stateRoot;
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const settings = await import('../src/settings.js');
const { claimAnalyzerJob, releaseAnalyzerJob } = await import('../src/music/analyzer-job-slot.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

await settings.load();
await settings.update({
  personas: settings.get().personas.map(p => ({ ...p, djMode: true })),
  audio: { wholeTrackBeatGrids: true },
  transitions: { pairDrain: true, stemMixes: true },
});

// Liquidsoap's poll: consume next.txt as it lands.
const consumer = setInterval(() => rmSync(config.liquidsoap.queueFile, { force: true }), 20);
const q = queue as any;
const log = q.log.bind(q);

const source = (hex: string) => ({ sha256: hex.repeat(64), bytes: 1000 });
const timing = { sampleRate: 44_100, clipFrames: 441_000 };
const readyPlan = (over: Record<string, unknown> = {}) => ({
  outcome: 'ready', style: 'lift', brightness: true, timing: { ...timing },
  outgoing: { source: source('a') }, incoming: { source: source('b') }, ...over,
});

type Render = ReturnType<typeof fakeRender>;
let serial = 0;
// A finished render with real files, as maybeRenderStemBeats returns it.
function fakeRender() {
  const base = path.join(stateRoot, `fake-${++serial}`);
  const files = { clipPath: `${base}.wav`, leadPath: `${base}-lead.wav`, entryPath: `${base}-entry.wav` };
  for (const file of Object.values(files)) writeFileSync(file, 'RIFF');
  return {
    ...files, clipSec: 10, outCueSec: 100, inCueSec: 8,
    beatsPlayback: { timing: { ...timing }, tempo: {}, style: 'lift', brightness: true, gainsDb: [0, 0] as [number, number] },
    preview: { outgoing: { source: source('a') }, incoming: { source: source('b') } },
  };
}
const filesOf = (render: Render) => [render.clipPath, render.leadPath, render.entryPath];

// Each render the queue asks for, held until the test settles it.
let renders: { out: string; in: string; settle: (value: Render | null) => void }[] = [];
let plan: Record<string, unknown> | null = readyPlan();
let booth: string[] = [];

beforeEach(async () => {
  await settings.update({ transitions: { stemMixFirst: 'blend' } });
  renders = [];
  plan = readyPlan();
  booth = [];
  q.upcoming = [];
  q.current = {
    track: { id: 'CUR', title: 'On air', artist: 'a', duration: 400 },
    startedAt: new Date(Date.now() - 10_000).toISOString(), source: 'ai',
  };
  q._renderStemBeats = (out: { id: string }, inn: { id: string }) => new Promise(settle => {
    renders.push({ out: out.id, in: inn.id, settle });
  });
  q._planStemBeats = () => plan ?? { outcome: 'missing-cues' };
  q._renderBlend = async () => null;
  q._stemBlendSuits = () => false;
  q.log = (kind: string, text: string, meta?: unknown) => { booth.push(`[${kind}] ${text}`); return log(kind, text, meta); };
});

after(async () => {
  clearInterval(consumer);
  await removeTempDir(stateRoot);
});

const track = (id: string) => ({ id, title: id, artist: id, duration: 240 });
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function queuePair() {
  await queue.push({ track: track('X') });
  await delay(50);
  assert.equal(q.upcoming[0].sent, false, 'X is held for its successor');
  await queue.push({ track: track('Y') });
  await until(() => renders.length === 1, 'the background render');
  assert.deepEqual([renders[0].out, renders[0].in], ['X', 'Y']);
  return q.upcoming[0];
}

test('the pair renders once, as its successor is queued, and the drain arms that render', async () => {
  const x = await queuePair();
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => x.sent, 'X to be sent');
  assert.equal(renders.length, 1, 'the drain reused the background render');
  assert.equal(x.stemBlend?.kind, 'stem-beats');
  assert.equal(x.stemBlend?.clipPath, render.clipPath);
  assert.ok(booth.some(line => line.includes('Stem Beats armed: X')), booth.join('\n'));
  assert.ok(filesOf(render).every(existsSync), 'an armed render keeps its files');
});

test('a pair Stem Blend can mix renders no Stem Beats in the background', async () => {
  q._stemBlendSuits = () => true;
  const clip = { clipPath: path.join(stateRoot, 'blend.wav'), outCueSec: 200, inCueSec: 20, clipSec: 30 };
  q._renderBlend = async () => clip;
  await queue.push({ track: track('X') });
  await queue.push({ track: track('Y') });
  const [x] = q.upcoming;
  await until(() => x.sent, 'X to be sent');
  assert.equal(renders.length, 0);
  assert.equal(x.stemBlend?.kind, 'stem-blend');
});

test('Stem Beats first: a pair both suit renders it in the background, and never a Blend', async () => {
  await settings.update({ transitions: { stemMixFirst: 'beats' } });
  q._stemBlendSuits = () => true;
  let blends = 0;
  q._renderBlend = async () => { blends++; return null; };
  const x = await queuePair();
  renders[0].settle(fakeRender());
  await until(() => x.sent, 'X to be sent');
  assert.equal(x.stemBlend?.kind, 'stem-beats');
  assert.deepEqual([renders.length, blends], [1, 0]);
});

test('Stem Beats first: a render that fails leaves the pair its Stem Blend', async () => {
  await settings.update({ transitions: { stemMixFirst: 'beats' } });
  q._stemBlendSuits = () => true;
  q._renderBlend = async () => ({ clipPath: path.join(stateRoot, 'blend.wav'), outCueSec: 200, inCueSec: 20, clipSec: 30 });
  const x = await queuePair();
  renders[0].settle(null);
  await until(() => x.sent, 'X to be sent');
  assert.equal(x.stemBlend?.kind, 'stem-blend');
  assert.equal(renders.length, 1);
});

test('Stem Beats first, without time for a whole render: the pair gets its Stem Blend', async () => {
  await settings.update({ transitions: { stemMixFirst: 'beats' } });
  q._stemBlendSuits = () => true;
  q._renderBlend = async () => ({ clipPath: path.join(stateRoot, 'blend.wav'), outCueSec: 200, inCueSec: 20, clipSec: 30 });
  q.current.startedAt = new Date(Date.now() - 250_000).toISOString(); // 150 s left
  await queue.push({ track: track('X') });
  await queue.push({ track: track('Y') });
  const [x] = q.upcoming;
  await until(() => x.sent, 'X to be sent');
  assert.equal(x.stemBlend?.kind, 'stem-blend');
  assert.equal(renders.length, 0);
});

test('Stem Beats is still tried when a pair left to Stem Blend fails to render', async () => {
  q._stemBlendSuits = () => true;
  await queue.push({ track: track('X') });
  await queue.push({ track: track('Y') });
  const [x] = q.upcoming;
  await until(() => renders.length === 1, 'the drain\'s Stem Beats render');
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => x.sent, 'X to be sent');
  assert.equal(x.stemBlend?.kind, 'stem-beats');
});

test('a render the recheck rejects is discarded with its files, and nothing renders again', async () => {
  const x = await queuePair();
  plan = readyPlan({ style: 'drop' });
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => x.sent, 'X to be sent');
  assert.equal(renders.length, 1);
  assert.equal(x.stemBlend, undefined);
  assert.ok(!filesOf(render).some(existsSync), 'the rejected render left no files');
});

test('a discarded render says why in the booth', async () => {
  const x = await queuePair();
  plan = readyPlan({ incoming: { source: source('c') } });
  renders[0].settle(fakeRender());
  await until(() => x.sent, 'X to be sent');
  assert.ok(booth.includes('[mix] Stem Beats fallback: discarded the prepared render for X → Y: a recording changed since the render'),
    booth.join('\n'));
});

test('a successor removed while the render runs abandons it, and its files go when it lands', async () => {
  const x = await queuePair();
  const y = q.upcoming[1];
  await queue.removeUpcomingItem(y);
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => !filesOf(render).some(existsSync), 'the abandoned render\'s files to go');
  assert.equal(x.stemBlend, undefined);
  assert.equal(q._backgroundBeats.get(x), undefined);
});

test('a skip that leaves too little time stops the wait: the pair is sent and the render discarded when it lands', async () => {
  const x = await queuePair();
  // The drain is waiting on the render. A skip: the on-air track now ends in 30 s.
  q.current.startedAt = new Date(Date.now() - 370_000).toISOString();
  await until(() => x.sent, 'X to be sent without the render');
  assert.equal(x.stemBlend, undefined);
  assert.ok(booth.includes('[mix] Stem Beats fallback: stopped waiting for the prepared render for X → Y: too little time left before it airs'),
    booth.join('\n'));
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => !filesOf(render).some(existsSync), 'the late render\'s files to go');
  assert.equal(renders.length, 1);
});

test('a skip pressed early in a long track stops the wait too, though that track\'s own clock has minutes left', async () => {
  const x = await queuePair();
  const skip = queue.commitBeforeSkip();
  await until(() => x.sent, 'X to be sent without the render');
  assert.equal(x.stemBlend, undefined);
  const render = fakeRender();
  renders[0].settle(render);
  await until(() => !filesOf(render).some(existsSync), 'the late render\'s files to go');
  await skip; // no mixer here, so it waits out its grace
});

test('the next pair\'s render waits for an abandoned one to free the analyzer, instead of being refused', async () => {
  // Like maybeRenderStemBeats: each render holds the analyzer slot until it settles.
  const claims: boolean[] = [];
  q._renderStemBeats = (out: { id: string }, inn: { id: string }) => new Promise(settle => {
    const claimed = claimAnalyzerJob('pick-time-stems');
    claims.push(claimed);
    renders.push({ out: out.id, in: inn.id, settle: (value: Render | null) => {
      if (claimed) releaseAnalyzerJob('pick-time-stems');
      settle(value);
    } });
  });
  const x = await queuePair();
  assert.deepEqual(claims, [true]);
  // A skip abandons X → Y, still running on the analyzer, and X goes out.
  q.current.startedAt = new Date(Date.now() - 370_000).toISOString();
  await until(() => x.sent, 'X to be sent');
  // Y is held now, with X's four minutes ahead of it: plenty for Y → Z.
  await queue.push({ track: track('Z') });
  await delay(300);
  assert.equal(renders.length, 1, 'Y → Z waits while X → Y still holds the analyzer');
  renders[0].settle(null);
  await until(() => renders.length === 2, 'the Y → Z render');
  assert.deepEqual([renders[1].out, renders[1].in], ['Y', 'Z']);
  assert.deepEqual(claims, [true, true], 'Y → Z got the analyzer');
  renders[1].settle(null);
  await until(() => q.upcoming.find((item: { track: { id: string } }) => item.track.id === 'Y')?.sent, 'Y to be sent');
});

test('a background start that throws never costs the push', async () => {
  q.startBackgroundBeats = () => { throw new Error('fixture: background start failed'); };
  try {
    await queue.push({ track: track('X') });
    await delay(50);
    const position = await queue.push({ track: track('Y') });
    assert.equal(position, 2, 'push() still answered with the queue position');
    assert.deepEqual(q.upcoming.map((item: { track: { id: string } }) => item.track.id), ['X', 'Y']);
    assert.ok(booth.includes('[warn] Background Stem Beats preparation did not start: fixture: background start failed'), booth.join('\n'));
    // With nothing prepared, the drain renders the seam itself, as before #2723.
    await until(() => renders.length === 1, 'the drain\'s own render');
    renders[0].settle(null);
    await until(() => q.upcoming[0].sent, 'the drain to send X');
  } finally {
    delete q.startBackgroundBeats;
  }
});

test('a show-boundary cut is said once, by the drain, not again by the background start', async () => {
  // A takeover ten minutes out, inside X's 25 minutes (scripts/show-boundary-drain.test.ts).
  const previous = settings.get();
  const boundaryMs = Date.now() + 600_000;
  const week: Record<number, (string | null)[]> = {};
  for (let d = 0; d < 7; d++) week[d] = Array(24).fill('long');
  await settings.update({
    timezone: 'UTC', fadeAtShowEnd: true, maxTrackSeconds: 0,
    shows: [{ id: 'long', name: 'Long Player', topic: 'ambient', personaId: previous.personas[0].id, fadeAtShowEnd: null }],
    schedule: week,
    scheduleOverride: { showId: null, startedAt: boundaryMs, expiresAt: boundaryMs + 3_600_000 },
  });
  try {
    await queue.push({ track: { ...track('X'), duration: 25 * 60 } });
    await delay(50);
    await queue.push({ track: track('Y') });
    await until(() => q.upcoming[0].sent, 'X to be sent');
    assert.equal(renders.length, 0, 'a cut exit never renders');
    const lines = booth.filter(line => line.includes('show boundary fade: "X"'));
    assert.equal(lines.length, 1, booth.join('\n'));
  } finally {
    await settings.update({
      fadeAtShowEnd: previous.fadeAtShowEnd, maxTrackSeconds: previous.maxTrackSeconds,
      shows: previous.shows, schedule: previous.schedule, scheduleOverride: previous.scheduleOverride ?? null,
    });
  }
});
