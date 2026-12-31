// Festival start/stop dates (#2112). A festival may carry an end date
// (endMonth + endDay, both or neither): it is then on from month/day through
// the end inclusive, wrapping past New Year, and windowDays does not apply.
// festivalActiveOn (schemas/settings.ts) is the one rule: getFestivalContext
// runs it on the station's date and the admin Festivals panel runs it for its
// "now" badge (web/lib/festivalTiming.ts, tested against the same cases).
// A festival may instead carry a rule (#2443), a weekday of its month or days
// from Easter, and then falls on a different date each year.
// Run: `npm test -- festival-range`

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  festivalActiveOn,
  festivalDateUtc,
  festivalEnd,
  festivalRule,
  festivalRangeDays,
  festivalsSchema,
  SETTINGS_FESTIVAL_RANGE_DAYS_MAX,
  type SettingsFestivalDates,
} from '../src/schemas/settings.js';
import { coldLoadSettings } from './test-utils/settings.js';
import { setStationTimezone } from '../src/time.js';
import { getFestivalContext } from '../src/context.js';

type Case = {
  f: SettingsFestivalDates;
  on: string[];
  off: string[];
};

const parts = (iso: string) => {
  const [year, month, day] = iso.split('-').map(Number);
  return { year: year!, month: month!, day: day! };
};

const CASES: Record<string, Case> = {
  'single day, no window': {
    f: { month: 12, day: 25 },
    on: ['2026-12-25'],
    off: ['2026-12-24', '2026-12-26'],
  },
  'window spans the year boundary': {
    f: { month: 1, day: 1, windowDays: 3 },
    on: ['2026-12-29', '2027-01-01', '2027-01-04'],
    off: ['2026-12-28', '2027-01-05'],
  },
  'Feb 29 single day rolls to Mar 1 in a common year': {
    f: { month: 2, day: 29 },
    on: ['2028-02-29', '2027-03-01'],
    off: ['2027-02-28', '2028-03-01'],
  },
  'range within a year, both ends included': {
    f: { month: 11, day: 1, endMonth: 11, endDay: 10, windowDays: 3 },
    on: ['2026-11-01', '2026-11-05', '2026-11-10'],
    // windowDays does not stretch a range
    off: ['2026-10-31', '2026-10-29', '2026-11-11', '2026-11-13'],
  },
  'range wrapping past New Year': {
    f: { month: 11, day: 28, endMonth: 1, endDay: 2 },
    on: ['2026-11-28', '2026-12-25', '2026-12-31', '2027-01-01', '2027-01-02'],
    off: ['2026-11-27', '2027-01-03', '2026-06-15'],
  },
  'range starting Feb 29 begins Mar 1 in a common year': {
    f: { month: 2, day: 29, endMonth: 3, endDay: 5 },
    on: ['2028-02-29', '2027-03-01', '2027-03-05'],
    off: ['2027-02-28', '2027-03-06'],
  },
  'range ending Feb 29 ends Feb 28 in a common year': {
    f: { month: 2, day: 20, endMonth: 2, endDay: 29 },
    on: ['2027-02-20', '2027-02-28', '2028-02-29'],
    off: ['2027-03-01', '2028-03-01', '2027-02-19'],
  },
  'start equal to end is one day': {
    f: { month: 7, day: 4, endMonth: 7, endDay: 4, windowDays: 2 },
    on: ['2026-07-04'],
    off: ['2026-07-03', '2026-07-05'],
  },
  'a one-day Feb 29 range rolls to Mar 1 in a common year, like a single day': {
    f: { month: 2, day: 29, endMonth: 2, endDay: 29, windowDays: 2 },
    on: ['2028-02-29', '2027-03-01'],
    off: ['2027-02-28', '2027-03-02', '2028-02-28', '2028-03-01'],
  },
  'half-set end reads as a single day with its window': {
    f: { month: 12, day: 25, windowDays: 1, endMonth: 1 },
    on: ['2026-12-24', '2026-12-26'],
    off: ['2026-12-27', '2027-01-01'],
  },
  'malformed end reads as a single day': {
    f: { month: 12, day: 25, endMonth: 13, endDay: 1 },
    on: ['2026-12-25'],
    off: ['2026-12-26', '2027-01-01'],
  },
  'over-long end reads as a single day': {
    f: { month: 1, day: 1, endMonth: 6, endDay: 30 },
    on: ['2026-01-01'],
    off: ['2026-01-02', '2026-03-15'],
  },
  'fourth Thursday of November (US Thanksgiving)': {
    f: { month: 11, day: 22, week: 4, weekday: 4 },
    on: ['2026-11-26', '2027-11-25', '2029-11-22', '2030-11-28'],
    off: ['2026-11-22', '2026-11-19', '2026-11-25', '2026-11-27', '2027-11-26'],
  },
  'last Monday of May, with a window': {
    f: { month: 5, day: 25, week: -1, weekday: 1, windowDays: 1 },
    on: ['2026-05-24', '2026-05-25', '2026-05-26', '2027-05-31', '2027-06-01'],
    off: ['2026-05-23', '2026-05-27', '2027-05-25', '2027-05-29'],
  },
  'a weekday the month starts on is its first': {
    f: { month: 2, day: 1, week: 1, weekday: 0 },
    on: ['2026-02-01', '2027-02-07'],
    off: ['2026-02-08', '2027-02-01'],
  },
  'last Tuesday of February in a leap year': {
    f: { month: 2, day: 23, week: -1, weekday: 2 },
    on: ['2028-02-29', '2027-02-23'],
    off: ['2028-02-22', '2027-03-02'],
  },
  'Easter Sunday': {
    f: { month: 4, day: 8, easterOffset: 0 },
    on: ['2024-03-31', '2026-04-05', '2027-03-28', '2038-04-25'],
    off: ['2026-04-08', '2026-04-04', '2027-04-05'],
  },
  'Good Friday, with a window': {
    f: { month: 4, day: 6, easterOffset: -2, windowDays: 1 },
    on: ['2026-04-02', '2026-04-03', '2026-04-04', '2027-03-26'],
    off: ['2026-04-05', '2026-04-01', '2027-04-03'],
  },
  'a January weekday whose window opens in December': {
    f: { month: 1, day: 1, week: 1, weekday: 5, windowDays: 3 },
    on: ['2026-12-29', '2027-01-01', '2027-01-04'],
    off: ['2026-12-28', '2027-01-05'],
  },
  'an end date on a festival with a rule is ignored': {
    f: { month: 11, day: 22, week: 4, weekday: 4, endMonth: 12, endDay: 1 },
    on: ['2026-11-26'],
    off: ['2026-11-27', '2026-12-01'],
  },
  'a half-set or malformed rule reads as a fixed date': {
    f: { month: 11, day: 26, week: 5, weekday: 4 },
    on: ['2026-11-26', '2027-11-26'],
    off: ['2027-11-25'],
  },
};

