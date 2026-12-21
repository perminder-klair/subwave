// How whole-track beat grids are stored (music/beat-grid-codec.ts) and moved
// between formats (music/beat-grid-encoding-cli.ts).
//
// Pinned here:
//   - format 2 is lossless: a grid reads back identical, every field kept,
//     unknown ones included, and it is far smaller than format 1;
//   - a grid format 2 cannot hold identically is stored in format 1;
//   - formats 0 and 1 stay readable;
//   - the half-bar drop a grid may carry travels in format 2's header and
//     reads back through the schema; a grid stored without one reads as it
//     always did, with no drop;
//   - the conversion writes only rows that read back identical and are still
//     the row read, honours --limit and --dry-run, and goes back with --to 1.
// Run: npm test -- beat-grid-codec

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-beat-grid-codec-'));
process.env.STATE_DIR = stateDir;
const db = await import('../src/music/library-db.js');
const C = await import('../src/music/beat-grid-codec.js');
const { beatThisModelSha256: beatThisSha } = await import('../src/schemas/beat-grid.js');
const cli = await import('../src/music/beat-grid-encoding-cli.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  db.close();
  await removeTempDir(stateDir);
});

// A realistic grid: 20 ms frames, a wandering tempo, a downbeat every 4 beats,
// and a field the schema does not know riding along (the codec keeps it).
function grid(seed = 1, beats = 480) {
  const beatsMs: number[] = [];
  let t = 380 + seed * 20;
  for (let i = 0; i < beats; i++) {
    beatsMs.push(t);
    t += 480 + ((i * 7 + seed) % 5) * 20;
  }
  return {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'final0',
    modelSha256: '6ea0954f813f58cd945bd9215c0ed39330e811baa428ede6576bc32149eca965',
    preprocessingVersion: 1, durationMs: t + 2000, beatsMs,
    downbeatsMs: beatsMs.filter((_, i) => i % 4 === 1),
    source: { bytes: 9_000_000 + seed, sha256: 'a'.repeat(64), complete: true },
    futureField: { nested: [1, 'x', null] },
  } as never as { beatsMs: number[]; downbeatsMs: number[] } & Record<string, unknown>;
}

test('format 2 reads back identical and is far smaller than format 1', () => {
  const g = grid();
  const v2 = C.encodeWholeBeatGrid(g);
  assert.equal(v2.encoding, 2);
  assert.deepEqual(C.decodeWholeBeatGrid(null, v2.blob, 2), g);
  const v1 = C.encodeWholeBeatGrid(g, 1);
  assert.equal(v1.encoding, 1);
  assert.deepEqual(C.decodeWholeBeatGrid(null, v1.blob, 1), g);
  assert.ok(v2.blob.length * 3 < v1.blob.length, `${v2.blob.length} vs ${v1.blob.length}`);
});

test('the half-bar drop round-trips in every format; a grid without one reads as before', () => {
  const sha = beatThisSha.small0[0];
  const base = { ...grid(3, 64), model: 'small0', modelSha256: sha, source: { bytes: 9_000_003, sha256: 'a'.repeat(64), complete: true } };
  for (const drop of [{ beatMs: 30_000, jumpDb: 21.37 }, { beatMs: null, jumpDb: null }, { beatMs: 0, jumpDb: -3.5 }]) {
    const g = { ...base, halfBarDrop: drop };
    for (const enc of [2, 1] as const) {
      const stored = C.encodeWholeBeatGrid(g, enc);
      assert.equal(stored.encoding, enc);
      assert.deepEqual(C.decodeWholeBeatGrid(null, stored.blob, enc), g);
      assert.deepEqual(C.parseStoredWholeBeatGrid(null, stored.blob, enc)?.halfBarDrop, drop);
    }
    assert.deepEqual(C.parseStoredWholeBeatGrid(JSON.stringify(g), null, 0)?.halfBarDrop, drop);
  }
  // A row stored before the drop existed: no key, the rest exactly as before.
  const old = C.encodeWholeBeatGrid(base);
  const read = C.parseStoredWholeBeatGrid(null, old.blob, old.encoding)!;
  assert.equal('halfBarDrop' in read, false);
  assert.deepEqual(read.beatsMs, base.beatsMs);
  assert.deepEqual(read.downbeatsMs, base.downbeatsMs);
  assert.deepEqual(C.encodeWholeBeatGrid(base).blob, old.blob, 'the same grid encodes to the same bytes');
  // A malformed drop makes the row unreadable, as any malformed field does.
  assert.equal(C.parseStoredWholeBeatGrid(JSON.stringify({ ...base, halfBarDrop: { beatMs: 1.5, jumpDb: 20 } }), null, 0), null);
  assert.equal(C.parseStoredWholeBeatGrid(JSON.stringify({ ...base, halfBarDrop: { beatMs: 100 } }), null, 0), null);
});

