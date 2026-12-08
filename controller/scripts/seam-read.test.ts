// The admin seam read (GET /dj/seam, broadcast/seam-read.ts, getsubwave/desktop
// #20). A console draws the station mixing each join from it, so what regresses
// here regresses silently on someone else's screen:
//
//  - It is ADMIN ONLY. It carries the queue's raw arming, which no public
//    allowlist may hold; an unauthenticated read is a 401.
//  - Labels are the controller's own. The seam into each queued item is
//    nextTransitionLabel's answer for that pair, null until the item is sent;
//    the seam on air is the label recorded when it started (seamRecordAtPlay).
//    A client never restates precedence, so the read must never either.
//  - An unsent item's flags are proposals, so `armed` is null until it drains.
//  - Unstamped values are ABSENT, never zero, and the marker stamps are the
//    mixer's (unix seconds → epoch ms).
//  - The response validates against seamReadSchema, the one definition.
//
// Run: `npm test -- seam-read`.
import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-seam-read-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'seam-admin';
process.env.ADMIN_PASS = 'seam-pass';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { router: djRouter } = await import('../src/routes/dj.js');
const { queue } = await import('../src/broadcast/queue.js');
const { buildSeamRead, readSeamMarkers } = await import('../src/broadcast/seam-read.js');
const { SEAM_EFFECTS, seamReadSchema, MIX_DROP_REASON_LABELS } = await import('../src/schemas/transitions.js');
const { TRANSITION_EFFECTS } = await import('../src/settings/vocab.js');
const { config } = await import('../src/config.js');

await settings.load();

const app = express();
app.use(express.json());
app.use(djRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const auth = { authorization: `Basic ${Buffer.from('seam-admin:seam-pass').toString('base64')}` };

const q = queue as any;
after(async () => {
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await new Promise((resolve) => server.close(resolve));
  await removeTempDir(root);
});

const NOW = 1_800_000_000_000;
const item = (track: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ track: { id: String(track.title), artist: 'A', ...track }, ...extra }) as any;
const input = (over: Record<string, unknown> = {}) => ({
  nowMs: NOW,
  current: null,
  currentStartedAtMs: null,
  currentSeamLabel: undefined,
  currentDurationSec: null,
  upcoming: [],
  timing: [],
  crossfadeSec: 10,
  enabledEffects: TRANSITION_EFFECTS,
  markers: {},
  ...over,
}) as any;

test('the effect keys are the settings vocabulary, restated once and pinned', () => {
  assert.deepEqual([...SEAM_EFFECTS], [...TRANSITION_EFFECTS]);
});

test('the seam into each queued item is nextTransitionLabel for that pair', () => {
  const current = item({ title: 'Kerala', washout: true, washoutAuto: true, washoutDelay: 0.369, crossSec: 10 }, { sent: true });
  const glue = item({ title: 'Glue', sweep: true, transitionAsk: 'sweep' }, { sent: true, aiPicked: true });
  const baby = item({ title: 'Baby', chop: true }, { sent: false });
  const read = buildSeamRead(input({
    current,
    currentStartedAtMs: NOW - 240_000,
    currentSeamLabel: 'Normal',
    currentDurationSec: 252,
    upcoming: [glue, baby],
    timing: [{ durationSec: 269, airsInSec: 12 }, { durationSec: null, airsInSec: 281 }],
  }));
  seamReadSchema.parse(read);

  assert.deepEqual(read.current?.seamIn, { label: 'Normal', source: 'recorded' });
  assert.equal(read.current?.startedAt, NOW - 240_000);
  assert.equal(read.current?.washoutAuto, true);
  assert.equal(read.current?.washoutDelaySec, 0.369);

  const [g, b] = read.upcoming;
  assert.deepEqual(g.seamIn, { label: 'Washout + Sweep', source: 'armed' });
  assert.equal(g.airsAt, NOW + 12_000);
  assert.equal(g.transitionAsk, 'sweep');
  assert.deepEqual(g.askedBy, { entry: 'dj', exit: 'dj' }, 'the DJ decided both sides of its pick');
  assert.deepEqual(g.armed, { sweep: true, washout: false, blend: false, dissolve: false, chop: false, loop: false });

  // Unsent: the picker's proposal, never a label or an armed set.
  assert.deepEqual(b.seamIn, { label: null, source: 'armed' });
  assert.equal(b.armed, null);
  assert.equal(b.durationSec, undefined);
});

