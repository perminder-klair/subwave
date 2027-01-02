// Shape choice from the measured pair (#2638). One policy module reads the key
// distance, whether each window is sung and the incoming vocal runway, and
// returns a shape; variety is enforced at the point of choice. Every new shape
// is gated on what it needs, so a held vocal or harmony in the wrong key never
// happens.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseStemBlendShape } from '../src/broadcast/stem-blend-shape-policy.js';
import { STEM_BLEND_BASE_STYLES, STEM_BLEND_NEW_SHAPES } from '../src/schemas/stem-blend-spec.js';

// 120 BPM, 2 s bars, 8-bar windows: outgoing tail 160–176 s, incoming head 0–16 s.
const tail = { startMs: 160_000, endMs: 176_000 };
const head = { startMs: 0, endMs: 16_000 };
const bar = 2000;
const measured = (over: Partial<Parameters<typeof chooseStemBlendShape>[0]> = {}) => ({
  out: { id: 'out', musicalKey: '8A', durationSec: 180 },
  inn: { id: 'in', musicalKey: '8A', durationSec: 180 },
  tail, head, inBarMs: bar,
  outId: 'out', inId: 'in',
  ...over,
});

test('with nothing measured the pair gets one of the three base shapes, and all three still appear', () => {
  const styles = new Set<string>();
  for (let i = 0; i < 64; i++) {
    const { style, spec } = chooseStemBlendShape(measured({
      out: { id: 'out', durationSec: 180 }, inn: { id: 'in', durationSec: 180 },
      outId: 'out', inId: `in-${i}`,
    }));
    styles.add(style);
    assert.equal(spec.shape, style);
    assert.equal((STEM_BLEND_BASE_STYLES as readonly string[]).includes(style), true, style);
  }
  assert.deepEqual([...styles].sort(), [...STEM_BLEND_BASE_STYLES].sort());
});

test('measured facts choose the base shape: a sung tail holds the voice back, a key clash keeps rhythm late', () => {
  // Sung outgoing tail, no incoming voice yet: vocals-late.
  const sungTail = chooseStemBlendShape(measured({
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] } },
  }));
  assert.equal(sungTail.style, 'vocals-late');
  // Keys clash, no voice: rhythm-late (the base shape that delays rhythm and bass).
  const clash = chooseStemBlendShape(measured({
    out: { id: 'out', musicalKey: '8A', durationSec: 180 },
    inn: { id: 'in', musicalKey: '3B', durationSec: 180 },
  }));
  assert.equal(clash.style, 'rhythm-late');
  // Keys agree, instrumental ending and a long instrumental intro: drums-late.
  const instrumental = chooseStemBlendShape(measured({
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [] } },
    inn: { id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [] },
  }));
  assert.equal(instrumental.style, 'drums-late');
});

test('key distance is between the outgoing ending key and the incoming opening key', () => {
  const keys = {
    out: { id: 'out', durationSec: 180, keyRanges: [{ startMs: 160_000, endMs: 176_000, tonic: 'G', mode: 'major' as const }] },
    inn: { id: 'in', durationSec: 180, vocalRanges: [], keyRanges: [{ startMs: 0, endMs: 20_000, tonic: 'E', mode: 'minor' as const }] },
  };
  // G major and E minor are relative keys: compatible, and the incoming intro
  // is instrumental, so the incoming voice is not in the hold.
  const agree = chooseStemBlendShape(measured({ ...keys, enabledShapes: ['held-vocal'],
    out: { ...keys.out, outro: { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] } } }));
  assert.equal(agree.style, 'held-vocal', 'relative/adjacent keys let a held vocal through');
  const clash = chooseStemBlendShape(measured({ ...keys, enabledShapes: ['held-vocal'],
    out: { ...keys.out, outro: { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] } },
    inn: { ...keys.inn, keyRanges: [{ startMs: 0, endMs: 20_000, tonic: 'D', mode: 'minor' }] } }));
  assert.notEqual(clash.style, 'held-vocal', 'a key clash refuses the held vocal');
});

