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

// config.ts reads the env once, at import, so each value gets a fresh copy of
// the module (a distinct specifier is a distinct module instance).
let copy = 0;
async function wholeFileWith(v: string): Promise<boolean> {
  process.env.ANALYZE_WHOLE_FILE = v;
  try {
    const fresh = (await import(`../src/config.js?whole-file-default=${++copy}`)) as typeof import('../src/config.js');
    return fresh.config.analyzer.wholeFile;
  } finally {
    delete process.env.ANALYZE_WHOLE_FILE;
  }
}

test('unset, the whole-file lane is on', () => {
  assert.equal(config.analyzer.wholeFile, true);
});

test('an off word turns it off, an on word keeps it on, and a malformed value keeps the default', async () => {
  for (const v of ['0', 'false', 'no', 'off', 'OFF']) assert.equal(await wholeFileWith(v), false, v);
  for (const v of ['1', 'true', 'yes', 'on']) assert.equal(await wholeFileWith(v), true, v);
  assert.equal(await wholeFileWith('maybe'), true);
});
