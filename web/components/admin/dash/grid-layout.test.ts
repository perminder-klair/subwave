import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultRows, mergeRows, moveBox, parseLayouts, singleColumnRows, resizeBox, resizeLockedRow, setRowLock } from './grid-layout';

test('defaults keep Sleeve Notes above segments in the right column', () => {
  const rows = defaultRows('desktop', ['voice', 'sleeve-notes', 'segments', 'booth'], [['voice', 'segments'], ['booth']], {
    segments: ['sleeve-notes', 'segments'],
  });
  assert.deepEqual(rows[0], { full: [], left: ['voice'], right: ['sleeve-notes', 'segments'] });
  assert.deepEqual(rows[1]?.full, ['booth']);
});

test('a full-width row can be split and boxes moved between columns', () => {
  const rows = defaultRows('desktop', ['station', 'booth']);
  const split = moveBox(rows, 'booth', { row: 0, slot: 'left' });
  assert.deepEqual(split, [{ full: [], left: ['booth'], right: ['station'] }]);
  const moved = moveBox(split, 'booth', { row: 0, slot: 'right', index: 0 });
  assert.deepEqual(moved[0]?.right, ['booth', 'station']);
  const full = moveBox(moved, 'booth', { row: 1, slot: 'full', insert: true });
  assert.deepEqual(full[1]?.full, ['booth']);
});

test('saved layouts preserve custom boxes and append new ones', () => {
  const saved = [{ full: ['sleeve-notes'], left: [], right: [] }];
  assert.deepEqual(parseLayouts(JSON.stringify({ desktop: saved })).desktop, saved);
  assert.equal(mergeRows(saved, defaultRows('desktop', ['booth'])).length, 2);
  assert.deepEqual(parseLayouts('{'), {});
  assert.deepEqual(parseLayouts(JSON.stringify({ desktop: [{ full: ['a'], left: ['b'], right: [] }] })), {});
});

test('legacy free-form positions migrate to basic columns', () => {
  const legacy = [{ i: 'a', x: 0, y: 0, w: 130, baseH: 30 }, { i: 'b', x: 130, y: 0, w: 90, baseH: 30 }];
  assert.deepEqual(parseLayouts(JSON.stringify({ desktop: legacy })).desktop, [
    { full: [], left: ['a'], right: ['b'] },
  ]);
});

test('locked columns match and individual dividers compensate', () => {
  const rows = [{ full: [], left: ['booth'], right: ['notes', 'segments'] }];
  const measured = { booth: 500, notes: 180, segments: 200 };
  const locked = setRowLock(rows, 0, measured, true);
  assert.equal(locked[0]?.heights?.segments, 304);
  const resized = resizeBox(locked, 0, 'notes', 40, measured);
  assert.equal(resized[0]?.heights?.notes, 220);
  assert.equal(resized[0]?.heights?.segments, 264);
  const taller = resizeLockedRow(resized, 0, 50, measured);
  assert.equal(taller[0]?.heights?.booth, 550);
  assert.equal(taller[0]?.heights?.segments, 314);
  assert.deepEqual(parseLayouts(JSON.stringify({ desktop: taller })).desktop, taller);
  const unlocked = setRowLock(taller, 0, measured, false);
  assert.equal(resizeBox(unlocked, 0, 'notes', 20, measured)[0]?.heights?.segments, 314);
});

test('hidden boxes survive storage without losing their row positions', () => {
  const desktop = [{ full: ['booth'], left: [], right: [] }];
  const saved = parseLayouts(JSON.stringify({ desktop, hidden: ['booth', 'booth', '../bad'] }));
  assert.deepEqual(saved.desktop, desktop);
  assert.deepEqual(saved.hidden, ['booth']);
});

test('custom cards are restored and legacy playhead preferences ignored', () => {
  const customCards = [
    { id: 'custom-one', kind: 'artwork', name: 'Album cover' },
    { id: 'custom-two', kind: 'cartwall', name: 'Live carts' },
  ];
  const saved = parseLayouts(JSON.stringify({
    customCards: [...customCards, customCards[0], { id: 'custom-bad', kind: 'unknown', name: 'Bad' }],
    playhead: 'plain',
  }));
  assert.deepEqual(saved.customCards, customCards);
  assert.equal('playhead' in saved, false);
  const rows = mergeRows([{ full: ['booth'], left: [], right: [] }],
    defaultRows('desktop', ['booth', 'custom-one']));
  assert.deepEqual(rows[1]?.full, ['custom-one']);
});

test('narrow layouts flatten columns and discard sizing without changing desktop rows', () => {
  const rows = [{ full: [], left: ['voice'], right: ['notes', 'segments'], heights: { voice: 500 }, locked: true }];
  assert.deepEqual(singleColumnRows(rows), [
    { full: ['voice'], left: [], right: [] },
    { full: ['notes'], left: [], right: [] },
    { full: ['segments'], left: [], right: [] },
  ]);
  assert.equal(rows[0]?.heights.voice, 500);
});
