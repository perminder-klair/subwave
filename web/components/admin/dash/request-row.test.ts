// What a Dash Requests row shows (request-row.ts).
//
// Run: npm test -- request-row

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtRequestWhen, fmtTook, requestHow } from './request-row';

test('the route shows once when the choice repeats it', () => {
  assert.deepEqual(requestHow('agent', 'agent'), { route: 'DJ agent', detail: null });
  assert.deepEqual(requestHow('chat', 'chat'), { route: 'chat', detail: null });
  assert.deepEqual(requestHow('more-like-this', 'more-like-this'), { route: 'more like this', detail: null });
});

test('the choice shows when it adds something, without the route repeated', () => {
  assert.deepEqual(requestHow('cascade', 'artist-sort'), { route: 'rules', detail: 'artist-sort' });
  assert.deepEqual(requestHow('cascade', 'library-mood:calm'), { route: 'rules', detail: 'library-mood:calm' });
  assert.deepEqual(requestHow('agent', 'agent:off-topic'), { route: 'DJ agent', detail: 'off-topic' });
  assert.deepEqual(requestHow('more-like-this', 'more-like-this:similar'), { route: 'more like this', detail: 'similar' });
  assert.deepEqual(requestHow('chat', 'agent-chat'), { route: 'chat', detail: 'answered by the agent' });
});

test('an unknown route reads as written, and a lone choice stands in for it', () => {
  assert.deepEqual(requestHow('new-route', 'x'), { route: 'new-route', detail: 'x' });
  assert.deepEqual(requestHow(null, 'search'), { route: 'search', detail: null });
  assert.deepEqual(requestHow(null, null), { route: null, detail: null });
});

test('the time taken reads in ms, seconds or minutes', () => {
  assert.equal(fmtTook(640), '640 ms');
  assert.equal(fmtTook(34942), '34.9 s');
  assert.equal(fmtTook(137413), '2 min 17 s');
  assert.equal(fmtTook(null), null);
  assert.equal(fmtTook(-1), null);
});

test('the date and time follow the station zone', () => {
  assert.equal(fmtRequestWhen('2026-11-19T06:30:17.226Z', 'Europe/Athens', 'en-GB'), 'Thu 19 Nov · 08:30');
  assert.equal(fmtRequestWhen('2026-11-19T23:30:00Z', 'Europe/Athens', 'en-GB'), 'Fri 20 Nov · 01:30');
  assert.equal(fmtRequestWhen(null), '');
  assert.equal(fmtRequestWhen('not a date'), '');
});

// ─── The request line's sums and grouping ───────────────────────────────────
import { filterRequests, groupByDay, requestDayLabel, requestTally } from './request-row';

const line = [
  { t: '2026-11-19T20:00:00Z', status: 'resolved', ms: 3000 },
  { t: '2026-11-19T08:00:00Z', status: 'failed', ms: 1000 },
  { t: '2026-11-18T23:30:00Z', status: 'resolved', ms: null },
  { t: '2026-11-10T12:00:00Z', status: 'resolved', ms: 9000 },
];

test('the tally counts answered and missed, and takes the middle answer time', () => {
  assert.deepEqual(requestTally(line), { total: 4, answered: 3, missed: 1, medianMs: 3000 });
  assert.deepEqual(requestTally(line.slice(0, 2)), { total: 2, answered: 1, missed: 1, medianMs: 2000 });
  assert.deepEqual(requestTally([]), { total: 0, answered: 0, missed: 0, medianMs: null });
});

test('the filter splits on whether the request was answered', () => {
  assert.equal(filterRequests(line, 'all').length, 4);
  assert.equal(filterRequests(line, 'answered').length, 3);
  assert.deepEqual(filterRequests(line, 'missed').map(r => r.status), ['failed']);
});

test('days are named on the station\'s calendar', () => {
  const now = Date.parse('2026-11-19T21:00:00Z');
  assert.equal(requestDayLabel('2026-11-19T20:00:00Z', now, 'UTC'), 'Today');
  assert.equal(requestDayLabel('2026-11-18T23:30:00Z', now, 'UTC'), 'Yesterday');
  // 23:30 UTC on the 18th is already the 19th in Kolkata.
  assert.equal(requestDayLabel('2026-11-18T23:30:00Z', now, 'Asia/Kolkata'), 'Yesterday');
  assert.equal(requestDayLabel('2026-11-18T23:30:00Z', Date.parse('2026-11-19T10:00:00Z'), 'Asia/Kolkata'), 'Today');
  assert.equal(requestDayLabel('2026-11-10T12:00:00Z', now, 'UTC'), 'Tue 10 Nov');
  assert.equal(requestDayLabel(undefined, now, 'UTC'), 'Undated');
});

test('consecutive requests gather under their day, in the order given', () => {
  const now = Date.parse('2026-11-19T21:00:00Z');
  assert.deepEqual(
    groupByDay(line, now, 'UTC').map(g => [g.label, g.rows.length]),
    [['Today', 2], ['Yesterday', 1], ['Tue 10 Nov', 1]],
  );
});
