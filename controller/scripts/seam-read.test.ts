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
//    mixer's (unix seconds → epoch ms). A marker's length (a jingle's, a
//    spoken clip's, a bed's cut, a pause-and-talk silence's) is measured or
//    the controller's own, and absent when unknown, never a guess (#2517).
//  - The response validates against seamReadSchema, the one definition.
//
// Run: `npm test -- seam-read`.
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const { buildSeamRead, noteSpokenClip, readSeamMarkers, resetSpokenClips } = await import('../src/broadcast/seam-read.js');
const { SEAM_EFFECTS, seamReadSchema, seamMarkersSchema, MIX_DROP_REASON_LABELS } = await import('../src/schemas/transitions.js');
const { bedUri } = await import('../src/broadcast/beds.js');
const RADIO_LIQ = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'liquidsoap', 'radio.liq');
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
  // A mixer that does not copy the bed's lengths leaves them absent.
  assert.deepEqual(m.bed, { startedAt: 1_800_000_010_000, filename: 'b.wav', durationSec: undefined, crossSec: undefined, entrySec: undefined });
  // A clip that can't be read carries no length, never a guess.
  assert.deepEqual(m.voice, { startedAt: 1_800_000_020_250, voiceId: 'abc', channel: 'intro', filename: 'v.wav', durationSec: undefined });
  assert.equal(m.pauseTalk, undefined);
});

// `sec` of 8 kHz 16-bit mono silence: byteRate 16000.
function silentWav(path: string, sec: number) {
  const bytes = Math.round(sec * 16_000);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + bytes, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(16_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(bytes, 40);
  writeFileSync(path, Buffer.concat([head, Buffer.alloc(bytes)]));
}

test('markers: a spoken clip carries its measured length', () => {
  const wav = join(root, 'link.wav');
  silentWav(wav, 2.5);
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'def', channel: 'say', filename: wav, startedAt: 1_800_000_030 }));
  assert.deepEqual(readSeamMarkers().voice, { startedAt: 1_800_000_030_000, voiceId: 'def', channel: 'say', filename: 'link.wav', durationSec: 2.5 });
  // Measured once per clip: the poll does not open it again.
  unlinkSync(wav);
  assert.equal(readSeamMarkers().voice?.durationSec, 2.5);
});

// The mixer's marker names its latest clip only, so an exchange's lines each
// replace the one before: `voices` is every clip that aired lately, with who
// spoke, from the queue's own record.
test('markers: every line of an exchange is listed, oldest first, until it ages out', () => {
  resetSpokenClips();
  const at = 1_800_000_100_000;
  assert.equal(readSeamMarkers(at).voices, undefined);
  noteSpokenClip({ voiceId: 'b2', airedAt: at + 4000, channel: 'say', kind: 'banter', personaName: 'Mara', durationMs: 3120 });
  noteSpokenClip({ voiceId: 'b1', airedAt: at, channel: 'say', kind: 'banter', personaName: null, durationMs: 3940 });
  // Heard twice, listed once; an unmeasured air time is not a clip on the clock.
  noteSpokenClip({ voiceId: 'b1', airedAt: at, channel: 'say', kind: 'banter', durationMs: 3940 });
  noteSpokenClip({ voiceId: 'b3', airedAt: null, channel: 'say', kind: 'banter', durationMs: 2000 });
  assert.deepEqual(readSeamMarkers(at + 8000).voices, [
    { startedAt: at, voiceId: 'b1', channel: 'say', kind: 'banter', durationSec: 3.9 },
    { startedAt: at + 4000, voiceId: 'b2', channel: 'say', kind: 'banter', personaName: 'Mara', durationSec: 3.1 },
  ]);
  // Aged by its end: the first line goes two minutes after it stopped.
  assert.deepEqual(readSeamMarkers(at + 3900 + 120_500).voices?.map(v => v.voiceId), ['b2']);
  assert.equal(readSeamMarkers(at + 4000 + 3100 + 120_500).voices, undefined);
});

