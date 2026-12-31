// Nothing else shows when a console component polls the station for itself: it
// works, and every open Dash quietly asks the controller for the same thing again.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ADMIN = join(process.cwd(), 'components/admin');
// The provider, and the sign-in screen, which stands outside it.
const ALLOWED = new Set(['AdminStationFeed.tsx', 'AdminSignIn.tsx']);

test('the console polls the station once', () => {
  const callers = readdirSync(ADMIN, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !file.includes('.test.'))
    .filter(file => /\buseStationFeed\(/.test(readFileSync(join(ADMIN, file), 'utf8')));
  assert.deepEqual(callers.filter(file => !ALLOWED.has(file)), []);
  assert.equal(callers.length, ALLOWED.size);
});
