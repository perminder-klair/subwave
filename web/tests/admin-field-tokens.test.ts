// The admin inputs' fill and outline are optional theme tokens. Unset must keep
// the default mix, so every rule that sets them carries it as a var() fallback,
// and nothing in the stylesheet gives the tokens a value of their own.
//
// Run: `npm test -- admin-field-tokens`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyGeneratedTokens } from '../lib/theme';
import { THEME_TOKENS } from '../lib/theme-tokens.generated';

const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const values = (prop: string) => [...css.matchAll(new RegExp(`(?<![\\w-])${prop}:\\s*([^;]+);`, 'g'))].map((m) => m[1]);

test('the admin fill and outline read their token, then the default mix', () => {
  assert.deepEqual(values('--color-field'), [
    'var(--field)',
    'var(--field-admin, color-mix(in oklab, var(--surface) 35%, #fff))',
    'var(--field-admin, color-mix(in oklab, var(--bg) 82%, #000))',
    'var(--field-admin, color-mix(in oklab, var(--bg) 82%, #000))',
  ]);
  assert.deepEqual(values('--color-input'), [
    'var(--input)',
    'var(--input-admin, color-mix(in oklab, var(--ink) 64%, var(--bg)))',
  ]);
});

test('no rule sets an optional token, or its fallback would never apply', () => {
  const optional = THEME_TOKENS.filter((t) => t.optional).map((t) => t.key);
  assert.deepEqual(optional, ['--field-admin', '--input-admin']);
  for (const key of optional) assert.deepEqual(values(key), [], key);
});

test('a generated palette drops the overrides chosen for the old one, and keeps the fonts', () => {
  const draft = { '--bg': '#111111', '--surface': '#222222', '--field-admin': '#000000', '--input-admin': '#333333', '--mono-font': 'jetbrains' };
  assert.deepEqual(applyGeneratedTokens(draft, { '--bg': '#ffffff' }), {
    '--bg': '#ffffff', '--surface': '#222222', '--mono-font': 'jetbrains',
  });
});
