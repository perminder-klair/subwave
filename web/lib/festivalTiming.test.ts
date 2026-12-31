// The Festivals panel's badge runs the controller's rule (#2112, #2443). This is the
// same case table as controller/scripts/festival-range.test.ts, run through
// the panel's own entry point on browser-local dates.
// Run from web/: `npm test -- festivalTiming`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  festivalListDate, festivalNextLabel, festivalSpanLabel, festivalTiming, type FestivalDates,
} from './festivalTiming';

const local = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!, 12);
};

const CASES: Record<string, { f: FestivalDates; on: string[]; off: string[] }> = {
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

test('the panel badge agrees with the controller rule on every shared case', () => {
  for (const [name, c] of Object.entries(CASES)) {
    for (const d of c.on) assert.equal(festivalTiming(c.f, local(d)).active, true, `${name}: on ${d}`);
    for (const d of c.off) assert.equal(festivalTiming(c.f, local(d)).active, false, `${name}: off ${d}`);
  }
});

test('up next counts days to the start date, wrapping the year', () => {
  assert.equal(festivalTiming({ month: 11, day: 28, endMonth: 1, endDay: 2 }, local('2026-11-18')).until, 10);
  assert.equal(festivalTiming({ month: 1, day: 1 }, local('2026-12-30')).until, 2);
  assert.equal(festivalTiming({ month: 12, day: 25 }, local('2026-12-25')).until, 0);
  const thanksgiving = { month: 11, day: 22, week: 4, weekday: 4 };
  assert.equal(festivalTiming(thanksgiving, local('2026-11-20')).until, 6);
  assert.equal(festivalTiming(thanksgiving, local('2026-11-27')).until, 363);
});

test('a festival that moves is listed on its next date, or the one it is on for', () => {
  const goodFriday = { month: 4, day: 6, easterOffset: -2, windowDays: 2 };
  const day = (iso: string) => {
    const d = festivalListDate(goodFriday, local(iso));
    return d && [d.year, d.month, d.day];
  };
  assert.deepEqual(day('2026-01-10'), [2026, 4, 3]);
  assert.deepEqual(day('2026-04-05'), [2026, 4, 3], 'still inside its window');
  assert.deepEqual(day('2026-04-06'), [2027, 3, 26]);
  assert.equal(festivalNextLabel(goodFriday, local('2026-12-25')), 'Fri 26 Mar 2027');
  // A fixed festival is listed under its own month and day.
  assert.equal(festivalListDate({ month: 2, day: 29 }, local('2027-01-01')), null);
});

test('the row label shows the range, else the window', () => {
  assert.equal(festivalSpanLabel({ month: 11, day: 28, endMonth: 1, endDay: 2, windowDays: 3 }), '28 Nov – 2 Jan');
  assert.equal(festivalSpanLabel({ month: 12, day: 25, windowDays: 1 }), '±1d');
  assert.equal(festivalSpanLabel({ month: 12, day: 25 }), null);
  assert.equal(festivalSpanLabel({ month: 12, day: 25, windowDays: 2, endMonth: 1 }), '±2d');
  assert.equal(festivalSpanLabel({ month: 11, day: 22, week: 4, weekday: 4, windowDays: 1 }), '4th Thu ±1d');
  assert.equal(festivalSpanLabel({ month: 5, day: 25, week: -1, weekday: 1 }), 'last Mon');
  assert.equal(festivalSpanLabel({ month: 4, day: 8, easterOffset: 0 }), 'Easter');
  assert.equal(festivalSpanLabel({ month: 4, day: 6, easterOffset: -2 }), 'Easter −2d');
  assert.equal(festivalSpanLabel({ month: 5, day: 27, easterOffset: 49 }), 'Easter +49d');
});
