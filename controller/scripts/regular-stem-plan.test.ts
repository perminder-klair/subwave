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

// A grid as Beat This writes one: each beat on the nearest 20 ms frame.
function framed(bpm: number, { firstMs = 400, metre = 4, durationMs = 180_000, wander = 0 } = {}): WholeTrackBeatGrid {
  const beatMs = 60_000 / bpm;
  const beatsMs: number[] = [];
  for (let i = 0; firstMs + i * beatMs < durationMs; i++) {
    beatsMs.push(Math.round((firstMs + i * beatMs + wander * Math.sin(i / 5)) / 20) * 20);
  }
  return { ...grid(), durationMs, beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % metre === 0) };
}
const matched = (out: WholeTrackBeatGrid, inn: WholeTrackBeatGrid) =>
  planRegularStemBlend(evidence, { ...evidence, id: 'in' }, out, inn, null, true);

/** Clip sample an outgoing source sample plays at, by the plan's own map. */
function playsAt(stretch: readonly (readonly [number, number])[], source: number): number {
  let [x0, y0] = [0, 0];
  for (const [x, y] of stretch) {
    if (source <= x) return y0 + (source - x0) * (y - y0) / (x - x0);
    [x0, y0] = [x, y];
  }
  return y0;
}

test('the tempo match puts every true outgoing beat on an incoming one, off grids rounded to 20 ms', () => {
  for (const [outBpm, inBpm] of [[124, 122], [122, 124.9], [120, 120], [97.3, 99.1], [174, 171]]) {
    const plan = matched(framed(outBpm, { firstMs: 333 }), framed(inBpm, { firstMs: 471 }));
    assert.ok(plan?.stretch, `${outBpm} into ${inBpm}`);
    const outLength = plan.outgoing.endSample - plan.outgoing.startSample;
    const clipLength = plan.incoming.endSample - plan.incoming.startSample;
    assert.deepEqual(plan.stretch.at(-1), [outLength, clipLength]);
    const outBeat = 60 / outBpm;
    const first = Math.round((plan.outgoing.startSample / 44_100 - 0.333) / outBeat);
    for (let k = 0; k <= 32; k++) {
      const source = Math.round((0.333 + (first + k) * outBeat) * 44_100) - plan.outgoing.startSample;
      const lands = playsAt(plan.stretch, Math.max(0, source)) / 44_100;
      const beat = 0.471 + k * 60 / inBpm - plan.incoming.startSample / 44_100;
      // The first bar still carries what the native-speed opening cost.
      assert.ok(Math.abs(lands - beat) < (k < 4 ? 0.018 : 0.012), `${outBpm} into ${inBpm}, beat ${k}: ${((lands - beat) * 1000).toFixed(1)} ms`);
    }
  }
});

test('the tempo match opens at native speed for the whole seam overlap', () => {
  const [native] = matched(framed(124), framed(122))!.stretch!;
  assert.equal(native[0], native[1]);
  assert.ok(native[0] >= 0.3 * 44_100);
});

test('the tempo match carries eight outgoing bars onto four or sixteen incoming ones at half or double time', () => {
  const bars = (inBpm: number, outBpm: number) => {
    const plan = matched(framed(outBpm), framed(inBpm));
    assert.ok(plan);
    return Math.round((plan.incoming.endSample - plan.incoming.startSample) / 44_100 / (240 / inBpm));
  };
  assert.equal(bars(70, 141), 4);
  assert.equal(bars(141, 70), 16);
  assert.equal(bars(121, 120), 8);
});

test('the tempo match blends nothing it cannot lock', () => {
  assert.equal(matched(framed(120), framed(125)), null, 'past the 3% gate');
  assert.equal(matched(framed(120, { wander: 60 }), framed(120)), null, 'an outgoing tempo that wanders');
  assert.equal(matched(framed(120), framed(120, { wander: 60 })), null, 'an incoming tempo that wanders');
  assert.equal(matched(framed(120), framed(120, { metre: 3 })), null, 'another metre');
  const dropped = framed(120);
  const gap = dropped.beatsMs.length - 12;
  assert.equal(matched({ ...dropped, beatsMs: dropped.beatsMs.filter((_, i) => i !== gap + 1) }, framed(120)), null, 'a missing beat');
});

test('the tempo match keeps the first bar of a track that opens on its beat', () => {
  // 124 BPM from 0: some fits put beat one a few ms before the file starts.
  for (const bpm of [118.3, 121.7, 124, 126.1]) {
    const plan = matched(framed(bpm), framed(bpm, { firstMs: 0 }));
    assert.ok(plan, `${bpm}`);
    assert.ok(plan.incoming.startSample >= 0 && plan.incoming.startSample < 0.03 * 44_100, `${bpm}: ${plan.incoming.startSample}`);
  }
});

test('with the tempo match off a plan says nothing about one', () => {
  const plan = planRegularStemBlend(evidence, { ...evidence, id: 'in' }, grid(), grid());
  assert.deepEqual(Object.keys(plan!).sort(), ['incoming', 'outgoing', 'sampleRate', 'style']);
  assert.deepEqual(planRegularStemBlend(evidence, { ...evidence, id: 'in' }, grid(), grid(), null, false), plan);
});
