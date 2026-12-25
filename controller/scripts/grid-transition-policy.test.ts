import assert from 'node:assert/strict';
import test from 'node:test';
import { gridSeamDecision, type GridSeamFacts } from '../src/broadcast/grid-transition-policy.js';

const beatsMs = Array.from({ length: 242 }, (_, i) => 250 + i * 500);
const grid = {
  status: 'ready' as const, version: 1 as const, backend: 'beat-this-onnx' as const, model: 'small0' as const,
  modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
  preprocessingVersion: 1 as const, durationMs: 120850,
  source: { sha256: 'd'.repeat(64), bytes: 123, complete: true as const },
  beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
};

// A plain streamed pair seam on a 9 s stamp, the grid's downbeats every 2 s.
const plain: GridSeamFacts = {
  streamed: true, stemBlend: false, showFade: false,
  durationCapSec: null, boundaryCueSec: null,
  cueOutSec: 118.85, cueInSec: 4, crossSec: 9, maxCrossSec: 10,
  washout: false, washoutAuto: false, loop: false,
  successor: {}, nextIntroMs: 9500,
  minPlaySec: { cap: 4, boundary: 30 },
};

function decide(change: Partial<GridSeamFacts>) {
  let reads = 0;
  const { decision } = gridSeamDecision({ ...plain, ...change }, () => {
    reads++;
    return grid;
  });
  return { kind: decision?.transition.kind ?? null, reads, decision };
}

test('a seam the policy excludes never reads the grid', () => {
  const excluded: Array<[string, Partial<GridSeamFacts>]> = [
    ['played from the library mount', { streamed: false }],
    ['a stem blend owns the exit', { stemBlend: true }],
    ['a show fade', { showFade: true }],
    ['a length cap in force', { durationCapSec: 200 }],
    ['no cross stamp', { crossSec: undefined }],
    ['not a pair handoff', { successor: null }],
    ['incoming sweep', { successor: { sweep: true } }],
    ['incoming dissolve', { successor: { dissolve: true } }],
    ['incoming blend', { successor: { blend: true } }],
    ['an automatic washout, no pair', { washout: true, washoutAuto: true, successor: null }],
    ['a loop under an automatic washout, no pair', { loop: true, washout: true, washoutAuto: true, successor: null }],
    ['a stem blend with a cutoff', { stemBlend: true, durationCapSec: 112.7, cueOutSec: 112.7 }],
    ['streamed off with a boundary cut', { streamed: false, boundaryCueSec: 112.7, cueOutSec: 112.7 }],
  ];
  for (const [name, change] of excluded) {
    const { kind, reads } = decide(change);
    assert.equal(kind, null, name);
    assert.equal(reads, 0, `${name}: no grid read`);
  }
});

test('each qualifying seam takes its gesture, in precedence order', () => {
  const table: Array<[string, Partial<GridSeamFacts>, string | null]> = [
    ['plain pair', {}, 'cross'],
    ['plain pair whose intro is too short to cover the cross', { nextIntroMs: 8500 }, null],
    ['washout outranks loop', { washout: true, loop: true }, 'washout'],
    ['washout without a pair', { washout: true, successor: null }, 'washout'],
    ['loop outranks an incoming chop', { loop: true, successor: { chop: true } }, 'loop'],
    ['loop without a pair', { loop: true, successor: null }, 'loop'],
    ['incoming chop', { successor: { chop: true } }, 'chop'],
    ['an incoming sweep still lets the outgoing loop', { loop: true, successor: { sweep: true } }, 'loop'],
    ['an automatic washout leaves the plain pair', { washout: true, washoutAuto: true }, 'cross'],
  ];
  for (const [name, change, expected] of table) assert.equal(decide(change).kind, expected, name);
});

test('a cutoff outranks every gesture and keeps its baseline', () => {
  const cap = decide({ durationCapSec: 112.7, cueOutSec: 112.7, washout: true });
  assert.equal(cap.kind, 'exit');
  assert.equal(cap.decision?.baselineSec, 112.7);
  assert.ok(cap.decision?.transition.kind === 'exit' && cap.decision.transition.seconds < 112.7);
  const boundary = decide({ boundaryCueSec: 112.7, cueOutSec: 112.7, showFade: true });
  assert.equal(boundary.kind, 'exit', 'a show fade still ends on a downbeat');
  // The boundary's own minimum play, not the station's.
  assert.equal(decide({ boundaryCueSec: 20.3, cueOutSec: 20.3, minPlaySec: { cap: 4, boundary: 30 } }).kind, null);
  assert.equal(decide({ durationCapSec: 20.3, cueOutSec: 20.3, minPlaySec: { cap: 4, boundary: 30 } }).kind, 'exit');
  // A cue the item ends on for another reason (the silence trim) is no cutoff.
  assert.equal(decide({ durationCapSec: 112.7, cueOutSec: 110 }).kind, null);
  // A cutoff the grid cannot support proposes nothing else.
  assert.equal(decide({ durationCapSec: 4, cueOutSec: 4, minPlaySec: { cap: 4, boundary: 30 } }).kind, null);
});

test('a cross or loop shorter than the stamp names the overlap the forecast reads', () => {
  const cross = decide({}).decision;
  assert.ok(cross?.transition.kind === 'cross');
  assert.equal(cross.exitOverlapSec, cross.transition.seconds);
  assert.ok(cross.transition.seconds < 9);
  const loop = decide({ loop: true }).decision;
  assert.equal(loop?.exitOverlapSec, loop?.transition.seconds);
  assert.equal(decide({ washout: true }).decision?.exitOverlapSec, undefined, 'a washout keeps its overlap');
  assert.equal(decide({ successor: { chop: true } }).decision?.exitOverlapSec, undefined, 'a chop keeps its overlap');
  assert.equal(decide({ durationCapSec: 112.7, cueOutSec: 112.7 }).decision?.exitOverlapSec, undefined);
});

test('no grid, no proposal', () => {
  assert.equal(gridSeamDecision(plain, () => null).decision, null);
});

test('a refused seam names the rule that refused it, for the drain log', () => {
  const refusal = (change: Partial<GridSeamFacts>, read: () => typeof grid | null = () => grid) =>
    gridSeamDecision({ ...plain, ...change }, read).refusal;
  assert.equal(refusal({}), null);
  assert.equal(refusal({ streamed: false }), 'library-mount');
  assert.equal(refusal({ stemBlend: true }), 'stem-blend');
  // A DJ Hot Mix stamp on the item: the planner timed that seam on its own.
  assert.equal(refusal({ hotMix: true }), 'hot-mix');
  assert.equal(refusal({ hotMix: false }), null);
  assert.equal(refusal({ crossSec: undefined }), 'no-cross-stamp');
  assert.equal(refusal({ showFade: true }), 'show-fade');
  assert.equal(refusal({ durationCapSec: 200 }), 'length-cap');
  assert.equal(refusal({ successor: null }), 'no-pair');
  assert.equal(refusal({ successor: { sweep: true } }), 'incoming-gesture');
  assert.equal(refusal({}, () => null), 'no-grid');
  assert.equal(refusal({ nextIntroMs: 8500 }), 'grid-timing');
});
