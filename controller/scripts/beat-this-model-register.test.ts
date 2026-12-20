// The Beat This model register (schemas/beat-grid.ts): its Python copy in
// scripts/beat_this_grid.py is the same register, the shipped register is
// sane, and a stored whole-track grid stays readable across a model or
// preprocessing upgrade: read while its model or preprocessing is 'current'
// or 'older', refused only when 'revoked' or unregistered.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeWholeBeatGrid, encodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import {
  BEAT_THIS_MODEL_REGISTER,
  BEAT_THIS_PREPROCESSING_REGISTER,
  beatThisModelSha256,
  beatThisModelState,
  beatThisPreprocessingState,
  parseBeatGridProvenance,
  wholeGridModelReadable,
  wholeGridModelState,
  wholeGridPreprocessingReadable,
  wholeTrackBeatGridSchema,
  wholeTrackBeatGridSchemaFor,
  type BeatThisModelEntry,
  type BeatThisPreprocessingEntry,
} from '../src/schemas/beat-grid.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const [SMALL0, FINAL0_FIRST, FINAL0_RELEASE] = BEAT_THIS_MODEL_REGISTER.map(e => e.sha256);

// The Python register block, read as text: `NAME = "<hex>"` digests, then
// `("model", NAME, "state"),` and `(version, "state"),` entries
// (beat_this_grid.py documents the shape it keeps for this reader).
function pythonRegister(): { models: BeatThisModelEntry[]; preprocessing: BeatThisPreprocessingEntry[] } {
  const source = readFileSync(join(HERE, 'beat_this_grid.py'), 'utf8');
  const digests = new Map([...source.matchAll(/^([A-Z0-9_]+) = "([0-9a-f]{64})"$/gm)].map(m => [m[1], m[2]]));
  const block = (name: string) => {
    const match = new RegExp(`^${name} = \\(\\n([\\s\\S]*?)^\\)$`, 'm').exec(source);
    assert.ok(match, `${name} not found in beat_this_grid.py`);
    return match[1].split('\n').map(line => line.trim()).filter(Boolean);
  };
  const models = block('MODEL_REGISTER').map(line => {
    const m = /^\("(\w+)", (?:([A-Z0-9_]+)|"([0-9a-f]{64})"), "(\w+)"\),$/.exec(line);
    assert.ok(m, `unreadable MODEL_REGISTER line: ${line}`);
    const sha256 = m[3] ?? digests.get(m[2]);
    assert.ok(sha256, `no digest named ${m[2]}`);
    return { model: m[1], sha256, state: m[4] } as BeatThisModelEntry;
  });
  const preprocessing = block('PREPROCESSING_REGISTER').map(line => {
    const m = /^\((\d+), "(\w+)"\),$/.exec(line);
    assert.ok(m, `unreadable PREPROCESSING_REGISTER line: ${line}`);
    return { version: Number(m[1]), state: m[2] } as BeatThisPreprocessingEntry;
  });
  return { models, preprocessing };
}

test('the Python register is the TypeScript register', () => {
  const python = pythonRegister();
  assert.deepEqual(python.models, BEAT_THIS_MODEL_REGISTER.map(e => ({ ...e })));
  assert.deepEqual(python.preprocessing, BEAT_THIS_PREPROCESSING_REGISTER.map(e => ({ ...e })));
});

test('the shipped register is sane', () => {
  const states = new Set(['current', 'older', 'revoked']);
  const shas = BEAT_THIS_MODEL_REGISTER.map(e => e.sha256);
  assert.equal(new Set(shas).size, shas.length, 'a file is registered once');
  for (const entry of BEAT_THIS_MODEL_REGISTER) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(states.has(entry.state), entry.state);
  }
  for (const model of ['small0', 'final0'] as const) {
    assert.ok(BEAT_THIS_MODEL_REGISTER.some(e => e.model === model && e.state === 'current'), `${model} has no current file`);
  }
  const versions = BEAT_THIS_PREPROCESSING_REGISTER.map(e => e.version);
  assert.equal(new Set(versions).size, versions.length);
  for (const entry of BEAT_THIS_PREPROCESSING_REGISTER) {
    assert.ok(Number.isInteger(entry.version) && entry.version > 0);
    assert.ok(states.has(entry.state), entry.state);
  }
  assert.equal(BEAT_THIS_PREPROCESSING_REGISTER.filter(e => e.state === 'current').length, 1);
});

test('the shipped register: three current files, preprocessing 1 current', () => {
  assert.deepEqual(BEAT_THIS_MODEL_REGISTER.map(e => [e.model, e.state]),
    [['small0', 'current'], ['final0', 'current'], ['final0', 'current']]);
  assert.equal(FINAL0_RELEASE, '32530cda7a47f42876ee0b4f6adf33ce813be7584536f87ca069a9dff95279ed');
  assert.deepEqual(beatThisModelSha256.small0, [SMALL0]);
  assert.deepEqual(beatThisModelSha256.final0, [FINAL0_FIRST, FINAL0_RELEASE]);
  assert.equal(beatThisPreprocessingState(1), 'current');
});

