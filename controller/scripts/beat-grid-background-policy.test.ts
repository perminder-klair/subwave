import assert from 'node:assert/strict';
import test from 'node:test';
import { busyVeto, stationVeto, type BackgroundGridStation } from '../src/broadcast/beat-grid-background-policy.js';

const ready: BackgroundGridStation = { enabled: true, paused: false, queued: true, quietOnly: false, pickTimeStems: false };

test('background grids run only when every station gate is open', () => {
  const table: Array<[Partial<BackgroundGridStation>, string | null]> = [
    [{}, null],
    [{ enabled: false }, 'off'],
    [{ paused: true }, 'paused'],
    [{ queued: false }, 'nothing-queued'],
    [{ quietOnly: true }, 'quiet-only'],
    [{ pickTimeStems: true }, 'pick-time-stems'],
    // The opt-in outranks everything: an off station reports off.
    [{ enabled: false, quietOnly: true, pickTimeStems: true }, 'off'],
    [{ quietOnly: true, pickTimeStems: true }, 'quiet-only'],
  ];
  for (const [change, veto] of table) {
    assert.equal(stationVeto({ ...ready, ...change }), veto, JSON.stringify(change));
  }
});

test('a tagging run or a CLI analysis pass holds the worker', () => {
  assert.equal(busyVeto({ taggerRunning: false, bulkPassRunning: false }), null);
  assert.equal(busyVeto({ taggerRunning: true, bulkPassRunning: true }), 'tagger');
  assert.equal(busyVeto({ taggerRunning: false, bulkPassRunning: true }), 'bulk-pass');
});
