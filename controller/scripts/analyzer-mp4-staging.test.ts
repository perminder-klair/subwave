// An MP4/M4A with its index (`moov`) behind the audio cannot be opened from a
// capped prefix, so both downloads read it on to its end, up to a ceiling
// (#2782). The controller's walk (src/music/mp4-index.ts) and the worker's
// (scripts/analyze_worker.py) are driven from one table here, because two
// copies that disagree would stage the same track differently.
//
// Loopback HTTP only. The files are atom headers over zeros: this is about
// which bytes are staged, not about decoding them.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { MP4_STAGE_MAX_BYTES, Mp4IndexProbe, stagingLimit } from '../src/music/mp4-index.js';
import { removeTempDir } from './test-utils/temp-dir.js';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const CAP = 200_000;
const MIB = 1024 * 1024;

function header(kind: string, size: number): Buffer {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(size, 0);
  h.write(kind, 4, 'latin1');
  return h;
}
const atom = (kind: string, body: number) => Buffer.concat([header(kind, body + 8), Buffer.alloc(body)]);
function wide(kind: string, size: number, body = 0): Buffer {
  const h = Buffer.alloc(16);
  h.writeUInt32BE(1, 0);
  h.write(kind, 4, 'latin1');
  h.writeBigUInt64BE(BigInt(size), 8);
  return Buffer.concat([h, Buffer.alloc(body)]);
}

const ftyp = atom('ftyp', 20);
const audio = atom('mdat', CAP * 2);
const moov = atom('moov', 5000);

// `needs`: the offset the walk asks for given the first CAP bytes. `whole`:
// the download reads to the end of the file.
const FILES: Record<string, { body: Buffer; needs: number | null; whole: boolean }> = {
  trailing: { body: Buffer.concat([ftyp, atom('free', 0), audio, moov]), needs: 28 + 8 + audio.length + 1, whole: true },
  // The layout measured in the issue: several `mdat`s ahead of the index.
  'several-mdat': { body: Buffer.concat([ftyp, atom('mdat', 1000), atom('mdat', 0), audio, moov]), needs: 28 + 1008 + 8 + audio.length + 1, whole: true },
  '64-bit-mdat': { body: Buffer.concat([ftyp, wide('mdat', 16 + CAP * 2, CAP * 2), moov]), needs: 28 + 16 + CAP * 2 + 1, whole: true },
  fronted: { body: Buffer.concat([ftyp, moov, audio]), needs: null, whole: false },
  // An index the cap cuts through (cover art in it) is no better than none.
  'cut-index': { body: Buffer.concat([ftyp, atom('moov', CAP * 2), audio]), needs: 28 + CAP * 2 + 8, whole: true },
  'open-ended-moov': { body: Buffer.concat([ftyp, header('moov', 0), Buffer.alloc(CAP * 2)]), needs: Infinity, whole: true },
  'open-ended-mdat': { body: Buffer.concat([ftyp, header('mdat', 0), Buffer.alloc(CAP * 2)]), needs: null, whole: false },
  // The header alone says the index is past the ceiling: nothing more is read.
  'past-ceiling': { body: Buffer.concat([ftyp, header('mdat', 200 * MIB), Buffer.alloc(CAP * 2)]), needs: 28 + 200 * MIB + 1, whole: false },
  'damaged-size': { body: Buffer.concat([ftyp, header('mdat', 3), Buffer.alloc(CAP * 2)]), needs: null, whole: false },
  'tiny-atoms': { body: Buffer.concat([ftyp, ...Array.from({ length: 30_000 }, () => atom('free', 0)), Buffer.alloc(CAP)]), needs: null, whole: false },
  mp3: { body: Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(CAP * 2)]), needs: null, whole: false },
  flac: { body: Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(CAP * 2)]), needs: null, whole: false },
};

const sent = new Map<string, number>();
const server = createServer((req, res) => {
  req.on('error', () => {});
  res.on('error', () => {});
  const url = new URL(req.url || '/', 'http://localhost');
  const id = url.searchParams.get('id') || '';
  sent.set(id, (sent.get(id) ?? 0) + 1);
  if (id === 'dropped') {
    // Promises the whole file, then goes away past the cap, before the index.
    const { body } = FILES.trailing;
    res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': String(body.length) });
    res.write(body.subarray(0, CAP + 70_000), () => setTimeout(() => res.destroy(), 20));
    return;
  }
  const { body } = FILES[id]!;
  res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': String(body.length) });
  res.end(body);
});

let analyzer: typeof import('../src/music/analyzer.js');
let tmpDir: string;
let base: string;

before(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'subwave-mp4-staging-'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
  process.env.STATE_DIR = tmpDir;
  process.env.ANALYZE_MAX_BYTES = String(CAP);
  process.env.NAVIDROME_URL = base;
  process.env.NAVIDROME_USER = 'test';
  process.env.NAVIDROME_PASS = 'test';
  analyzer = await import('../src/music/analyzer.js');
});

after(async () => {
  analyzer?.shutdown();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await removeTempDir(tmpDir);
});

function walk(prefix: Buffer, chunk: number): number | null {
  const probe = new Mp4IndexProbe();
  for (let i = 0; i < prefix.length; i += chunk) probe.push(prefix.subarray(i, i + chunk));
  return probe.needs();
}

