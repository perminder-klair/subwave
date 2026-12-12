// A sound effect's length (broadcast/sfx.ts, #2517). A console draws a pressed
// effect as a block that long, so the number must be the file's:
//
//  - Every writer measures the file it wrote: installDefault reads the bundled
//    copy, never DEFAULT_SFX's requested durationSec; importAudio and create
//    measure through the same measureSec (header first, then ffprobe).
//  - list() measures a row that has no stored length once per file, and
//    measures again only when the file's size or mtime moves.
//  - An effect that cannot be measured has no length: the key is absent,
//    never 0 and never a guess. A restored sidecar's 0 is unknown too.
//
// Run: `npm test -- sfx-length`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-sfx-length-'));
const sounds = join(root, 'sounds');
process.env.STATE_DIR = join(root, 'state');
process.env.SOUNDS_DIR = sounds;
// No generator: a default with no bundled file is skipped, not generated.
delete process.env.ELEVENLABS_API_KEY;
mkdirSync(process.env.STATE_DIR, { recursive: true });

const sfx = await import('../src/broadcast/sfx.js');

after(async () => { await removeTempDir(root); });

// `sec` of 16-bit mono silence at `rate` Hz (byteRate 2 × rate).
function silentWav(sec: number, rate = 8000): Buffer {
  const bytes = Math.round(sec * rate) * 2;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + bytes, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(bytes, 40);
  return Buffer.concat([head, Buffer.alloc(bytes)]);
}

const sfxDir = join(process.env.STATE_DIR, 'sfx');
const metaFile = join(process.env.STATE_DIR, 'sfx.json');
const readMeta = () => JSON.parse(readFileSync(metaFile, 'utf8'));

test('a built-in takes its bundled file\'s length, not the one it declares', async () => {
  // record-scratch declares 1.5 s; this bundled copy runs 0.7 s.
  mkdirSync(join(sounds, 'sfx'), { recursive: true });
  writeFileSync(join(sounds, 'sfx', 'record-scratch.mp3'), silentWav(0.7));
  await sfx.ensureDefaults();
  const row = readMeta().items['record-scratch'];
  assert.equal(row.builtin, true);
  assert.equal(row.durationSec, 0.7);
  const listed = (await sfx.list()).find(s => s.name === 'record-scratch');
  assert.equal(listed?.durationSec, 0.7);
});

test('an upload is measured, whatever ffmpeg does to it', async () => {
  await sfx.importAudio(silentWav(2, 44_100), { name: 'Short Hit', originalName: 'short-hit.wav' });
  const sec = readMeta().items['short-hit'].durationSec;
  // Stored as-is without ffmpeg, transcoded to mp3 with it: either way the
  // file's own length. An mp3's frame walk counts the encoder's delay and
  // padding frames (~0.1 s here, never short), as the voice clip's does.
  assert.equal(typeof sec, 'number');
  assert.ok(sec >= 2 && sec <= 2.15, `measured ${sec}`);
});

test('list() measures a row with no length once per file, and leaves an unmeasurable one absent', async () => {
  const meta = readMeta();
  writeFileSync(join(sfxDir, 'legacy.wav'), silentWav(1.3));
  writeFileSync(join(sfxDir, 'zeroed.wav'), silentWav(0.9));
  writeFileSync(join(sfxDir, 'junk.mp3'), Buffer.alloc(2048, 7));
  // Rows from before #2517: no length, a stored 0, and a file nothing reads.
  meta.items.legacy = { name: 'legacy', file: 'legacy.wav', builtin: false, source: 'upload' };
  meta.items.zeroed = { name: 'zeroed', file: 'zeroed.wav', durationSec: 0, builtin: false, source: 'upload' };
  meta.items.junk = { name: 'junk', file: 'junk.mp3', durationSec: null, builtin: false, source: 'upload' };
  writeFileSync(metaFile, JSON.stringify(meta));

  const byName = async () => Object.fromEntries((await sfx.list()).map(s => [s.name, s]));
  let rows = await byName();
  assert.equal(rows.legacy.durationSec, 1.3);
  assert.equal(rows.zeroed.durationSec, 0.9);
  assert.equal('durationSec' in rows.junk, false, 'an unmeasurable effect has no length, not 0 or null');
  const cat = await sfx.catalog();
  assert.equal(cat.find(c => c.name === 'junk')?.durationSec, undefined);

  // Remembered: the same file (size and mtime unchanged) is not read again,
  // so different bytes of the same size and mtime keep the first answer.
  // A whole-second mtime, so utimes restores it exactly.
  const path = join(sfxDir, 'legacy.wav');
  const at = new Date(1_700_000_000_000);
  utimesSync(path, at, at);
  rows = await byName(); // remeasured once: the mtime moved
  assert.equal(rows.legacy.durationSec, 1.3);
  const other = silentWav(1.3);
  other.writeUInt32LE(32_000, 28); // byteRate doubled: the header now says 0.65 s
  writeFileSync(path, other);
  utimesSync(path, at, at);
  assert.equal(statSync(path).mtimeMs, at.getTime());
  rows = await byName();
  assert.equal(rows.legacy.durationSec, 1.3);

  // A replaced file (its size moved) is measured again.
  writeFileSync(path, silentWav(2.4));
  rows = await byName();
  assert.equal(rows.legacy.durationSec, 2.4);
});

test('a restored sidecar keeps a real length and drops a 0', async () => {
  writeFileSync(join(sfxDir, 'kept.wav'), silentWav(1));
  await sfx.restoreMeta({
    items: {
      kept: { name: 'kept', file: 'kept.wav', durationSec: 1.1 },
      zero: { name: 'zero', file: 'zero.wav', durationSec: 0 },
    },
  });
  const items = readMeta().items;
  assert.equal(items.kept.durationSec, 1.1);
  assert.equal('durationSec' in items.zero, false);
});
