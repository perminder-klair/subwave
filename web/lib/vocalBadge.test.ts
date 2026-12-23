// lib/vocalBadge.ts: the vocal verdict is badged both ways, so a vocal track
// no longer looks like one the analysis never measured.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { vocalBadge } from './vocalBadge';

test('an instrumental verdict and a vocal one each get their own badge', () => {
  assert.equal(vocalBadge(true)?.label, 'instrumental');
  assert.equal(vocalBadge(false)?.label, 'vocal');
  assert.equal(vocalBadge(true, { unknown: 'hide' })?.label, 'instrumental');
  assert.equal(vocalBadge(false, { unknown: 'hide' })?.label, 'vocal');
});

test('an unmeasured track is badged only where null means not measured', () => {
  assert.equal(vocalBadge(null, { unknown: 'badge' })?.label, 'not analysed');
  assert.equal(vocalBadge(null, { unknown: 'hide' }), null);
  assert.equal(vocalBadge(null), null);
});

test('a payload without the field shows no badge', () => {
  assert.equal(vocalBadge(undefined, { unknown: 'badge' }), null);
  assert.equal(vocalBadge(undefined), null);
});
