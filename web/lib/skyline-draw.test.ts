// The skyline's committed image files must be what lib/skyline-draw.ts draws.
// If this fails after a change to the drawing, run `npm run gen:skyline`.
//
// Run: npm test -- skyline-draw

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SKYLINE_LAYERS, skylineFiles } from './skyline-draw';

test('the same seed draws the same town twice', () => {
  assert.deepEqual(skylineFiles(), skylineFiles());
  assert.notEqual(skylineFiles(1).near, skylineFiles(2).near);
});

test('public/art holds the layers this module draws', () => {
  const files = skylineFiles();
  for (const layer of SKYLINE_LAYERS) {
    const onDisk = readFileSync(path.join(process.cwd(), 'public', 'art', `skyline-${layer}.svg`), 'utf8');
    assert.equal(onDisk, files[layer], `skyline-${layer}.svg is stale: run npm run gen:skyline`);
  }
});

test('the town stays a sensible size to download', () => {
  const total = Object.values(skylineFiles()).reduce((sum, text) => sum + text.length, 0);
  assert.ok(total < 350_000, `skyline layers are ${total} bytes`);
});