const base = {
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'final0',
  modelSha256: FINAL0_RELEASE, preprocessingVersion: 1,
  durationMs: 2000, beatsMs: [0, 500, 1000, 1500], downbeatsMs: [0, 1000],
  source: { sha256: 'a'.repeat(64), bytes: 123, complete: true },
};

// A grid as the library stores it (format 2) and reads it back, through the
// schema of the given registers: parseSavedGrid's path in whole-beat-grid.ts.
function readStored(
  grid: Record<string, unknown>,
  models?: readonly BeatThisModelEntry[],
  preprocessing?: readonly BeatThisPreprocessingEntry[],
): boolean {
  const { blob, encoding } = encodeWholeBeatGrid(grid as typeof base & Record<string, unknown>);
  assert.equal(encoding, 2);
  return wholeTrackBeatGridSchemaFor(models, preprocessing).safeParse(decodeWholeBeatGrid(null, blob, encoding)).success;
}

test('the shipped register reads a stored grid from each registered file', () => {
  for (const { model, sha256 } of BEAT_THIS_MODEL_REGISTER) {
    assert.equal(readStored({ ...base, model, modelSha256: sha256 }), true, `${model} ${sha256}`);
    assert.equal(wholeTrackBeatGridSchema.safeParse({ ...base, model, modelSha256: sha256 }).success, true);
  }
  assert.equal(readStored({ ...base, modelSha256: 'f'.repeat(64) }), false, 'an unregistered file');
  assert.equal(readStored({ ...base, model: 'small0' }), false, 'a file under another model name');
  assert.equal(readStored({ ...base, preprocessingVersion: 2 }), false, 'an unregistered preprocessing version');
});

test('a model upgrade keeps older grids readable; only a revoked file drops them', () => {
  const upgrade = (state: 'current' | 'older' | 'revoked'): BeatThisModelEntry[] =>
    BEAT_THIS_MODEL_REGISTER.map(e => (e.sha256 === FINAL0_RELEASE ? { ...e, state } : e));
  assert.equal(readStored(base, upgrade('current')), true);
  assert.equal(readStored(base, upgrade('older')), true, 'an older model drops its grids');
  assert.equal(readStored(base, upgrade('revoked')), false, 'a revoked model still reads');
  assert.equal(readStored(base, BEAT_THIS_MODEL_REGISTER.filter(e => e.sha256 !== FINAL0_RELEASE)), false,
    'a file out of the register still reads');
  assert.equal(beatThisModelState('final0', FINAL0_RELEASE, upgrade('older')), 'older');
  assert.equal(wholeGridModelReadable('final0', FINAL0_RELEASE, upgrade('older')), true);
  assert.equal(wholeGridModelReadable('final0', FINAL0_RELEASE, upgrade('revoked')), false);
  assert.equal(beatThisModelState('small0', FINAL0_RELEASE), null);
});

test('a preprocessing upgrade keeps older grids readable; only a revoked version drops them', () => {
  const after = (state: 'older' | 'revoked'): BeatThisPreprocessingEntry[] =>
    [{ version: 1, state }, { version: 2, state: 'current' }];
  assert.equal(readStored(base, undefined, after('older')), true, 'older preprocessing drops its grids');
  assert.equal(readStored({ ...base, preprocessingVersion: 2 }, undefined, after('older')), true);
  assert.equal(readStored(base, undefined, after('revoked')), false, 'revoked preprocessing still reads');
  assert.equal(readStored({ ...base, preprocessingVersion: 3 }, undefined, after('older')), false);
  assert.equal(wholeGridPreprocessingReadable(1, after('older')), true);
  assert.equal(wholeGridPreprocessingReadable(1, after('revoked')), false);
  assert.equal(readStored({ ...base, preprocessingVersion: 1.5 }), false);
});

test('a parsed grid names its model state, so a consumer can tell current from older', () => {
  const parsed = wholeTrackBeatGridSchema.parse(base);
  assert.equal(wholeGridModelState(parsed), 'current');
  const older = BEAT_THIS_MODEL_REGISTER.map(e => (e.sha256 === FINAL0_RELEASE ? { ...e, state: 'older' as const } : e));
  assert.equal(wholeGridModelState(parsed, older), 'older');
});

test('window provenance reads any registered, non-revoked preprocessing version', () => {
  const provenance = {
    version: 1, backend: 'beat-this-onnx', model: 'custom', modelSha256: 'b'.repeat(64),
    preprocessingVersion: 1, windowStartMs: 0, windowEndMs: 40_000,
    evidence: { medianBpm: 120, intervalSupport: 1, librosaBeatSupport: 1 },
  };
  assert.ok(parseBeatGridProvenance(provenance));
  assert.equal(parseBeatGridProvenance({ ...provenance, preprocessingVersion: 2 }), null);
});
