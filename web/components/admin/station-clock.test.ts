// The top bar's studio clock: station-zone time, the count to the hour and the
// six pips.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockFace, viewerTime, withoutSeconds } from './station-clock';

const t = (iso: string) => Date.parse(iso);

test('it reads the station’s zone, half-hour ones included', () => {
  const f = clockFace(t('2026-12-22T16:48:03Z'), 'Asia/Kolkata', 'en-GB');
  assert.deepEqual([f.hour, f.minute, f.second], [22, 18, 3]);
  assert.equal(f.date, 'Tue 22 Dec');
  assert.equal(f.time, '22:18:03');
  assert.equal(f.day, false);
});

test('midnight is hour 0, and a 12h station still reads its own way', () => {
  assert.equal(clockFace(t('2026-12-22T00:00:30Z'), 'UTC', 'en-GB').hour, 0);
  assert.match(clockFace(t('2026-12-22T16:48:03Z'), 'UTC', 'en-US').time, /^0?4:48:03\sPM$/);
});

test('the pips: five to the hour, the sixth on it, silence otherwise', () => {
  const pip = (iso: string) => clockFace(t(iso), 'UTC', 'en-GB').pip;
  assert.equal(pip('2026-12-22T16:59:54Z'), null);
  assert.equal(pip('2026-12-22T16:59:55Z'), 1);
  assert.equal(pip('2026-12-22T16:59:59Z'), 5);
  assert.equal(pip('2026-12-22T17:00:00Z'), 6);
  assert.equal(pip('2026-12-22T17:00:01Z'), null);
  assert.equal(pip('2026-12-22T16:30:57Z'), null);
});

test('it counts down to the hour, a full 60 when it has just struck', () => {
  assert.equal(clockFace(t('2026-12-22T16:48:03Z'), 'UTC', 'en-GB').toTheHour, 12);
  assert.equal(clockFace(t('2026-12-22T17:00:00Z'), 'UTC', 'en-GB').toTheHour, 60);
});

test('the viewer’s own time shows only when it differs', () => {
  const now = t('2026-12-22T16:48:03Z');
  assert.equal(viewerTime(now, 'Europe/London', 'en-GB', 'UTC'), null);
  assert.equal(viewerTime(now, 'Europe/London', 'en-GB', 'Europe/Paris'), '17:48');
  assert.equal(viewerTime(now, null, 'en-GB', 'Europe/Paris'), null);
});

test('the bar drops the seconds in either convention, and keeps what follows them', () => {
  assert.equal(withoutSeconds('9:41:07 pm'), '9:41 pm');
  assert.equal(withoutSeconds(clockFace(t('2026-12-22T16:48:03Z'), 'UTC', 'en-GB').time), '16:48');
  assert.match(withoutSeconds(clockFace(t('2026-12-22T16:48:03Z'), 'UTC', 'en-US').time), /^0?4:48\sPM$/);
});
