// Unit tests for the theme token registry — the single source of truth the
// controller validator and the generated web mirror both read. Run:
// `npm test -- theme-tokens` (auto-discovered by run-tests.ts).
//
// Pins the invariants that keep the registry safe and the mirror honest: every
// token has a known type, colour values reject CSS-breakout payloads, the font
// token only accepts curated ids, grain stays in [0,1], the texture/finish
// tokens only accept their closed sets, and the swatch keys are a subset of the
// token keys.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_TOKENS,
  THEME_TOKEN_KEYS,
  SWATCH_KEYS,
  DISPLAY_FONT_IDS,
  MONO_FONT_IDS,
  TEXTURE_IDS,
  FINISH_IDS,
  tokenType,
  isValidTokenValue,
} from '../src/theme-tokens.js';
import { THEME_COLOR_KEYS } from '../src/llm/internal/prompts/generate.js';

test('every descriptor has a valid type + non-empty label/key', () => {
  for (const t of THEME_TOKENS) {
    assert.ok(t.key.startsWith('--'), `key ${t.key} must start with --`);
    assert.ok(t.label.length > 0, `${t.key} needs a label`);
    assert.ok(['color', 'font', 'grain', 'keyword'].includes(t.type), `${t.key} bad type`);
    if (t.type === 'keyword') assert.ok(t.keywordSet, `${t.key} keyword token needs a keywordSet`);
  }
});

test('THEME_TOKEN_KEYS mirrors descriptor keys, no dupes', () => {
  assert.deepEqual(THEME_TOKEN_KEYS, THEME_TOKENS.map((t) => t.key));
  assert.equal(new Set(THEME_TOKEN_KEYS).size, THEME_TOKEN_KEYS.length);
});

test('the seven legacy tokens still exist (back-compat)', () => {
  for (const k of ['--bg', '--ink', '--muted', '--accent', '--overlay', '--soft-border', '--field']) {
    assert.ok(THEME_TOKEN_KEYS.includes(k), `missing legacy token ${k}`);
  }
});

test('swatch keys are a subset of token keys', () => {
  for (const k of SWATCH_KEYS) assert.ok(THEME_TOKEN_KEYS.includes(k), `swatch ${k} not a token`);
});

test('tokenType resolves known keys and rejects unknown', () => {
  assert.equal(tokenType('--bg'), 'color');
  assert.equal(tokenType('--display-font'), 'font');
  assert.equal(tokenType('--grain'), 'grain');
  assert.equal(tokenType('--texture'), 'keyword');
  assert.equal(tokenType('--finish'), 'keyword');
  assert.equal(tokenType('--nope'), undefined);
});

test('colour tokens accept real values, reject breakout payloads', () => {
  assert.ok(isValidTokenValue('--bg', '#ff4d00'));
  assert.ok(isValidTokenValue('--surface', 'color-mix(in oklab, #fff 90%, #000)'));
  assert.ok(isValidTokenValue('--accent', 'oklch(0.62 0.22 25)'));
  assert.ok(!isValidTokenValue('--bg', 'red; background:url(x)'), 'semicolon must be rejected');
  assert.ok(!isValidTokenValue('--bg', '<script>'), 'angle brackets rejected');
  assert.ok(!isValidTokenValue('--bg', '}'), 'brace rejected');
  assert.ok(!isValidTokenValue('--bg', ''), 'empty rejected');
  assert.ok(!isValidTokenValue('--bg', 'x'.repeat(101)), 'over-long rejected');
});

test('display font token accepts only curated display ids', () => {
  for (const id of DISPLAY_FONT_IDS) assert.ok(isValidTokenValue('--display-font', id), `id ${id}`);
  assert.ok(!isValidTokenValue('--display-font', 'comic-sans'), 'unknown font id rejected');
  assert.ok(!isValidTokenValue('--display-font', 'var(--x), serif'), 'raw font string rejected');
});

test('mono font token accepts only curated mono ids', () => {
  for (const id of MONO_FONT_IDS) assert.ok(isValidTokenValue('--mono-font', id), `mono id ${id}`);
  assert.ok(!isValidTokenValue('--mono-font', 'courier'), 'unknown mono id rejected');
});

test('display + mono font sets validate disjointly', () => {
  assert.ok(!isValidTokenValue('--display-font', 'jetbrains'), 'mono id rejected for display token');
  assert.ok(!isValidTokenValue('--mono-font', 'fraunces'), 'display id rejected for mono token');
});

test('grain token accepts [0,1] numbers only', () => {
  for (const v of ['0', '0.5', '1']) assert.ok(isValidTokenValue('--grain', v), `grain ${v}`);
  for (const v of ['-0.1', '1.1', 'abc', '']) assert.ok(!isValidTokenValue('--grain', v), `grain ${v} rejected`);
});

test('texture + finish tokens accept only their own closed sets', () => {
  for (const id of TEXTURE_IDS) assert.ok(isValidTokenValue('--texture', id), `texture ${id}`);
  for (const id of FINISH_IDS) assert.ok(isValidTokenValue('--finish', id), `finish ${id}`);
  assert.ok(!isValidTokenValue('--texture', 'bloom'), 'finish id rejected for texture token');
  assert.ok(!isValidTokenValue('--finish', 'scanline'), 'texture id rejected for finish token');
  // The web layer copies the value into a data attribute, so nothing outside
  // the set may pass — not even a near miss.
  for (const v of ['', 'none', 'Scanline', 'scanline ', 'url(#x)']) {
    assert.ok(!isValidTokenValue('--texture', v), `texture ${JSON.stringify(v)} rejected`);
    assert.ok(!isValidTokenValue('--finish', v), `finish ${JSON.stringify(v)} rejected`);
  }
});

test('the admin input tokens are optional colours the AI generator is not asked for', () => {
  assert.deepEqual(THEME_TOKENS.filter((t) => t.optional).map((t) => t.key), ['--field-admin', '--input-admin']);
  for (const key of ['--field-admin', '--input-admin']) {
    assert.ok(isValidTokenValue(key, 'rgba(31, 29, 33, 0.6)'));
    assert.ok(!isValidTokenValue(key, 'red; background:url(x)'));
    assert.ok(!THEME_COLOR_KEYS.includes(key), `${key} must stay out of the generator prompt`);
  }
  assert.ok(THEME_COLOR_KEYS.includes('--field'));
});

test('unknown keys never validate', () => {
  assert.ok(!isValidTokenValue('--danger', 'anything'));
});
