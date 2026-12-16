// crate.mjs on a generated pull.mjs folder: covers named for the image they
// are, and a crate a station would not read in full is never written.
// `npm test` here; needs `npm install` here and `npm --prefix router install`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import NodeID3 from 'node-id3';

const tool = join(dirname(fileURLToPath(import.meta.url)), 'crate.mjs');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const BY = 'http://creativecommons.org/licenses/by/4.0/';

function pulled(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'crate-mjs-'));
  const manifest = entries.map((e, i) => {
    const file = join(dir, `${e.id}.mp3`);
    const tags = e.image ? { title: e.name, image: { mime: e.mime, type: { id: 3 }, description: '', imageBuffer: e.image } } : { title: e.name };
    writeFileSync(file, NodeID3.write(tags, Buffer.alloc(2048 + i, 1)));
    return { id: e.id, name: e.name, artist: 'Fixture', album: 'Pressing', license_ccurl: e.license ?? BY, file, year: 2020, position: i + 1, duration: 60, genres: ['jazz'] };
  });
  writeFileSync(join(dir, '_manifest.json'), JSON.stringify(manifest));
  return dir;
}

function run(dir) {
  const out = join(dir, 'out');
  const res = spawnSync(process.execPath, [tool, '--in', dir, '--out', out, '--id', 'fixture', '--name', 'Fixture', '--repo', 'example/crates', '--tag', 'fixture-v1'], { encoding: 'utf8' });
  return { ...res, out };
}

test('covers are named by their image type, and the crate reads back whole', () => {
  const dir = pulled([
    // The tag says JPEG, the bytes are PNG: the bytes win.
    { id: '1', name: 'One', image: PNG, mime: 'image/jpeg' },
    { id: '2', name: 'Two', image: JPEG, mime: 'jpeg' },
    { id: '3', name: 'Three', image: Buffer.from('not an image'), mime: 'image/tiff' },
    { id: '4', name: 'Four', license: 'http://creativecommons.org/licenses/by-nc/4.0/' },
  ]);
  try {
    const res = run(dir);
    assert.equal(res.status, 0, res.stderr);
    const crate = JSON.parse(readFileSync(join(res.out, 'fixture.json'), 'utf8'));
    assert.deepEqual(crate.tracks.map((t) => t.id), ['jam-1', 'jam-2', 'jam-3']);
    const assets = readdirSync(join(res.out, 'fixture-v1')).sort();
    assert.equal(assets.filter((a) => a.endsWith('.png')).length, 1);
    assert.equal(assets.filter((a) => a.endsWith('.jpg')).length, 1);
    assert.match(crate.tracks[0].cover, /\/cover-[0-9a-f]{16}\.png$/);
    assert.match(crate.tracks[1].cover, /\/cover-[0-9a-f]{16}\.jpg$/);
    assert.equal(crate.tracks[2].cover, undefined, 'an unknown image type is left out');
    assert.match(res.stdout, /1 cover\(s\) of an unknown image type left out/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a crate with a track the station reader would drop is not written', () => {
  const dir = pulled([
    { id: '1', name: 'Fine' },
    { id: '2', name: 'x'.repeat(301) },
  ]);
  try {
    const res = run(dir);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /a station would drop 1 track\(s\)/);
    assert.match(res.stderr, /jam-2\): title/);
    assert.equal(existsSync(join(res.out, 'fixture.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
