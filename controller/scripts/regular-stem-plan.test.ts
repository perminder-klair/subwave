import assert from 'node:assert/strict';
import test from 'node:test';
import { planRegularStemBlend, tempoGapText } from '../src/broadcast/regular-stem-plan.js';
import { gridBpm } from '../src/music/bar-metre.js';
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
  for (const [outBpm, inBpm] of [[124, 122], [122, 124.9], [120, 120], [97.3, 99.1], [174, 171], [120, 127], [128, 120.5], [84, 88.8]]) {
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
      // The first bar still carries what the 0.35 s native-speed opening cost,
      // while the incoming side is 25 dB down or more.
      const opening = k < 4 ? 0.35 * Math.abs(outBpm / inBpm - 1) : 0;
      assert.ok(Math.abs(lands - beat) < 0.012 + opening, `${outBpm} into ${inBpm}, beat ${k}: ${((lands - beat) * 1000).toFixed(1)} ms`);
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
  assert.equal(matched(framed(120), framed(128)), null, 'past the 6% gate');
  assert.equal(matched(framed(120, { wander: 60 }), framed(120)), null, 'an outgoing tempo that wanders');
  assert.equal(matched(framed(120), framed(120, { wander: 60 })), null, 'an incoming tempo that wanders');
  assert.equal(matched(framed(120), framed(120, { metre: 3 })), null, 'another metre');
  assert.equal(matched(framed(120, { metre: 2 }), framed(120, { metre: 2 })), null, 'half bars, which name no downbeat');
});

/** `grid` with one beat (never a downbeat) missing `fromEdge` bars in from the start or the end. */
function stumble(grid: WholeTrackBeatGrid, side: 'head' | 'tail', fromEdge: number): WholeTrackBeatGrid {
  const bar = side === 'head' ? fromEdge : grid.downbeatsMs.length - 1 - fromEdge;
  const gone = grid.beatsMs.indexOf(grid.downbeatsMs[bar]) + 1;
  return { ...grid, beatsMs: grid.beatsMs.filter((_, i) => i !== gone) };
}

test('the tempo match steps in past an unsteady intro or outro, and no further than it must', () => {
  const steady = framed(120);
  const usual = matched(steady, steady)!;
  const bar = 2 * 44_100;
  // The last window loses a beat in its second bar from the end: two bars in is clear of it.
  const outro = matched(stumble(steady, 'tail', 2), steady);
  assert.ok(outro);
  assert.ok(Math.abs(usual.outgoing.startSample - outro.outgoing.startSample - 2 * bar) < 0.02 * 44_100);
  assert.deepEqual(outro.incoming, usual.incoming);
  const intro = matched(steady, stumble(steady, 'head', 2));
  assert.ok(intro);
  assert.ok(Math.abs(intro.incoming.startSample - usual.incoming.startSample - 3 * bar) < 0.02 * 44_100);
  assert.deepEqual(intro.outgoing, usual.outgoing);
});

test('the tempo match gives up rather than step over more than 30 seconds of a song', () => {
  const steady = framed(120);
  // 2 s bars: a stumble in every one of the outermost eighteen leaves nothing within 30 s.
  const rough = (side: 'head' | 'tail') => Array.from({ length: 18 }, (_, i) => i + (side === 'tail' ? 1 : 0))
    .reduce((grid, at) => stumble(grid, side, at), steady);
  assert.equal(matched(rough('tail'), steady), null);
  assert.equal(matched(steady, rough('head')), null);
  // Without the match, the same songs blend as they always did.
  assert.ok(planRegularStemBlend(evidence, { ...evidence, id: 'in' }, rough('tail'), steady));
});

test('the tempo match keeps the first bar of a track that opens on its beat', () => {
  // 124 BPM from 0: some fits put beat one a few ms before the file starts.
  for (const bpm of [118.3, 121.7, 124, 126.1]) {
    const plan = matched(framed(bpm), framed(bpm, { firstMs: 0 }));
    assert.ok(plan, `${bpm}`);
    assert.ok(plan.incoming.startSample >= 0 && plan.incoming.startSample < 0.03 * 44_100, `${bpm}: ${plan.incoming.startSample}`);
  }
});

/** A framed 4/4 grid whose downbeats are the beats `mark` picks, by beat number. */
const marked = (bpm: number, mark: (beat: number, beats: number) => boolean) => {
  const g = framed(bpm);
  return { ...g, downbeatsMs: g.beatsMs.filter((_, i) => mark(i, g.beatsMs.length)) };
};

