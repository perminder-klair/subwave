// Issue #1690: GET /session leads with the outgoing show's tail (meta.carried)
// and a `kind: 'show-boundary'` separator for a while after a hard roll. The
// listener-facing selectors must recognise both, and must not surface the
// outgoing host's words as the incoming host's "thinking" line.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isCarriedTurn,
  isCutTurn,
  isOperatorTurn,
  isShowBoundary,
  isVoiceTurn,
  selectThinkingTurn,
  showBoundaryLabel,
  splitAudibleTurns,
  turnClass,
} from './sessionFeed';
import { boothLines } from '../components/skins/shared';
import type { SessionTurn } from './types';

const boundary: SessionTurn = {
  t: '2026-10-07T20:00:00.000Z',
  role: 'event',
  kind: 'show-boundary',
  text: '22:00 · Midnight Bob’s Minor Incidents',
  meta: {
    boundary: {
      at: '2026-10-07T20:00:00.000Z',
      show: 'Midnight Bob’s Minor Incidents',
      persona: 'Mae',
      fromShow: 'Bob After Dark',
      fromSessionId: 'sess_prev',
    },
  },
};

const carriedVoice: SessionTurn = {
  t: '2026-10-07T19:58:00.000Z', role: 'segment', kind: 'link', text: 'Goodnight from Bob.',
  meta: { carried: true, carriedFrom: 'sess_prev', personaName: 'Bob' },
};

test('the show-boundary separator and carried turns are recognised', () => {
  assert.equal(isShowBoundary(boundary), true);
  assert.equal(isShowBoundary({ role: 'event', kind: 'scenario', text: 'Show begins.' }), false);
  assert.equal(isShowBoundary({ role: 'segment', kind: 'show-boundary', text: 'spoofed' }), false);
  assert.equal(isShowBoundary(null), false);

  assert.equal(isCarriedTurn(carriedVoice), true);
  assert.equal(isCarriedTurn({ ...carriedVoice, meta: { carried: 'yes' } }), false);
  assert.equal(isCarriedTurn({ role: 'segment', text: 'live' }), false);
  // Still a system turn by class: callers opt in to drawing it.
  assert.equal(turnClass(boundary), 'system');
});

test('the separator label uses the client clock for the boundary, else the server text', () => {
  const clock = (at: string) => (at === '2026-10-07T20:00:00.000Z' ? '10:00 pm' : 'wrong');
  assert.equal(showBoundaryLabel(boundary, clock), '10:00 pm · Midnight Bob’s Minor Incidents');
  assert.equal(
    showBoundaryLabel({ ...boundary, meta: { boundary: { at: '2026-10-07T20:00:00.000Z', show: null, persona: 'Mae' } } }, clock),
    '10:00 pm · Mae',
  );
  assert.equal(showBoundaryLabel({ ...boundary, meta: {} }, clock), '22:00 · Midnight Bob’s Minor Incidents');
  assert.equal(showBoundaryLabel({ ...boundary, meta: { boundary: { at: 'garbage' } } }, clock),
    '22:00 · Midnight Bob’s Minor Incidents');
});

test('the thinking line never falls back to the outgoing show', () => {
  const feed: SessionTurn[] = [
    carriedVoice,
    { ...carriedVoice, role: 'dj', kind: 'pick', text: 'Bob picked this.', meta: { carried: true, trackId: 'tr_1' } },
    boundary,
    { t: '2026-10-07T20:00:01.000Z', role: 'event', kind: 'scenario', text: 'Show begins.' },
  ];
  assert.equal(selectThinkingTurn(feed, 'tr_1'), null);

  const live: SessionTurn = { t: '2026-10-07T20:01:00.000Z', role: 'segment', kind: 'link', text: 'Welcome in.' };
  assert.equal(selectThinkingTurn([...feed, live], 'tr_1'), live);
});

test('an operator press is a quiet system line, never the host speaking', () => {
  const skip: SessionTurn = {
    t: '2026-12-02T22:35:08.000Z', role: 'event', kind: 'operator',
    text: 'Skipped by the operator: "Dhan Dhan Kalgidhar Diyan Gallan" by Bhai Harjinder Singh',
    meta: { action: 'skip', airedAt: '2026-12-02T22:35:08.000Z' },
  };
  assert.equal(isOperatorTurn(skip), true);
  assert.equal(turnClass(skip), 'system');
  assert.equal(isVoiceTurn(skip), false);
  assert.equal(selectThinkingTurn([skip]), null, 'never the DJ\'s thinking line');
  assert.deepEqual(boothLines([skip], 10).map(l => [l.kind, l.text]), [['system', skip.text]]);
  // Held like a spoken line until the listener's buffer reaches the cut.
  const at = Date.parse('2026-12-02T22:35:08.000Z');
  assert.equal(splitAudibleTurns([skip], 22_000, at + 1_000).visible.length, 0);
  assert.equal(splitAudibleTurns([skip], 22_000, at + 22_000).visible.length, 1);
  assert.equal(isOperatorTurn(boundary), false);
});

test('only a line stamped cut reads as cut short (#2759)', () => {
  assert.equal(isCutTurn({ role: 'segment', text: 'stopped', meta: { cut: true } }), true);
  assert.equal(isCutTurn({ role: 'segment', text: 'whole', meta: { durationMs: 900 } }), false);
  assert.equal(isCutTurn(null), false);
});
