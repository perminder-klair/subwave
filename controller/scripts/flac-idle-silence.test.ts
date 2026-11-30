// The idle gate must not feed pure digital zeros (blank()) into %ogg(%flac):
// FLAC encodes constant zeros as SUBFRAME_CONSTANT (measured ~1.6 kbps, 0
// mid-stream Ogg pages in 5 s), delaying libogg page flushes (~47 s) past
// Icecast's 10 s source-timeout and tearing down /stream.flac while idle.
// Low-level dither (~-86 dB) encodes at ~144 kbps (~3 Ogg pages/s, ~350 ms/page),
// keeping /stream.flac connected and cycling the FLAC burst buffer (paralleling
// #2138 for Opus CBR).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const RADIO_PATH = new URL('../../liquidsoap/radio.liq', import.meta.url);
const RADIO = readFileSync(RADIO_PATH, 'utf8');

function stripComments(source: string): string {
  return source.replace(/#<[\s\S]*?(>#|$)|#[^\n]*/g, ' ');
}

function idleGateRegion(source: string): string {
  const code = stripComments(source);
  const gateIdx = code.indexOf('id="idle_gate"');
  assert.notEqual(gateIdx, -1, 'idle_gate switch must exist in radio.liq');

  // Include the preceding idle_silence binding and the full switch(...) call.
  const switchStart = code.lastIndexOf('switch(', gateIdx);
  assert.notEqual(switchStart, -1, 'idle_gate must be a switch(...)');
  const regionStart = Math.max(0, code.lastIndexOf('\n', Math.max(0, switchStart - 160)));

  let depth = 0;
  let regionEnd = -1;
  for (let i = switchStart + 'switch'.length; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')') {
      depth--;
      if (depth === 0) {
        regionEnd = i + 1;
        break;
      }
    }
  }
  assert.notEqual(regionEnd, -1, 'idle_gate switch(...) must close');
  return code.slice(regionStart, regionEnd);
}

function assertIdleGateUsesDither(source: string): void {
  const block = idleGateRegion(source);

  assert.doesNotMatch(block, /\bblank\s*\(/, 'idle_gate must not feed blank() to Ogg-FLAC');
  const match = block.match(
    /idle_silence\s*=\s*amplify\s*\(\s*id="idle_silence"\s*,\s*override=null\s*,\s*([0-9.eE+-]+)\s*,\s*noise\s*\(\s*\)\s*\)/,
  );
  assert.ok(match, 'idle_silence must be amplify(id="idle_silence", override=null, <gain>, noise())');

  const gain = Number(match[1]);
  assert.ok(Number.isFinite(gain) && gain > 0 && gain <= 0.0001, `dither gain ${gain} must be > 0 and <= -80 dBFS`);
  assert.match(block, /\{\s*idle_mode\s*\(\s*\)\s*\}\s*,\s*idle_silence/, 'idle_gate must route idle_mode() to idle_silence');
}

test('idle_gate uses low-level dither instead of blank() so Ogg-FLAC stays connected while idle', () => {
  assertIdleGateUsesDither(RADIO);
});

test('rejects blank(), zero gain, or audible gain in idle_gate', () => {
  const withBlank = RADIO.replace(
    /idle_silence\s*=[\s\S]*?\[[^\]]+\]/,
    'radio = switch(\n  id="idle_gate",\n  track_sensitive=false,\n  [({idle_mode()}, blank(id="idle_silence")), ({true}, radio)]\n)',
  );
  assert.throws(() => assertIdleGateUsesDither(withBlank), assert.AssertionError);

  const withZeroGain = RADIO.replace('override=null, 0.00005, noise()', 'override=null, 0, noise()');
  assert.throws(() => assertIdleGateUsesDither(withZeroGain), assert.AssertionError);

  const withLoudGain = RADIO.replace('override=null, 0.00005, noise()', 'override=null, 0.01, noise()');
  assert.throws(() => assertIdleGateUsesDither(withLoudGain), assert.AssertionError);
});