test('the tempo match reads eight bars through extra marks in the middle of a bar', () => {
  const clean = matched(framed(120), framed(122));
  assert.ok(clean?.incomingGrid);
  // Bars two to four of the intro, and three of the last eight, marked twice.
  const out = marked(120, (i, n) => i % 4 === 0 || (i % 4 === 2 && i > n - 24 && i < n - 10));
  const inn = marked(122, i => i % 4 === 0 || (i % 4 === 2 && i > 4 && i < 16));
  const plan = matched(out, inn);
  assert.ok(plan);
  assert.deepEqual(plan.incoming, clean.incoming);
  assert.deepEqual(plan.outgoing, clean.outgoing);
  assert.deepEqual(plan.stretch, clean.stretch);
  // The verifier is told the bars, never the extra marks.
  assert.deepEqual(plan.incomingGrid, clean.incomingGrid);
  assert.equal(plan.incomingGrid?.bars_sec.length, 9);
  assert.equal(plan.incomingGrid?.beats_per_bar, 4);
});

test('the tempo match allows one unmarked bar line in eight, and no more', () => {
  const inn = framed(122);
  const lastLine = Math.floor((framed(120).beatsMs.length - 1) / 4) * 4;
  // The marks sit half a bar off until `bars` before the last line.
  const shifted = (bars: number) => marked(120, i => (i > lastLine - bars * 4 - 2 ? i % 4 === 0 : i % 4 === 2));
  assert.deepEqual(matched(shifted(7), inn)?.outgoing, matched(framed(120), inn)?.outgoing);
  // Shifting every four bars leaves no eight bars to read one way.
  const split = marked(120, i => i % 4 === (Math.floor(i / 16) % 2) * 2);
  assert.equal(matched(split, inn), null);
});

test('the tempo match does not guess where the bar starts when every other beat is marked', () => {
  const halves = marked(120, i => i % 2 === 0);
  assert.equal(matched(halves, framed(122)), null);
  assert.equal(matched(framed(120), marked(122, i => i % 2 === 0)), null);
  // Half the intro, too: a few good bars later in the song do not settle it.
  assert.equal(matched(framed(120), marked(122, i => (i < 120 ? i % 2 === 0 : i % 4 === 0))), null);
});

test('with the tempo match off a plan says nothing about one', () => {
  const plan = planRegularStemBlend(evidence, { ...evidence, id: 'in' }, grid(), grid());
  assert.deepEqual(Object.keys(plan!).sort(), ['incoming', 'outgoing', 'sampleRate', 'style']);
  assert.deepEqual(planRegularStemBlend(evidence, { ...evidence, id: 'in' }, grid(), grid(), null, false), plan);
});

test('a refused pair is told the one thing that stopped it, and an accepted one nothing', () => {
  const why = (out: WholeTrackBeatGrid, inn: WholeTrackBeatGrid, { matched: tempoMatched = true, trim = null as number | null, side = evidence } = {}) => {
    const said: string[] = [];
    const plan = planRegularStemBlend(side, { ...evidence, id: 'in' }, out, inn, trim, tempoMatched, reason => said.push(reason));
    assert.deepEqual(plan, planRegularStemBlend(side, { ...evidence, id: 'in' }, out, inn, trim, tempoMatched));
    assert.equal(said.length, plan ? 0 : 1, said.join(' / '));
    return said[0];
  };
  const steady = framed(120);
  assert.equal(why(steady, steady), undefined);
  assert.equal(why(steady, framed(126.5)), undefined, 'stretched, 5.4% apart still blends');
  assert.match(why(steady, framed(128))!, /too far apart \(120\.0 into 128\.0 BPM, 6\.6% apart, at most 6% allowed\)/);
  // Nothing is stretched with the match off, so its limit stays 3%.
  assert.match(why(grid(500), grid(480), { matched: false })!, /4\.2% apart, at most 3% allowed/);
  assert.match(why(grid(500), grid(600), { matched: false })!, /too far apart \(120\.0 into 100\.0 BPM/);
  assert.match(why(framed(120, { wander: 60 }), steady)!, /no steady beat near the end of the outgoing track/);
  assert.match(why(steady, framed(120, { wander: 60 }))!, /no steady beat near the start of the incoming track/);
  assert.match(why(steady, framed(120, { metre: 3 }))!, /different metres \(4 beats a bar into 3\)/);
  assert.match(why(steady, framed(120, { durationMs: 12_000 }))!, /incoming beat grid holds fewer than eight bars/);
  assert.match(why(steady, steady, { trim: 160 })!, /trimmed inside the blend/);
  assert.match(why(steady, steady, { side: { ...evidence, decodedDurationMs: 0 } })!, /no measured end/);
});

test('the tempos in the log are a grid\'s overall ones, folded to half and double time', () => {
  for (const bpm of [84.2, 97.3, 124, 126.1, 174]) assert.ok(Math.abs(gridBpm(framed(bpm))! - bpm) < .1, `${bpm}`);
  // One missing beat does not drag it.
  assert.ok(Math.abs(gridBpm(stumble(framed(124), 'tail', 2))! - 124) < .1);
  assert.equal(tempoGapText(140, 70.7), '140.0 into 70.7 BPM, 1.0% apart at double time');
  assert.equal(tempoGapText(70, 141.4), '70.0 into 141.4 BPM, 1.0% apart at half time');
  assert.equal(tempoGapText(null, 120), 'unknown into 120.0 BPM');
});