test('the kicks round-trip in every format; a grid without them reads and encodes as before', () => {
  const sha = beatThisSha.small0[0];
  const base = { ...grid(3, 64), model: 'small0', modelSha256: sha, source: { bytes: 9_000_003, sha256: 'a'.repeat(64), complete: true } };
  const kickBeats = { anchorMs: -1, periodUs: 483_871, hits: '0110'.repeat(40) };
  const g = { ...base, halfBarDrop: { beatMs: 30_000, jumpDb: 21.37 }, kickBeats };
  for (const enc of [2, 1] as const) {
    const stored = C.encodeWholeBeatGrid(g, enc);
    assert.deepEqual(C.decodeWholeBeatGrid(null, stored.blob, enc), g);
    assert.deepEqual(C.parseStoredWholeBeatGrid(null, stored.blob, enc)?.kickBeats, kickBeats);
  }
  assert.deepEqual(C.parseStoredWholeBeatGrid(JSON.stringify(g), null, 0)?.kickBeats, kickBeats);
  const old = C.encodeWholeBeatGrid(base);
  assert.equal('kickBeats' in C.parseStoredWholeBeatGrid(null, old.blob, old.encoding)!, false);
  assert.deepEqual(C.encodeWholeBeatGrid(base).blob, old.blob, 'a grid without kicks encodes to the same bytes');
  // Malformed kicks make the row unreadable, as any malformed field does.
  for (const bad of [{ ...kickBeats, hits: '012' }, { ...kickBeats, hits: '' }, { ...kickBeats, periodUs: 0 }, { ...kickBeats, anchorMs: 0.5 }]) {
    assert.equal(C.parseStoredWholeBeatGrid(JSON.stringify({ ...base, kickBeats: bad }), null, 0), null, JSON.stringify(bad).slice(0, 60));
  }
});

test('edge grids: no beats, one beat, the first downbeat on beat 0, large gaps', () => {
  const base = grid();
  for (const [beatsMs, downbeatsMs] of [[[], []], [[0], [0]], [[0, 500, 1000], [0, 1000]], [[5, 2 ** 31, 2 ** 40], [2 ** 40]]] as Array<[number[], number[]]>) {
    const g = { ...base, beatsMs, downbeatsMs };
    const e = C.encodeWholeBeatGrid(g);
    assert.equal(e.encoding, 2, JSON.stringify(beatsMs));
    assert.deepEqual(C.decodeWholeBeatGrid(null, e.blob, 2), g);
  }
});

test('a grid format 2 cannot hold identically is stored in format 1', () => {
  const base = grid();
  for (const g of [
    { ...base, downbeatsMs: [base.beatsMs[1] + 1] },          // a downbeat that is not a beat
    { ...base, beatsMs: [0, 500.5], downbeatsMs: [] },        // not an integer
    { ...base, beatsMs: [500, 400], downbeatsMs: [] },        // not increasing
    { ...base, beatsMs: [-20, 400], downbeatsMs: [] },        // negative
  ]) {
    const e = C.encodeWholeBeatGrid(g);
    assert.equal(e.encoding, 1);
    assert.deepEqual(C.decodeWholeBeatGrid(null, e.blob, 1), JSON.parse(JSON.stringify(g)));
  }
});

test('only the read-back decides format 2: a value that encodes without error but reads back different', () => {
  // Numeric strings pass the varint writer ('500' - 0 is 500) yet read back as
  // numbers: only decoding the blob and comparing catches it.
  const g = { ...grid(), beatsMs: ['500', '1000'] as never, downbeatsMs: [] };
  const e = C.encodeWholeBeatGrid(g);
  assert.equal(e.encoding, 1);
  assert.deepEqual(C.decodeWholeBeatGrid(null, e.blob, 1), g);
});