test('the walk finds the index however the bytes are split', () => {
  for (const [id, { body, needs }] of Object.entries(FILES)) {
    for (const chunk of [1, 3, 7, 16, 1000, 65536, CAP]) {
      assert.equal(walk(body.subarray(0, CAP), chunk), needs, `${id}, ${chunk}-byte chunks`);
    }
  }
});

test('bytes too few to name a container are not an MP4', () => {
  assert.equal(walk(Buffer.alloc(0), 1), null);
  assert.equal(walk(Buffer.from('audio'), 1), null);
  assert.equal(walk(ftyp.subarray(0, 7), 7), null);
  assert.equal(walk(ftyp.subarray(0, 8), 8), ftyp.length + 1);
});

test('the ceiling holds, and a cap already past it is left alone', () => {
  assert.equal(stagingLimit(CAP, null, null), CAP);
  assert.equal(stagingLimit(CAP, CAP + 1, null), MP4_STAGE_MAX_BYTES);
  assert.equal(stagingLimit(CAP, CAP + 1, MP4_STAGE_MAX_BYTES - 1), MP4_STAGE_MAX_BYTES);
  assert.equal(stagingLimit(CAP, CAP + 1, MP4_STAGE_MAX_BYTES), CAP, 'a file the ceiling would cut is not read on');
  assert.equal(stagingLimit(CAP, MP4_STAGE_MAX_BYTES + 1, null), CAP);
  assert.equal(stagingLimit(MP4_STAGE_MAX_BYTES * 2, MP4_STAGE_MAX_BYTES * 3, null), MP4_STAGE_MAX_BYTES * 2);
});

test('the controller stages a trailing-index MP4 whole, in one request, and caps the rest', async () => {
  for (const [id, { body, whole }] of Object.entries(FILES)) {
    sent.delete(id);
    const { path, complete } = await analyzer.downloadCapped(id);
    assert.equal(complete, whole, id);
    assert.equal(sent.get(id), 1, `${id}: one request`);
    const staged = readFileSync(path);
    if (whole) assert.ok(staged.equals(body), `${id}: byte for byte`);
    else assert.ok(staged.length >= CAP && staged.length < body.length, `${id}: ${staged.length} bytes`);
  }
});

test('a connection lost while reading on to the index is a failed download, not a complete one', async () => {
  await assert.rejects(analyzer.downloadCapped('dropped'));
});

const python = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0;

// Async: the worker's download is answered by the server in this process.
function runPython(code: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('python3', ['-c', code, ...args], {
      cwd: scriptsDir, env: { ...process.env, ANALYZE_MAX_BYTES: String(CAP) },
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', reject);
    p.on('close', (code_) => (code_ === 0 ? resolve(out) : reject(new Error(err || `exit ${code_}`))));
  });
}

test('the worker walks, stages and refuses the same way', { skip: !python && 'python3 not on PATH' }, async () => {
  const ids = Object.keys(FILES);
  for (const id of ids) writeFileSync(join(tmpDir, `${id}.prefix`), FILES[id]!.body.subarray(0, CAP));
  for (const n of [0, 7, 8]) writeFileSync(join(tmpDir, `short-${n}`), ftyp.subarray(0, n));
  const answers = JSON.parse(await runPython(`
import json, math, os, sys
import analyze_worker as aw
base, tmp, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
out = {"ceiling": aw.MP4_STAGE_MAX_BYTES, "files": {},
       "short": [aw.mp4_index_needs(os.path.join(tmp, "short-%d" % n)) for n in (0, 7, 8)]}
for i in ids:
    prefix = os.path.join(tmp, i + ".prefix")
    needs = aw.mp4_index_needs(prefix)
    path, complete = aw.fetch_audio(base + "/?id=" + i)
    out["files"][i] = {"needs": "inf" if needs == math.inf else needs, "complete": complete,
                       "bytes": os.path.getsize(path), "unopenable": aw.unopenable_prefix(prefix, False),
                       "whole_is_never_capped": aw.unopenable_prefix(prefix, True)}
    os.remove(path)
try:
    aw.fetch_audio(base + "/?id=dropped")
    out["dropped"] = "accepted"
except Exception as e:
    out["dropped"] = "refused"
print(json.dumps(out))
`, [base, tmpDir, ...ids]));
  assert.equal(answers.ceiling, MP4_STAGE_MAX_BYTES);
  assert.equal(answers.dropped, 'refused');
  assert.deepEqual(answers.short, [null, null, ftyp.length + 1]);
  for (const id of ids) {
    const { body, needs, whole } = FILES[id]!;
    const a = answers.files[id];
    assert.equal(a.needs === 'inf' ? Infinity : a.needs, needs, `${id}: needs`);
    assert.equal(a.complete, whole, `${id}: complete`);
    if (whole) assert.equal(a.bytes, body.length, `${id}: whole`);
    else assert.ok(a.bytes < body.length, `${id}: capped`);
    assert.equal(a.unopenable, needs === null ? null : 'index-past-cap', `${id}: unopenable`);
    assert.equal(a.whole_is_never_capped, null, id);
  }
  assert.equal(statSync(join(tmpDir, 'trailing.prefix')).size, CAP);
});