test('held vocal needs keys that agree, a sung outgoing tail and no incoming vocal over the hold', () => {
  const sungTail = { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] };
  const candidate = (over: Record<string, unknown> = {}) => chooseStemBlendShape(measured({
    enabledShapes: ['held-vocal'],
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: sungTail.vocalRanges } },
    inn: { id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [], ...over },
  }));
  assert.equal(candidate().style, 'held-vocal', 'instrumental incoming intro is fine');
  assert.equal(candidate({ vocalRanges: [{ startMs: 0, endMs: 16_000 }] }).style !== 'held-vocal', true,
    'the incoming singer arriving at once refuses the hold');
  const noTail = chooseStemBlendShape(measured({
    enabledShapes: ['held-vocal'],
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [] } },
    inn: { id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [] },
  }));
  assert.notEqual(noTail.style, 'held-vocal', 'an instrumental outgoing ending refuses the hold');
});

test('harmonic sustain needs agreeing keys and a sparse incoming head', () => {
  const base = (pace: { startMs: number; endMs: number; value: number }[]) => chooseStemBlendShape(measured({
    enabledShapes: ['harmonic-sustain'],
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [] } },
    inn: {
      id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [],
      pace: [...pace, { startMs: 20_000, endMs: 180_000, value: 0.8 }],
    },
  }));
  assert.equal(base([{ startMs: 0, endMs: 16_000, value: 0.2 }]).style, 'harmonic-sustain');
  assert.notEqual(base([{ startMs: 0, endMs: 16_000, value: 0.75 }]).style, 'harmonic-sustain',
    'a dense incoming head refuses the sustain');
  const clash = chooseStemBlendShape(measured({
    enabledShapes: ['harmonic-sustain'],
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [] } },
    inn: {
      id: 'in', musicalKey: '3B', durationSec: 180, vocalRanges: [],
      pace: [{ startMs: 0, endMs: 16_000, value: 0.2 }, { startMs: 20_000, endMs: 180_000, value: 0.8 }],
    },
  }));
  assert.notEqual(clash.style, 'harmonic-sustain', 'a key clash refuses the harmony');
});

test('all new shapes are off unless switched on, and announced shapes are only offered when enabled', () => {
  const nothing = measured({
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] } },
    inn: { id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [], pace: [{ startMs: 0, endMs: 16_000, value: 0.1 }] },
  });
  for (let i = 0; i < 8; i++) {
    const chosen = chooseStemBlendShape(nothing);
    assert.equal((STEM_BLEND_BASE_STYLES as readonly string[]).includes(chosen.style), true, chosen.style);
  }
  const all = chooseStemBlendShape({ ...nothing, enabledShapes: [...STEM_BLEND_NEW_SHAPES] });
  assert.equal((STEM_BLEND_NEW_SHAPES as readonly string[]).includes(all.style), true, all.style);
  const ungated = chooseStemBlendShape({ ...nothing, enabledShapes: ['loop-tighten', 'drum-band-split', 'filtered-exit'] });
  assert.equal(['loop-tighten', 'drum-band-split', 'filtered-exit'].includes(ungated.style), true, ungated.style);
});

test('variety: never the same shape three times in a row when another is available', () => {
  const base = measured({
    out: { id: 'out', musicalKey: '8A', durationSec: 180, outro: { vocalRanges: [{ startMs: 160_000, endMs: 176_000 }] } },
    inn: { id: 'in', musicalKey: '8A', durationSec: 180, vocalRanges: [] },
  });
  const first = chooseStemBlendShape(base).style;
  const second = chooseStemBlendShape({ ...base, recentShapes: [first] });
  assert.equal(second.style, first);
  const third = chooseStemBlendShape({ ...base, recentShapes: [first, first] });
  assert.notEqual(third.style, first, 'the third identical shape is avoided');
});