test('a stem seam and a show fade answer with the controller\'s label', () => {
  const out = item({ title: 'Out', showFade: true, washout: true }, { sent: true });
  const read = buildSeamRead(input({
    current: out,
    upcoming: [item({ title: 'In', sweep: true }, { sent: true })],
    timing: [{ durationSec: 200, airsInSec: 5 }],
  }));
  assert.equal(read.upcoming[0].seamIn.label, 'Normal');
  assert.equal(read.current?.showFade, true);

  const stem = buildSeamRead(input({
    current: item({ title: 'Out', washout: true }, { sent: true, stemBlend: { clipPath: '/x.wav' } }),
    upcoming: [item({ title: 'In' }, { sent: true, stemSeam: true })],
    timing: [{ durationSec: 200, airsInSec: 5 }],
  }));
  assert.equal(stem.upcoming[0].seamIn.label, 'Stem blend');
  assert.equal(stem.upcoming[0].stemSeam, true);
  assert.equal(stem.current?.stemBlend, true);
});

test('drops carry the stored code and its label; switched-off pads are listed', () => {
  const read = buildSeamRead(input({
    upcoming: [item({
      title: 'In',
      mixDrops: [{ effect: 'washout', reason: 'switched-off', auto: true }, { effect: 'chop', reason: 'jingle-seam' }],
    }, { sent: true, bedded: true, bedEntrySec: 6, bedDelaySec: 14, cueInSec: 1.2, cueOutSec: 240 })],
    timing: [{ durationSec: 238.8, airsInSec: null }],
    enabledEffects: TRANSITION_EFFECTS.filter(k => k !== 'chop'),
  }));
  seamReadSchema.parse(read);
  const [i] = read.upcoming;
  assert.deepEqual(i.mixDrops, [
    { effect: 'washout', reason: 'switched-off', label: MIX_DROP_REASON_LABELS['switched-off'], auto: true },
    { effect: 'chop', reason: 'jingle-seam', label: MIX_DROP_REASON_LABELS['jingle-seam'] },
  ]);
  assert.deepEqual(read.switchedOff, ['chop']);
  assert.equal(i.bedded, true);
  assert.equal(i.bedEntrySec, 6);
  assert.equal(i.cueInSec, 1.2);
  assert.equal(i.cueOutSec, 240);
});

test('unstamped values are absent, never zero', () => {
  const read = buildSeamRead(input({
    current: item({ title: 'On' }, { sent: true }),
    upcoming: [item({ title: 'Next' }, { sent: true })],
    timing: [{ durationSec: null, airsInSec: null }],
    crossfadeSec: null,
  }));
  const json = JSON.parse(JSON.stringify(read));
  for (const key of ['crossSec', 'washoutDelaySec', 'chopPeriodSec', 'loopBarSec', 'cueInSec', 'cueOutSec',
    'bedEntrySec', 'pauseDelaySec', 'transitionAsk', 'askedBy', 'durationSec', 'airsAt', 'bpm']) {
    assert.equal(key in json.upcoming[0], false, `${key} should be absent`);
  }
  assert.equal('startedAt' in json.current, false);
  assert.equal('crossfadeSec' in json, false);
  // After a restart the queue has no recorded label for the seam on air.
  assert.deepEqual(json.current.seamIn, { label: null, source: 'recorded' });
});

test('markers: the mixer\'s unix seconds become epoch ms, and a bad file is absent', () => {
  assert.deepEqual(readSeamMarkers(), {});
  writeFileSync(config.liquidsoap.jinglePlayingFile, JSON.stringify({
    filename: '/var/sub-wave/jingles/id.wav', durationSec: 0, startedAt: 1_800_000_000.5, queuedSec: 0,
  }));
  writeFileSync(config.liquidsoap.bedPlayingFile, JSON.stringify({ filename: '/beds/b.wav', startedAt: 1_800_000_010 }));
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'abc', channel: 'intro', filename: '/t/v.wav', startedAt: 1_800_000_020.25 }));
  writeFileSync(config.liquidsoap.pauseTalkPlayingFile, '{not json');
  const m = readSeamMarkers();
  assert.deepEqual(m.jingle, { startedAt: 1_800_000_000_500, filename: 'id.wav', durationSec: undefined, queuedSec: undefined, placement: 'between' });
  assert.deepEqual(m.bed, { startedAt: 1_800_000_010_000, filename: 'b.wav' });
  // A clip that can't be read carries no length, never a guess.
  assert.deepEqual(m.voice, { startedAt: 1_800_000_020_250, voiceId: 'abc', channel: 'intro', filename: 'v.wav', durationSec: undefined });
  assert.equal(m.pauseTalk, undefined);
});

test('markers: a spoken clip carries its measured length', () => {
  // 2.5 s of 8 kHz 16-bit mono: byteRate 16000, 40000 data bytes.
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + 40_000, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(16_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(40_000, 40);
  const wav = join(root, 'link.wav');
  writeFileSync(wav, Buffer.concat([head, Buffer.alloc(40_000)]));
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'def', channel: 'say', filename: wav, startedAt: 1_800_000_030 }));
  assert.deepEqual(readSeamMarkers().voice, { startedAt: 1_800_000_030_000, voiceId: 'def', channel: 'say', filename: 'link.wav', durationSec: 2.5 });
  // Measured once per clip: the poll does not open it again.
  unlinkSync(wav);
  assert.equal(readSeamMarkers().voice?.durationSec, 2.5);
});

