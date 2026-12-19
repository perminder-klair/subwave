import assert from 'node:assert/strict';
import test from 'node:test';
import { planRegularStemBlend } from '../src/broadcast/regular-stem-plan.js';
import { beatThisModelSha256, type WholeTrackBeatGrid } from '../src/schemas/beat-grid.js';

function grid(beatMs = 500): WholeTrackBeatGrid {
  const beatsMs = Array.from({ length: Math.floor(180_000 / beatMs) }, (_, i) => i * beatMs);
  return {
    version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
    modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 180_000,
    beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
    source: { complete: true, sha256: 'a'.repeat(64), bytes: 100 },
  };
}

const evidence = {
  id: 'out', outro: { startMs: 175_000, ending: 'cold' as const, lufs: null, bpm: 120, beats: null, bars: null },
  edgeLeadMs: 0, leadSilenceMs: null, decodedDurationMs: 180_000, edgeTailMs: 0, tailStartMs: null,
};

test('regular blends use eight bars and cover all three styles without stretching', () => {
  const styles = new Set<string>();
  for (let i = 0; i < 64; i++) {
    const plan = planRegularStemBlend(evidence, { ...evidence, id: `in-${i}` }, grid(), grid());
    assert.ok(plan);
    styles.add(plan.style);
    assert.equal(plan.outgoing.endSample - plan.outgoing.startSample, 16 * plan.sampleRate);
    assert.equal(plan.incoming.endSample - plan.incoming.startSample, 16 * plan.sampleRate);
    assert.equal(planRegularStemBlend(evidence, { ...evidence, id: `in-${i}` }, grid(), grid())?.style, plan.style);
  }
  assert.deepEqual([...styles].sort(), ['drums-late', 'rhythm-late', 'vocals-late']);
});

test('regular blends reject mismatched acoustic provenance, tempo and trims', () => {
  const incoming = { ...evidence, id: 'in' };
  const mismatched = {
    ...evidence,
    outro: { ...evidence.outro, gridProvenance: {
      version: 1 as const, backend: 'beat-this-onnx' as const, model: 'small0' as const,
      modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1 as const,
      windowStartMs: 160_000, windowEndMs: 180_000,
      evidence: { medianBpm: 120, intervalSupport: 1, librosaBeatSupport: 1 },
      source: { complete: true, sha256: 'b'.repeat(64), bytes: 100 },
    } },
  };
  assert.equal(planRegularStemBlend(mismatched, incoming, grid(), grid()), null);
  assert.equal(planRegularStemBlend(evidence, incoming, grid(), grid(600)), null);
  assert.equal(planRegularStemBlend(evidence, incoming, grid(), grid(), 160), null);
});
