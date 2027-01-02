// The Stem Blend render spec (#2638): shapes are data, validated once in
// schemas/stem-blend-spec.ts and handed to the worker, which refuses a spec it
// does not know rather than guessing.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STEM_BLEND_BARS, STEM_BLEND_BASE_STYLES, STEM_BLEND_NEW_SHAPES, STEM_BLEND_STEMS, STEM_BLEND_STYLES,
  builtinStemBlendSpec, parseStemBlendSpec, stemBlendSpecSchema,
} from '../src/schemas/stem-blend-spec.js';

test('every built-in shape is a valid spec at the current version', () => {
  assert.deepEqual([...STEM_BLEND_STYLES], [...STEM_BLEND_BASE_STYLES, ...STEM_BLEND_NEW_SHAPES]);
  for (const style of STEM_BLEND_STYLES) {
    const spec = builtinStemBlendSpec(style);
    assert.equal(stemBlendSpecSchema.safeParse(spec).success, true, style);
    assert.equal(spec.version, 1, style);
    assert.equal(spec.shape, style, style);
    assert.equal(spec.bars, STEM_BLEND_BARS, style);
    for (const side of ['outgoing', 'incoming'] as const) {
      assert.deepEqual(Object.keys(spec[side]).sort(), [...STEM_BLEND_STEMS].sort(), `${style} ${side}`);
    }
  }
});

test('the three original shapes describe exactly the delays they always used', () => {
  const params = (style: 'drums-late' | 'rhythm-late' | 'vocals-late') => {
    const spec = builtinStemBlendSpec(style);
    return STEM_BLEND_STEMS
      .filter(name => spec.incoming[name].curve === 'sin' && spec.incoming[name].from > 0)
      .map(name => [name, spec.incoming[name].from / STEM_BLEND_BARS]);
  };
  assert.deepEqual(params('drums-late'), [['drums', 0.5]]);
  assert.deepEqual(params('rhythm-late'), [['drums', 0.5], ['bass', 0.5]]);
  assert.deepEqual(params('vocals-late'), [['vocals', 0.75]]);
  // Every outgoing stem of the original shapes still fades across the whole clip.
  for (const style of STEM_BLEND_BASE_STYLES) {
    const spec = builtinStemBlendSpec(style);
    for (const name of STEM_BLEND_STEMS) {
      assert.deepEqual(spec.outgoing[name], { from: 0, to: STEM_BLEND_BARS, curve: 'cos' }, `${style} ${name}`);
    }
    assert.equal(spec.loop, undefined);
    assert.equal(spec.filters, undefined);
    assert.equal(spec.vocalHold, undefined);
  }
});

test('a spec it does not know or cannot read is refused, never half-read', () => {
  const valid = builtinStemBlendSpec('held-vocal');
  assert.deepEqual(parseStemBlendSpec(valid), valid);
  assert.equal(parseStemBlendSpec({ ...valid, version: 2 }), null, 'a newer version');
  assert.equal(parseStemBlendSpec({ ...valid, shape: 'invented' }), null, 'an unknown shape');
  assert.equal(parseStemBlendSpec({ ...valid, bars: 4 }), null, 'another bar count');
  assert.equal(parseStemBlendSpec({ ...valid, outgoing: { ...valid.outgoing, drums: { from: 4, to: 4, curve: 'cos' } } }), null, 'an empty envelope');
  assert.equal(parseStemBlendSpec({ ...valid, filters: [{ side: 'outgoing', stems: ['drums'], type: 'bandpass', fromBar: 4, toBar: 8, startHz: 180, endHz: 180 }] }), null);
  assert.equal(parseStemBlendSpec({ ...valid, loop: { side: 'outgoing', stems: ['drums'], sourceBar: 6, fromBar: 6, steps: [{ length: 1, count: 3 }] } }), null, 'a loop past the clip');
  assert.equal(parseStemBlendSpec(null), null);
});

test('each new shape declares its gate in its own spec', () => {
  // The held vocal marks the span the verifier must excuse as a voice carry.
  const held = builtinStemBlendSpec('held-vocal');
  assert.deepEqual(held.vocalHold, { fromBar: 4, toBar: 6 });
  assert.equal(held.incoming.vocals.from, 6, 'the incoming singer arrives after the hold');
  // The drum band split filters the outgoing drums only.
  const split = builtinStemBlendSpec('drum-band-split');
  assert.deepEqual(split.filters?.map(f => [f.side, f.stems, f.fromBar, f.toBar]), [['outgoing', ['drums'], 4, 8]]);
  // The loop tighten repeats the loop bar, then its half, then its quarter.
  const loop = builtinStemBlendSpec('loop-tighten');
  assert.deepEqual(loop.loop?.steps.map(s => s.length), [1, 0.5, 0.25]);
  assert.equal(loop.loop?.fromBar, 6.25);
  // The harmonic sustain holds the outgoing other stem whole.
  const sustain = builtinStemBlendSpec('harmonic-sustain');
  assert.deepEqual(sustain.outgoing.other, { from: 0, to: 8, curve: 'cos' });
  // The filtered exit sweeps the outgoing high-pass on the last bar.
  const exit = builtinStemBlendSpec('filtered-exit');
  assert.equal(exit.filters?.[0]?.startHz, 30);
  assert.equal(exit.filters?.[0]?.endHz, 4000);
});