test('a format 2 blob with bytes past its end is refused', async () => {
  const { inflateRawSync } = await import('node:zlib');
  const blob = C.encodeWholeBeatGrid(grid()).blob;
  const padded = deflateRawSync(Buffer.concat([inflateRawSync(blob), Buffer.from([0])]));
  assert.throws(() => C.decodeWholeBeatGrid(null, padded, 2), /trailing/);
});

test('formats 0 and 1 stay readable; nothing stored is nothing read; a corrupt blob throws', () => {
  const g = grid();
  assert.deepEqual(C.decodeWholeBeatGrid(JSON.stringify(g), null, 0), g);
  assert.deepEqual(C.decodeWholeBeatGrid('{}', deflateRawSync(Buffer.from(JSON.stringify(g))), 1), g);
  assert.equal(C.decodeWholeBeatGrid(null, null, null), null);
  const blob = C.encodeWholeBeatGrid(g).blob;
  assert.throws(() => C.decodeWholeBeatGrid(null, blob.subarray(0, blob.length - 8), 2));
});

// --- the conversion command ---------------------------------------------
const MODEL_SHA = '6ea0954f813f58cd945bd9215c0ed39330e811baa428ede6576bc32149eca965';
function seed(id: string, encoding: 1 | 2, g: Record<string, unknown>) {
  db.upsertTrackMeta(id, { title: id, artist: 'a', album: 'b', duration: 230 } as never);
  const { blob } = C.encodeWholeBeatGrid(g as never, encoding);
  db.requireDb().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids
    (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
    VALUES (?, ?, '{}', ?, ?, 'ready', 1, 'final0', ?, 'now')`).run(id, `rev-${id}`, blob, encoding, MODEL_SHA);
}
const row = (id: string) => db.requireDb().prepare('SELECT encoding_version AS v, grid_blob AS blob FROM whole_track_beat_grids WHERE track_id = ?')
  .get(id) as { v: number; blob: Buffer };

test('the conversion: limit, dry run, identical read-back, and back again', () => {
  const grids = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < 5; i++) {
    const g = grid(i + 2);
    grids.set(`t${i}`, g);
    seed(`t${i}`, 1, g);
  }
  // Not schema-valid: left alone and counted (sorts last, so --limit below
  // reaches only good rows).
  seed('zbad', 1, { nonsense: true, beatsMs: [1], downbeatsMs: [] });

  const dry = cli.runEncoding({ to: 2, limit: null, dryRun: true });
  assert.equal(dry.converted, 5);
  assert.equal(dry.unreadable, 1);
  assert.equal(row('t0').v, 1, 'a dry run writes nothing');

  const two = cli.runEncoding({ to: 2, limit: 2, dryRun: false });
  assert.equal(two.converted, 2);
  assert.deepEqual([0, 1, 2, 3, 4].map(i => row(`t${i}`).v), [2, 2, 1, 1, 1], '--limit');
  assert.ok(two.bytesAfter * 3 < two.bytesBefore);

  const rest = cli.runEncoding({ to: 2, limit: null, dryRun: false });
  assert.equal(rest.converted, 3);
  for (const [id, g] of grids) assert.deepEqual(C.decodeWholeBeatGrid(null, row(id).blob, row(id).v), g, id);
  assert.equal(row('zbad').v, 1);

  const back = cli.runEncoding({ to: 1, limit: null, dryRun: false });
  assert.equal(back.converted, 5);
  for (const [id, g] of grids) {
    assert.equal(row(id).v, 1);
    assert.deepEqual(C.decodeWholeBeatGrid(null, row(id).blob, 1), g, id);
  }
});

test('the arguments', () => {
  assert.deepEqual(cli.parseEncodingArgs([]), { to: 2, limit: null, dryRun: false });
  assert.deepEqual(cli.parseEncodingArgs(['--to', '1', '--limit', '50', '--dry-run']), { to: 1, limit: 50, dryRun: true });
  assert.throws(() => cli.parseEncodingArgs(['--to', '3']));
  assert.throws(() => cli.parseEncodingArgs(['--limit', '0']));
});