test('festivalActiveOn: every case in the shared table', () => {
  for (const [name, c] of Object.entries(CASES)) {
    for (const d of c.on) assert.equal(festivalActiveOn(c.f, parts(d)), true, `${name}: on ${d}`);
    for (const d of c.off) assert.equal(festivalActiveOn(c.f, parts(d)), false, `${name}: off ${d}`);
  }
});

test('festivalRangeDays counts both ends and wraps, on a 366-day calendar', () => {
  assert.equal(festivalRangeDays(12, 25, 12, 25), 1);
  assert.equal(festivalRangeDays(11, 28, 1, 2), 36);
  assert.equal(festivalRangeDays(12, 31, 1, 1), 2);
  assert.equal(festivalRangeDays(2, 1, 3, 1), 30); // Feb 29 counted
  assert.equal(festivalRangeDays(1, 1, 3, 1), SETTINGS_FESTIVAL_RANGE_DAYS_MAX + 1);
  assert.equal(festivalRangeDays(1, 1, 2, 29), SETTINGS_FESTIVAL_RANGE_DAYS_MAX);
});

test('festivalEnd: both or neither, valid, within the cap', () => {
  assert.deepEqual(festivalEnd({ month: 11, day: 28, endMonth: 1, endDay: 2 }), { month: 1, day: 2 });
  assert.equal(festivalEnd({ month: 11, day: 28 }), null);
  assert.equal(festivalEnd({ month: 11, day: 28, endMonth: 1 }), null);
  assert.equal(festivalEnd({ month: 11, day: 28, endDay: 2 }), null);
  assert.equal(festivalEnd({ month: 11, day: 28, endMonth: 1, endDay: null }), null);
  assert.equal(festivalEnd({ month: 11, day: 28, endMonth: 2, endDay: 30 }), null);
  assert.equal(festivalEnd({ month: 11, day: 28, endMonth: 'x', endDay: 2 }), null);
  assert.equal(festivalEnd({ month: 1, day: 1, endMonth: 3, endDay: 1 }), null);
});