test('GET /dj/seam is admin only and answers the schema from the live queue', async () => {
  const denied = await fetch(`${base}/dj/seam`);
  assert.equal(denied.status, 401);

  const startedAt = new Date(Date.now() - 30_000).toISOString();
  q.current = item({ title: 'On', duration: 200, loop: true, loopBar: 1.97, crossSec: 8 }, { sent: true, startedAt });
  q._airedSeam = { item: q.current, label: 'After jingle' };
  q.upcoming = [item({ title: 'Next', duration: 180 }, { sent: true })];
  try {
    const res = await fetch(`${base}/dj/seam`, { headers: auth });
    assert.equal(res.status, 200);
    const body = seamReadSchema.parse(await res.json());
    assert.deepEqual(body.current?.seamIn, { label: 'After jingle', source: 'recorded' });
    assert.equal(body.current?.loopBarSec, 1.97);
    assert.equal(body.upcoming[0].seamIn.label, 'Loop');
    // The fade-start: the on-air track's end less its own 8 s cross.
    assert.ok(body.upcoming[0].airsAt && Math.abs(body.upcoming[0].airsAt - (Date.parse(startedAt) + 192_000)) < 2_000);
    assert.equal(body.airsAtIs, 'fade-start');
  } finally {
    q.current = null;
    q._airedSeam = null;
    q.upcoming = [];
  }
});

test('the read says it takes asks ahead, and marks the rows an ask can land on', () => {
  const read = buildSeamRead(input({
    upcoming: [item({ title: 'Held' }, { sent: true }), item({ title: 'Open' })],
    takesAsk: [false, true],
  }));
  assert.equal(read.asksAhead, true);
  assert.deepEqual(read.upcoming.map(u => u.takesAsk), [undefined, true]);
  seamReadSchema.parse(read);
  // An older station's body (neither field) still parses.
  const older: Record<string, unknown> = { ...read, upcoming: read.upcoming.map(({ takesAsk: _t, ...u }) => u) };
  delete older.asksAhead;
  seamReadSchema.parse(older);
});

test('the read says its airsAt is the fade-start, so a console can tell a fixed station', () => {
  const read = buildSeamRead(input());
  assert.equal(read.airsAtIs, 'fade-start');
  seamReadSchema.parse(read);
  // An older station's body (no field) still parses: the field is optional.
  const older: Record<string, unknown> = { ...read };
  delete older.airsAtIs;
  seamReadSchema.parse(older);
});

// #2519: after a between-tracks jingle the on-air clock counts from when the
// track was first heard. The read says so (airsAtFrom), so a console that adds
// the jingle itself drops that, and carries current.heardAt.
test('the read says its clock counts from the heard time, and carries heardAt', () => {
  const on = item({ title: 'On', duration: 200 }, { sent: true });
  const read = buildSeamRead(input({ current: on, currentStartedAtMs: NOW, currentHeardAtMs: NOW + 14_200.4 }));
  assert.equal(read.airsAtFrom, 'heard');
  assert.equal(read.current?.startedAt, NOW);
  assert.equal(read.current?.heardAt, NOW + 14_200);
  seamReadSchema.parse(read);
  const plain = buildSeamRead(input({ current: on, currentStartedAtMs: NOW }));
  assert.equal('heardAt' in (plain.current ?? {}), false, 'absent when nothing delayed the track');
  const older: Record<string, unknown> = { ...read };
  delete older.airsAtFrom;
  seamReadSchema.parse(older);
});

test('GET /dj/seam counts the forecast from the heard time after a jingle', async () => {
  const startedAt = new Date(Date.now() - 3_000).toISOString();
  q.current = item({ title: 'On', duration: 200, crossSec: 8 }, { sent: true, startedAt, heardDelayMs: 17_000 });
  q.upcoming = [item({ title: 'Next', duration: 180 }, { sent: true })];
  try {
    const body = seamReadSchema.parse(await (await fetch(`${base}/dj/seam`, { headers: auth })).json());
    assert.equal(body.airsAtFrom, 'heard');
    const heard = Date.parse(startedAt) + 17_000;
    assert.ok(body.current?.heardAt && Math.abs(body.current.heardAt - heard) < 50);
    assert.ok(body.current?.startedAt && body.current.startedAt <= body.asOf, 'startedAt never past asOf');
    // Heard at +17 s, 200 s long, less the outgoing 8 s cross.
    assert.ok(body.upcoming[0].airsAt && Math.abs(body.upcoming[0].airsAt - (heard + 192_000)) < 2_000);
  } finally {
    q.current = null;
    q.upcoming = [];
  }
});
