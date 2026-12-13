// The Booth log's lanes, filter and quiet gaps (dash/booth-log.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { boothCounts, boothLane, boothRows, quietGap } from './booth-log';
import type { SessionTurn } from '../../../lib/types';

const turns: SessionTurn[] = [
  { t: '2026-11-19T10:00:00Z', role: 'track', kind: 'play', text: '▶ "A" by B' },
  { t: '2026-11-19T10:00:05Z', role: 'dj', kind: 'pick', text: 'because' },
  { t: '2026-11-19T10:01:00Z', role: 'segment', kind: 'link', text: 'That was A.' },
  { t: '2026-11-19T10:02:00Z', role: 'event', kind: 'operator', text: 'Skipped by the operator' },
  { t: '2026-11-19T10:03:00Z', role: 'event', kind: 'show-boundary', text: 'Late show' },
];

test('a turn is said, played or the DJ\'s working', () => {
  assert.deepEqual(turns.map(boothLane), ['played', 'working', 'said', 'working', 'working']);
  assert.deepEqual(boothCounts(turns), { all: 5, said: 1, played: 1, working: 3 });
});

test('rows come newest first and keep their session index', () => {
  assert.deepEqual(boothRows(turns, 'all').map(r => r.i), [4, 3, 2, 1, 0]);
});

test('a filter keeps its lane, and every show boundary and operator press', () => {
  assert.deepEqual(boothRows(turns, 'said').map(r => r.turn.kind), ['show-boundary', 'operator', 'link']);
  assert.deepEqual(boothRows(turns, 'played').map(r => r.turn.kind), ['show-boundary', 'operator', 'play']);
  assert.deepEqual(boothRows(turns, 'working').map(r => r.turn.kind), ['show-boundary', 'operator', 'pick']);
});

test('only a gap of five minutes or more is named', () => {
  const at = (t: string): SessionTurn => ({ t });
  assert.equal(quietGap(at('2026-11-19T10:04:59Z'), at('2026-11-19T10:00:00Z')), null);
  assert.equal(quietGap(at('2026-11-19T10:07:30Z'), at('2026-11-19T10:00:00Z')), '7 min');
  assert.equal(quietGap(at('2026-11-19T11:05:00Z'), at('2026-11-19T10:00:00Z')), '1 h 05 min');
  assert.equal(quietGap(at('nope'), at('2026-11-19T10:00:00Z')), null);
  assert.equal(quietGap({}, at('2026-11-19T10:00:00Z')), null);
});
