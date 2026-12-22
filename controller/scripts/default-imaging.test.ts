// The bundled beds, effects and jingles, installed from the repo's own sounds/:
//
//  - A brand-new station (no sidecar yet) gets the built-ins and the starters.
//  - A running station gets no starter on upgrade: they would join its jingle
//    rotate, its bed draw and the effects its DJ is offered.
//  - A running station's built-in moves to this release's audio only from a
//    version we shipped; its own audio stays.
//  - A starter is deletable, and a deleted one stays deleted at the next boot.
//
// Run: `npm test -- default-imaging`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-default-imaging-'));
const state = join(root, 'state');
process.env.STATE_DIR = state;
process.env.SOUNDS_DIR = fileURLToPath(new URL('../../sounds', import.meta.url));
// No generator: a default whose file is missing must fail here, not be made.
delete process.env.ELEVENLABS_API_KEY;
mkdirSync(state, { recursive: true });

const beds = await import('../src/broadcast/beds.js');
const sfx = await import('../src/broadcast/sfx.js');
const jingles = await import('../src/broadcast/jingles.js');
const { RETIRED_SOUNDS, soundHash } = await import('../src/broadcast/bundled-refresh.js');
const { hasFfmpeg } = await import('../src/audio/audio-import.js');
const skip = (await hasFfmpeg()) ? false : 'beds are measured with ffprobe';

after(async () => { await removeTempDir(root); });
beforeEach(() => {
  for (const name of ['beds', 'sfx', 'jingles', 'beds.json', 'sfx.json', 'jingles.json', 'jingles.m3u']) {
    rmSync(join(state, name), { recursive: true, force: true });
  }
});

const builtins = (rows: any[], key: string, builtin: boolean) =>
  rows.filter(r => r.builtin === builtin).map(r => r[key]).sort();
const rotate = () => readFileSync(join(state, 'jingles.m3u'), 'utf8').trim().split('\n').map(l => l.split('/').pop()).sort();

test('a new station gets every bundled effect, and only the starters can be deleted', async () => {
  await sfx.ensureDefaults();
  const rows = await sfx.list();
  assert.deepEqual(builtins(rows, 'name', true), ['airhorn', 'applause', 'drum-roll', 'record-scratch', 'vinyl-stop', 'whoosh']);
  assert.deepEqual(builtins(rows, 'name', false), ['radio-tune', 'soft-chime']);
  await sfx.remove('soft-chime');
  await sfx.ensureDefaults();
  assert.ok(!(await sfx.list()).some(r => r.name === 'soft-chime'), 'a deleted starter stays deleted');
});

test('a new station gets every bundled bed, each long enough to air', { skip }, async () => {
  await beds.ensureDefaults();
  const rows = await beds.list();
  assert.deepEqual(builtins(rows, 'name', true), ['ambient-room']);
  assert.deepEqual(builtins(rows, 'name', false), ['late-night', 'morning-light']);
  for (const r of rows) assert.ok(r.durationSec >= beds.MIN_DURATION_SEC, `${r.name} is ${r.durationSec}s`);
  await beds.remove('late-night');
  await beds.ensureDefaults();
  assert.ok(!(await beds.list()).some(r => r.name === 'late-night'), 'a deleted starter stays deleted');
});

test('a new station rotates the ident and the starter jingles', async () => {
  await jingles.ensureDefaultIdent();
  assert.deepEqual(rotate(), ['jingle_signal_lock.wav', 'jingle_three_note.wav', 'station_ident_default.wav']);
  await jingles.remove('jingle_three_note.wav');
  await jingles.ensureDefaultIdent();
  assert.deepEqual(rotate(), ['jingle_signal_lock.wav', 'station_ident_default.wav']);
});

