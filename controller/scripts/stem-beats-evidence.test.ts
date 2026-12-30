import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseStemBeatsEvidence, stemBeatsCuesSchema } from '../src/music/stem-beats-evidence.js';
import type { WholeTrackBeatGrid } from '../src/schemas/beat-grid.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/stem-beats-evidence.json', import.meta.url), 'utf8'))
  .data.stem_beats_cues;
const grid = {
  source: { sha256: 'a'.repeat(64), bytes: 123, complete: true }, durationMs: 40000,
  beatsMs: Array.from({ length: 80 }, (_, i) => i * 500),
} as WholeTrackBeatGrid;
const parse = (x: typeof fixture, stored = false, revision = 'grid-1') =>
  parseStemBeatsEvidence(x.outgoingEvidence, x.outgoing, grid, revision, stored);

test('Stem Beats synthetic worker evidence round trips independently of timing', () => {
  const e = parse(fixture);
  assert.ok(e);
  assert.equal(e.entries.length, 3);
  assert.equal(e.entries[0].F, 37.5);
  assert.equal(e.entries[0].levels.E.reason, 'usable');
  assert.equal(e.gridRevision, 'grid-1');
  assert.deepEqual(parse({ ...fixture, outgoingEvidence: e }, true), e);
  assert.equal(parse({ ...fixture, outgoingEvidence: e }, true, 'changed'), undefined);
  assert.deepEqual(stemBeatsCuesSchema.parse(fixture), { incoming: fixture.incoming, outgoing: fixture.outgoing });
  assert.equal(parse({ incoming: fixture.incoming, outgoing: fixture.outgoing }), undefined);
});

test('Stem Beats evidence rejects changed, reordered, duplicate, stale and corrupt entries', () => {
  for (const change of [
    (x: typeof fixture) => { x.outgoingEvidence.version = 2; },
    (x: typeof fixture) => { x.outgoingEvidence.source.sha256 = 'b'.repeat(64); },
    (x: typeof fixture) => { x.outgoing[0].bpm++; },
    (x: typeof fixture) => { x.outgoing.reverse(); },
    (x: typeof fixture) => { x.outgoingEvidence.entries[0].index = 2; },
    (x: typeof fixture) => { x.outgoingEvidence.entries[0].levels.E.index++; },
    (x: typeof fixture) => { x.outgoingEvidence.entries[0].F = NaN; },
    (x: typeof fixture) => { x.outgoingEvidence.entries[0].L = 1; },
    (x: typeof fixture) => { delete x.outgoingEvidence.entries[0].timing.timingValidated; },
    (x: typeof fixture) => { x.outgoing[1] = x.outgoing[0]; x.outgoingEvidence.entries[1].timing = x.outgoing[0]; },
  ]) {
    const x = structuredClone(fixture);
    change(x);
    assert.equal(parse(x), undefined);
    // Optional corruption never changes the timing schema's readiness.
    assert.equal(stemBeatsCuesSchema.safeParse(x).success, true);
  }
});

test('Stem Beats evidence remaps raw indices after validation filtering', () => {
  const x = structuredClone(fixture);
  x.outgoing[0].timingValidated = false;
  x.outgoingEvidence.entries[0].timing.timingValidated = false;
  const e = parse(x);
  assert.ok(e);
  assert.deepEqual(e.entries.map(v => v.index), [0, 1]);
  // Fresh preparation parses timing and evidence before writing the row.
  const persisted = JSON.parse(JSON.stringify({ ...stemBeatsCuesSchema.parse(x), outgoingEvidence: e }));
  const reloaded = parse(persisted, true);
  assert.ok(reloaded);
  assert.deepEqual(reloaded.entries.map(v => v.timing), persisted.outgoing);
  assert.deepEqual(reloaded.entries.map(v => v.index), [0, 1]);
  assert.deepEqual(reloaded.entries.map(v => v.F), e.entries.map(v => v.F));
  persisted.outgoing[0].bpm++;
  assert.equal(parse(persisted, true), undefined);
  assert.equal(stemBeatsCuesSchema.safeParse(persisted).success, true);
});