test('festivalsSchema accepts an end date and refuses a half-set, bad or over-long one', () => {
  const strict = festivalsSchema({ moodNames: ['chill'] });
  const base = { name: 'Xmas', month: 11, day: 28, mood: 'chill' };

  const ranged = strict.parse([{ ...base, endMonth: 1, endDay: 2 }])[0]!;
  assert.equal(ranged.endMonth, 1);
  assert.equal(ranged.endDay, 2);

  // A single-day festival saves exactly the keys it always has.
  const single = strict.parse([{ ...base, endMonth: null, endDay: undefined }])[0]!;
  assert.deepEqual(Object.keys(single).sort(), [
    'day', 'description', 'month', 'mood', 'name', 'windowDays',
  ]);

  const msg = (f: object) => strict.safeParse([f]).error?.issues[0];
  assert.equal(msg({ ...base, endMonth: 1 })?.message, 'festivals[0] needs both endMonth and endDay, or neither');
  assert.deepEqual(msg({ ...base, endMonth: 1 })?.path, [0, 'endDay']);
  assert.deepEqual(msg({ ...base, endDay: 2 })?.path, [0, 'endMonth']);
  assert.equal(msg({ ...base, endMonth: 13, endDay: 1 })?.message, 'festivals[0].endMonth must be an integer 1-12');
  assert.equal(msg({ ...base, endMonth: 2, endDay: 30 })?.message, 'festivals[0].endDay must be an integer 1-29 for month 2');
  assert.equal(
    msg({ ...base, month: 1, day: 1, endMonth: 3, endDay: 1 })?.message,
    `festivals[0] may run at most ${SETTINGS_FESTIVAL_RANGE_DAYS_MAX} days, start and end included`,
  );
  // Exactly the cap is fine, wrapping or not.
  assert.equal(strict.safeParse([{ ...base, month: 1, day: 1, endMonth: 2, endDay: 29 }]).success, true);
  assert.equal(strict.safeParse([{ ...base, month: 12, day: 1, endMonth: 1, endDay: 29 }]).success, true);
  assert.equal(strict.safeParse([{ ...base, month: 12, day: 1, endMonth: 1, endDay: 30 }]).success, false);
});

test('Easter falls on its published date, and the holidays around it follow', () => {
  const iso = (easterOffset: number, year: number) =>
    new Date(festivalDateUtc({ month: 4, day: 8, easterOffset }, year)).toISOString().slice(0, 10);
  // The earliest and latest Easters of the calendar, and ones around the
  // centuries, where the lunar correction changes.
  assert.deepEqual(
    [1818, 1899, 1900, 1943, 1999, 2000, 2025, 2100, 2199, 2200, 2285].map(y => iso(0, y)),
    ['1818-03-22', '1899-04-02', '1900-04-15', '1943-04-25', '1999-04-04', '2000-04-23',
      '2025-04-20', '2100-03-28', '2199-04-14', '2200-04-06', '2285-03-22'],
  );
  assert.equal(iso(-47, 2026), '2026-02-17'); // Shrove Tuesday
  assert.equal(iso(1, 2026), '2026-04-06'); // Easter Monday
  assert.equal(iso(39, 2026), '2026-05-14'); // Ascension Day
  assert.equal(iso(49, 2026), '2026-05-24'); // Pentecost
});

test('festivalRule: whole, in range, or absent', () => {
  assert.deepEqual(festivalRule({ month: 11, week: 4, weekday: 4 }), { kind: 'weekday', month: 11, week: 4, weekday: 4 });
  assert.deepEqual(festivalRule({ month: 5, week: -1, weekday: 0 }), { kind: 'weekday', month: 5, week: -1, weekday: 0 });
  assert.deepEqual(festivalRule({ easterOffset: -2 }), { kind: 'easter', offset: -2 });
  for (const f of [
    {}, { month: 11, week: 4 }, { month: 11, weekday: 4 }, { month: 13, week: 1, weekday: 1 },
    { month: 11, week: 0, weekday: 4 }, { month: 11, week: 5, weekday: 4 }, { month: 11, week: 1, weekday: 7 },
    { easterOffset: 71 }, { easterOffset: 1.5 }, { easterOffset: 'soon' }, { easterOffset: NaN },
  ]) assert.equal(festivalRule(f), null, JSON.stringify(f));
});