const SOUNDS = process.env.SOUNDS_DIR!;
const BUILTINS = [
  ['sfx/whoosh.mp3', 'sfx/whoosh.mp3'],
  ['beds/ambient-room.mp3', 'bed.mp3'],
  ['jingles/station_ident_default.wav', 'station_ident_default.wav'],
] as const;

// A station that already runs, every built-in holding `own`.
async function bootRunningStation(own: Buffer) {
  for (const [dir, file] of [['sfx', 'whoosh.mp3'], ['beds', 'ambient-room.mp3'], ['jingles', 'station_ident_default.wav']]) {
    mkdirSync(join(state, dir!), { recursive: true });
    writeFileSync(join(state, dir!, file!), own);
  }
  writeFileSync(join(state, 'sfx.json'), JSON.stringify({ items: { whoosh: { name: 'whoosh', file: 'whoosh.mp3', builtin: true } } }));
  writeFileSync(join(state, 'beds.json'), JSON.stringify({ items: { 'ambient-room': { name: 'ambient-room', file: 'ambient-room.mp3', durationSec: 71, builtin: true } } }));
  writeFileSync(join(state, 'jingles.json'), JSON.stringify({ items: { 'station_ident_default.wav': { text: 'old', builtin: true, source: 'builtin' } } }));
  await sfx.ensureDefaults();
  await beds.ensureDefaults();
  await jingles.ensureDefaultIdent();
}

test('a running station gets no starter and keeps the audio it has', { skip }, async () => {
  const own = Buffer.from('the station\'s own audio');
  await bootRunningStation(own);
  assert.deepEqual(builtins(await sfx.list(), 'name', false), []);
  assert.deepEqual(builtins(await beds.list(), 'name', false), []);
  assert.deepEqual(rotate(), ['station_ident_default.wav']);
  assert.ok(!existsSync(join(state, 'jingles', 'jingle_three_note.wav')));
  for (const [f] of BUILTINS) assert.deepEqual(readFileSync(join(state, f)), own, f);
});

test('a built-in still on a version we shipped moves to this release\'s, with its details', { skip }, async () => {
  const shipped = Buffer.from('a version an older release shipped');
  RETIRED_SOUNDS.add(soundHash(shipped));
  await bootRunningStation(shipped);
  for (const [f, src] of BUILTINS) assert.deepEqual(readFileSync(join(state, f)), readFileSync(join(SOUNDS, src)), f);
  assert.ok((await beds.list()).find(r => r.name === 'ambient-room')!.durationSec > 80, 'the bed\'s length is the new file\'s');
  assert.equal((await jingles.list()).find((r: any) => r.filename === 'station_ident_default.wav')!.text, "You're listening to Sub Wave.");
  assert.ok((await sfx.list()).find(r => r.name === 'whoosh')!.durationSec > 0);
  assert.deepEqual(builtins(await sfx.list(), 'name', false), [], 'still no starters');
  assert.deepEqual(rotate(), ['station_ident_default.wav']);
});

test('a starter never overwrites a file already there, even with the sidecar lost', { skip }, async () => {
  const own = Buffer.from('the station\'s own audio');
  const files = ['sfx/soft-chime.mp3', 'beds/late-night.mp3', 'jingles/jingle_three_note.wav'];
  for (const f of files) {
    mkdirSync(join(state, f, '..'), { recursive: true });
    writeFileSync(join(state, f), own);
  }
  await sfx.ensureDefaults();
  await beds.ensureDefaults();
  await jingles.ensureDefaultIdent();
  for (const f of files) assert.deepEqual(readFileSync(join(state, f)), own, f);
});

test('no sound we ship today is listed as retired', () => {
  for (const f of ['bed.mp3', 'station_ident_default.wav', ...['airhorn', 'applause', 'drum-roll', 'record-scratch', 'vinyl-stop', 'whoosh'].map(n => `sfx/${n}.mp3`)]) {
    assert.ok(!RETIRED_SOUNDS.has(soundHash(readFileSync(join(SOUNDS, f)))), f);
  }
});