test('markers: a bed carries the length the controller cut it to, and its two fades', () => {
  writeFileSync(config.liquidsoap.bedPlayingFile, JSON.stringify({
    filename: '/beds/b.mp3', startedAt: 1_800_000_040, durationSec: 31.5, crossSec: 6, entrySec: 8,
  }));
  assert.deepEqual(readSeamMarkers().bed, { startedAt: 1_800_000_040_000, filename: 'b.mp3', durationSec: 31.5, crossSec: 6, entrySec: 8 });
  // A fade of 0 is real (no crossfade); the length never is.
  writeFileSync(config.liquidsoap.bedPlayingFile, JSON.stringify({
    filename: '/beds/b.mp3', startedAt: 1_800_000_040, durationSec: 20, crossSec: 0, entrySec: 0,
  }));
  assert.deepEqual(readSeamMarkers().bed, { startedAt: 1_800_000_040_000, filename: 'b.mp3', durationSec: 20, crossSec: 0, entrySec: 0 });
  // A bed an older controller pushed: the mixer writes 0 for the length and
  // -1 for each fade, and the read says it does not know.
  writeFileSync(config.liquidsoap.bedPlayingFile, JSON.stringify({
    filename: '/beds/b.mp3', startedAt: 1_800_000_040, durationSec: 0, crossSec: -1, entrySec: -1,
  }));
  const bed = readSeamMarkers().bed;
  assert.equal(bed?.durationSec, undefined);
  assert.equal(bed?.crossSec, undefined);
  assert.equal(bed?.entrySec, undefined);
  seamMarkersSchema.parse(readSeamMarkers());
});

test('a bed\'s annotation names its lengths, and radio.liq copies them into its marker', () => {
  const uri = bedUri('/beds/b.mp3', { bedSec: 31.5, crossSec: 6, entrySec: 8 });
  assert.match(uri, /subwave_bed_sec="31\.50"/);
  assert.match(uri, /subwave_bed_cross_sec="6\.00"/);
  assert.match(uri, /subwave_bed_entry_sec="8\.00"/);
  // The mixer still cuts it on its own fields.
  assert.match(uri, /liq_cue_out="31\.50"/);
  assert.match(uri, /liq_cross_duration="6\.00"/);
  assert.ok(!bedUri('/beds/b.mp3', { bedSec: 30, crossSec: 6 }).includes('subwave_bed_entry_sec'), 'an unknown entry is not annotated');

  const liq = readFileSync(RADIO_LIQ, 'utf8');
  const branch = liq.slice(liq.indexOf('elsif m["subwave_kind"] == "bed" then'), liq.indexOf('"#{state_dir}/bed-playing.json"'));
  assert.ok(branch.length > 0, 'radio.liq has a bed branch that writes bed-playing.json');
  assert.match(branch, /durationSec = float_of_string\(default=0\., m\["subwave_bed_sec"\]\)/);
  assert.match(branch, /crossSec = float_of_string\(default=-1\., m\["subwave_bed_cross_sec"\]\)/);
  assert.match(branch, /entrySec = float_of_string\(default=-1\., m\["subwave_bed_entry_sec"\]\)/);
});

test('markers: a pause-and-talk break carries its silence\'s measured length', () => {
  const wav = join(root, 'pause.wav');
  silentWav(wav, 14.2);
  writeFileSync(config.liquidsoap.pauseTalkPlayingFile, JSON.stringify({ filename: wav, pauseId: 'p1', startedAt: 1_800_000_050 }));
  assert.deepEqual(readSeamMarkers().pauseTalk, { startedAt: 1_800_000_050_000, pauseId: 'p1', filename: 'pause.wav', durationSec: 14.2 });
  // Measured once per file: the poll does not open it again.
  unlinkSync(wav);
  assert.equal(readSeamMarkers().pauseTalk?.durationSec, 14.2);
  // The voice clip's remembered length is its own, not the silence's.
  const voice = join(root, 'line.wav');
  silentWav(voice, 3);
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'v9', channel: 'say', filename: voice, startedAt: 1_800_000_051 }));
  const both = readSeamMarkers();
  assert.equal(both.voice?.durationSec, 3);
  assert.equal(both.pauseTalk?.durationSec, 14.2);
  // A silence file that can't be read carries no length, never a guess or 0.
  writeFileSync(config.liquidsoap.pauseTalkPlayingFile, JSON.stringify({ filename: join(root, 'gone.wav'), pauseId: 'p2', startedAt: 1_800_000_060 }));
  const gone = readSeamMarkers().pauseTalk;
  assert.equal(gone?.pauseId, 'p2');
  assert.equal(gone?.durationSec, undefined);
  seamMarkersSchema.parse(readSeamMarkers());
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

