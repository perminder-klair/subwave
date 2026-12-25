// When each part of the day starts (`settings.periodStarts`, #2410). Only the
// starts are stored: a period runs until the next one begins, so the eight cover
// the day whatever the operator picks. The defaults are the hours that used to
// be fixed in context.ts, minute for minute.
// Run: npm test -- period-starts

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizePeriodStarts,
  periodAt,
  periodStartsSchema,
  SETTINGS_MOOD_PERIODS,
  SETTINGS_PERIOD_START_DEFAULTS,
  type SettingsPeriodStarts,
} from '../src/schemas/settings.js';
import { coldLoadSettings } from './test-utils/settings.js';
import { setStationTimezone } from '../src/time.js';
import { energyForDaypart, getTimeContext } from '../src/context.js';
import * as settings from '../src/settings.js';

const DEFAULTS = SETTINGS_PERIOD_START_DEFAULTS;
const at = (starts: SettingsPeriodStarts, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return periodAt(starts, h! * 60 + m!);
};
const utc = (hhmm: string) => new Date(`2026-10-07T${hhmm}:00Z`);

// The table context.ts carried before the hours were a setting.
function fixedPeriod(h: number): string {
  if (h >= 5 && h < 9) return 'early-morning';
  if (h >= 9 && h < 12) return 'morning';
  if (h >= 12 && h < 14) return 'midday';
  if (h >= 14 && h < 17) return 'afternoon';
  if (h >= 17 && h < 19) return 'drive-time';
  if (h >= 19 && h < 22) return 'evening';
  return h >= 22 || h < 1 ? 'late-evening' : 'after-hours';
}

test('the defaults are the fixed hours, for every minute of the day', () => {
  for (let m = 0; m < 24 * 60; m++) {
    assert.equal(periodAt(DEFAULTS, m), fixedPeriod(Math.floor(m / 60)), `minute ${m}`);
  }
});

test('a moved start is honoured to the minute, and only its two neighbours change', () => {
  const starts = { ...DEFAULTS, morning: '06:30' };
  assert.equal(at(starts, '06:29'), 'early-morning');
  assert.equal(at(starts, '06:30'), 'morning');
  assert.equal(at(starts, '08:00'), 'morning');
  assert.equal(at(starts, '04:59'), 'after-hours');
  assert.equal(at(starts, '12:00'), 'midday');
});

test('any period may be the one that crosses midnight', () => {
  // After hours starts at 23:30, so it is on before and after midnight.
  const late = { ...DEFAULTS, 'after-hours': '23:30' };
  assert.equal(at(late, '23:29'), 'late-evening');
  assert.equal(at(late, '23:30'), 'after-hours');
  assert.equal(at(late, '00:00'), 'after-hours');
  assert.equal(at(late, '04:59'), 'after-hours');

  // A night-shift station: evening runs through midnight.
  const night = periodStartsSchema.parse({
    'early-morning': '12:00', morning: '15:00', midday: '18:00', afternoon: '20:00',
    'drive-time': '21:30', evening: '23:15', 'late-evening': '03:00', 'after-hours': '08:00',
  });
  assert.equal(at(night, '00:00'), 'evening');
  assert.equal(at(night, '02:59'), 'evening');
  assert.equal(at(night, '03:00'), 'late-evening');
  assert.equal(at(night, '11:59'), 'after-hours');
  assert.equal(at(night, '12:00'), 'early-morning');
});

test('every accepted map gives each period some time', () => {
  // Rotating the defaults a whole day round, 45 minutes at a time, stays in order.
  for (let shift = 0; shift < 24 * 60; shift += 45) {
    const starts = periodStartsSchema.parse(Object.fromEntries(SETTINGS_MOOD_PERIODS.map((p) => {
      const [h, m] = DEFAULTS[p].split(':').map(Number);
      const t = (h! * 60 + m! + shift) % (24 * 60);
      return [p, `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`];
    })));
    const heard = new Set<string>();
    for (let m = 0; m < 24 * 60; m++) heard.add(periodAt(starts, m));
    assert.equal(heard.size, SETTINGS_MOOD_PERIODS.length, `shifted ${shift} minutes`);
  }
});

test('the schema refuses a bad time, a missing one, and starts out of order', () => {
  const issue = (over: object) => {
    const i = periodStartsSchema.safeParse({ ...DEFAULTS, ...over }).error?.issues[0];
    return i && [i.path[0], i.message];
  };
  assert.equal(issue({}), undefined);
  for (const bad of ['24:00', '6:30', '06:60', '', null, undefined, 630]) {
    assert.deepEqual(issue({ morning: bad }), ['morning', 'periodStarts.morning must be a 24-hour time, HH:MM'], String(bad));
  }
  const order = (period: string, before: string) =>
    [period, `periodStarts.${period} must come after ${before} and before the day comes round to early-morning`];
  // Together, behind the one before it, and past the first period again.
  assert.deepEqual(issue({ midday: '09:00' }), order('midday', 'morning'));
  assert.deepEqual(issue({ midday: '08:00' }), order('midday', 'morning'));
  assert.deepEqual(issue({ 'after-hours': '05:00' }), order('after-hours', 'late-evening'));
  assert.deepEqual(issue({ 'after-hours': '05:30' }), order('after-hours', 'late-evening'));
  assert.equal(periodStartsSchema.safeParse([]).error?.issues[0]?.message, 'periodStarts must be an object');
  // Unknown keys are dropped, like the mood map's.
  assert.deepEqual(periodStartsSchema.parse({ ...DEFAULTS, brunch: '10:30' }), DEFAULTS);
});

test('a stored map that is absent or wrong loads as the defaults', () => {
  assert.deepEqual(normalizePeriodStarts(undefined), DEFAULTS);
  assert.deepEqual(normalizePeriodStarts({ morning: '06:30' }), DEFAULTS);
  assert.deepEqual(normalizePeriodStarts({ ...DEFAULTS, midday: '08:00' }), DEFAULTS);
  assert.notEqual(normalizePeriodStarts(undefined), DEFAULTS, 'a copy, never the shared constant');
});

test('the station reads the setting: period, mood, delivery, and a restart', async () => {
  // Stored, not only set: a save applies the station's own zone again.
  await coldLoadSettings({ timezone: 'UTC' });
  setStationTimezone('UTC');
  try {
    // 06:45, after the clock's own small hours and before its commute window, so
    // the delivery is the period's alone.
    assert.equal(getTimeContext(utc('06:45')).period, 'early-morning');
    const gentle = energyForDaypart(utc('06:45'));

    const { saved } = await settings.update({ periodStarts: { ...DEFAULTS, morning: '06:30' } });
    assert.equal(saved.periodStarts.morning, '06:30');
    const now = getTimeContext(utc('06:45'));
    assert.deepEqual(now, {
      period: 'morning', mood: settings.moodScheduleFor('morning'), vibe: 'productive', show: 'morning',
    });
    assert.ok(energyForDaypart(utc('06:45')).speed > gentle.speed, 'the morning pace, not the gentle one');

    await assert.rejects(
      () => settings.update({ periodStarts: { ...DEFAULTS, morning: '13:00' } }),
      /periodStarts\.midday must come after morning/,
    );
    assert.equal(settings.get().periodStarts.morning, '06:30', 'a refused save changes nothing');

    await coldLoadSettings({ timezone: 'UTC', periodStarts: { ...DEFAULTS, morning: '06:30' } });
    assert.equal(getTimeContext(utc('06:30')).period, 'morning');
    assert.equal(getTimeContext(utc('06:29')).period, 'early-morning');
  } finally {
    setStationTimezone('');
  }
});
