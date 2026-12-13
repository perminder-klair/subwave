// ANALYZE_WHOLE_FILE is on by default: every analysis run also measures the
// whole-file facets (loudness v2 with its curve, and edges) for the tracks that
// need them, so a station gets waveform bars and whole-file trims without an
// opt-in. `ANALYZE_WHOLE_FILE=0` (or false/no/off) turns it off.
//
// Run: `npm test -- whole-file-default`.
import test from 'node:test';
import assert from 'node:assert/strict';

delete process.env.ANALYZE_WHOLE_FILE;
const { config } = await import('../src/config.js');
const { envBool } = await import('../src/util/env.js');

test('unset, the whole-file lane is on', () => {
  assert.equal(config.analyzer.wholeFile, true);
});

test('an off word turns it off, and a malformed value keeps the default', () => {
  for (const v of ['0', 'false', 'no', 'off']) {
    process.env.ANALYZE_WHOLE_FILE = v;
    assert.equal(envBool('ANALYZE_WHOLE_FILE', true), false, v);
  }
  process.env.ANALYZE_WHOLE_FILE = 'maybe';
  assert.equal(envBool('ANALYZE_WHOLE_FILE', true), true);
  delete process.env.ANALYZE_WHOLE_FILE;
});