// #2584: a queued item carries only id/title/artist, so the read takes BPM and
// key from the stamp push() took off the library, in mixAnalysisFor's order:
// the track's own analysis first.
test('bpm and key come from the track, else the library stamp, never zero', () => {
  const stamped = item({ title: 'Stamped' }, { sent: true, libraryMix: { bpm: 124, musicalKey: '8A' } });
  const own = item({ title: 'Own', bpm: 98 }, { sent: true, libraryMix: { bpm: 124, musicalKey: '8A' } });
  const partial = item({ title: 'Partial' }, { sent: true, libraryMix: { bpm: null, musicalKey: '5B' } });
  const read = buildSeamRead(input({
    current: stamped,
    upcoming: [own, partial],
    timing: [{ durationSec: null, airsInSec: null }, { durationSec: null, airsInSec: null }],
  }));
  seamReadSchema.parse(read);
  assert.equal(read.current?.bpm, 124);
  assert.equal(read.current?.musicalKey, '8A');
  // The track's own analysis wins as a pair, as in mixAnalysisFor.
  assert.equal(read.upcoming[0].bpm, 98);
  assert.equal(read.upcoming[0].musicalKey, undefined);
  const json = JSON.parse(JSON.stringify(read));
  assert.equal('bpm' in json.upcoming[1], false);
  assert.equal(json.upcoming[1].musicalKey, '5B');
});

test('push() stamps the library\'s bpm and key, and GET /dj/seam reads them', async () => {
  const db = await import('../src/music/library-db.js');
  const library = await import('../src/music/library.js');
  await library.load();
  // A queued track's lyric lookup would reach LRCLIB; this test stays offline.
  await settings.update({ lyrics: { enabled: false } } as never);
  db.upsertTrackMeta('seam-bpm', { title: 'Seam BPM', artist: 'A', album: 'B', albumId: 'b', artistId: 'a', duration: 200 });
  db.getDb()!.prepare(`UPDATE tracks SET bpm = 126, musical_key = '9A' WHERE id = 'seam-bpm'`).run();
  const before = q.drainToLiquidsoap;
  q.drainToLiquidsoap = async () => {};
  try {
    const pos = await queue.push({ track: { id: 'seam-bpm', title: 'Seam BPM', artist: 'A' } as any, allowDuplicate: true });
    assert.ok(pos >= 0, `queued (${pos})`);
    assert.deepEqual(q.upcoming.at(-1).libraryMix, { bpm: 126, musicalKey: '9A' });
    const body = seamReadSchema.parse(await (await fetch(`${base}/dj/seam`, { headers: auth })).json());
    const row = body.upcoming.find(r => r.id === 'seam-bpm');
    assert.equal(row?.bpm, 126);
    assert.equal(row?.musicalKey, '9A');
  } finally {
    q.drainToLiquidsoap = before;
    q.upcoming = [];
  }
});

// A row recovered from an older queue.json, or a play seen before the library
// opened, has no stamp: boot backfills it once the library is open (#2584).
test('backfillLibraryMix stamps unstamped rows and keeps existing stamps', async () => {
  const db = await import('../src/music/library-db.js');
  const library = await import('../src/music/library.js');
  await library.load();
  db.upsertTrackMeta('seam-backfill', { title: 'Backfill', artist: 'A', album: 'B', albumId: 'b', artistId: 'a', duration: 200 });
  db.getDb()!.prepare(`UPDATE tracks SET bpm = 110, musical_key = '3B' WHERE id = 'seam-backfill'`).run();
  const beforeCurrent = q.current;
  const kept = { bpm: 99, musicalKey: '1A' };
  q.current = { track: { id: 'seam-backfill', title: 'Backfill', artist: 'A' }, requestedBy: null, source: 'auto' };
  q.upcoming = [
    { track: { id: 'seam-backfill', title: 'Backfill', artist: 'A' }, libraryMix: kept },
    { track: { id: 'not-in-library', title: 'Nope', artist: 'A' } },
  ];
  try {
    assert.equal(queue.backfillLibraryMix(), 1);
    assert.deepEqual(q.current.libraryMix, { bpm: 110, musicalKey: '3B' });
    assert.equal(q.upcoming[0].libraryMix, kept);
    assert.equal(q.upcoming[1].libraryMix, undefined);
  } finally {
    q.current = beforeCurrent;
    q.upcoming = [];
  }
});