test('festivalsSchema accepts a rule and saves it with a valid nominal date', () => {
  const strict = festivalsSchema({ moodNames: ['chill'] });
  const base = { name: 'Moves', mood: 'chill' };
  const save = (f: object) => strict.parse([{ ...base, ...f }])[0]!;
  const dates = (f: object) => { const { month, day, week, weekday, easterOffset } = save(f); return { month, day, week, weekday, easterOffset }; };

  assert.deepEqual(dates({ month: 11, day: 3, week: 4, weekday: 4 }), { month: 11, day: 22, week: 4, weekday: 4, easterOffset: undefined });
  assert.deepEqual(dates({ month: 5, week: -1, weekday: 1 }), { month: 5, day: 25, week: -1, weekday: 1, easterOffset: undefined });
  assert.deepEqual(dates({ easterOffset: -2 }), { month: 4, day: 6, week: undefined, weekday: undefined, easterOffset: -2 });
  assert.equal('week' in save({ easterOffset: -2 }), false);
  // A version without rules reads month and day alone, so they must stand up there.
  for (const easterOffset of [-70, -47, 0, 70]) {
    const { month, day } = save({ easterOffset });
    assert.equal(strict.safeParse([{ ...base, month, day }]).success, true, String(easterOffset));
  }
  // Saving what was saved changes nothing.
  const once = save({ month: 2, week: -1, weekday: 2, windowDays: 1 });
  assert.deepEqual(strict.parse([once])[0], once);

  const issue = (f: object) => {
    const i = strict.safeParse([{ ...base, month: 11, day: 1, ...f }]).error?.issues[0];
    return i && [i.message, i.path[1]];
  };
  assert.deepEqual(issue({ week: 4 }), ['festivals[0] needs both week and weekday, or neither', 'weekday']);
  assert.deepEqual(issue({ weekday: 4 }), ['festivals[0] needs both week and weekday, or neither', 'week']);
  assert.deepEqual(issue({ week: 5, weekday: 4 }), ['festivals[0].week must be 1-4, or -1 for the last', 'week']);
  assert.deepEqual(issue({ week: 1, weekday: 7 }), ['festivals[0].weekday must be an integer 0-6, Sunday to Saturday', 'weekday']);
  assert.deepEqual(issue({ month: 0, week: 1, weekday: 1 }), ['festivals[0].month must be an integer 1-12', 'month']);
  assert.deepEqual(issue({ easterOffset: 71 }), ['festivals[0].easterOffset must be an integer from -70 to 70', 'easterOffset']);
  assert.deepEqual(issue({ easterOffset: 0, week: 1, weekday: 1 }), ['festivals[0] takes week and weekday, or easterOffset, not both', 'easterOffset']);
  assert.deepEqual(issue({ easterOffset: 0, endMonth: 12, endDay: 1 }), ["festivals[0] moves every year, so it can't have an end date", 'endMonth']);
});

test('a rule reaches the station through settings.json', async () => {
  await coldLoadSettings({
    festivals: [
      { name: 'Thanksgiving', month: 11, day: 22, week: 4, weekday: 4, mood: 'reflective' },
      { name: 'Good Friday', easterOffset: -2, mood: 'calm' },
    ],
  });
  setStationTimezone('UTC');
  try {
    assert.equal(getFestivalContext(new Date('2026-11-26T12:00:00Z'))?.name, 'Thanksgiving');
    assert.equal(getFestivalContext(new Date('2026-11-22T12:00:00Z')), null);
    assert.equal(getFestivalContext(new Date('2027-11-25T12:00:00Z'))?.name, 'Thanksgiving');
    assert.equal(getFestivalContext(new Date('2026-04-03T12:00:00Z'))?.name, 'Good Friday');
  } finally {
    setStationTimezone('');
  }
});

test('getFestivalContext runs the rule on the station date, first match wins', async () => {
  await coldLoadSettings({
    festivals: [
      { name: 'Family Christmas', month: 11, day: 28, endMonth: 1, endDay: 2, mood: 'celebratory' },
      { name: 'Christmas', month: 12, day: 25, windowDays: 1, mood: 'reflective' },
      // Hand-edited half-set end: today's single-day behaviour.
      { name: 'Half', month: 6, day: 10, endMonth: 7, mood: 'calm' },
    ],
  });
  setStationTimezone('UTC');
  try {
    assert.equal(getFestivalContext(new Date('2026-12-30T12:00:00Z'))?.name, 'Family Christmas');
    // Overlap: the first festival in list order wins, as before.
    assert.equal(getFestivalContext(new Date('2026-12-25T12:00:00Z'))?.name, 'Family Christmas');
    assert.equal(getFestivalContext(new Date('2027-01-03T12:00:00Z')), null);
    assert.equal(getFestivalContext(new Date('2026-06-10T12:00:00Z'))?.name, 'Half');
    assert.equal(getFestivalContext(new Date('2026-06-11T12:00:00Z')), null);
    // The station's zone decides the date: 23:30 UTC on Jan 2 is Jan 3 in Tokyo.
    assert.equal(getFestivalContext(new Date('2027-01-02T23:30:00Z'))?.name, 'Family Christmas');
    setStationTimezone('Asia/Tokyo');
    assert.equal(getFestivalContext(new Date('2027-01-02T23:30:00Z')), null);
  } finally {
    setStationTimezone('');
  }
});

