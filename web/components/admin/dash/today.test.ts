import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyWeek, type Schedule } from '../schedule/lib';
import { programmeFrom, stationHour } from './today';

const week = (...runs: [day: number, from: number, to: number, show: string][]): Schedule => {
  const w = emptyWeek();
  for (const [day, from, to, show] of runs) for (let h = from; h < to; h++) w[day]![h] = show;
  return w;
};
const read = (w: Schedule, day: number, hour: number, least?: number) =>
  programmeFrom(w, day, hour, least).map(r => `${r.showId ?? '-'} ${r.day}:${r.start}-${r.endDay}:${r.end}${r.now ? ' now' : ''}`);

test('today from the show on air, with the hours nobody booked', () => {
  const w = week([2, 6, 10, 'breakfast'], [2, 14, 24, 'late']);
  assert.deepEqual(read(w, 2, 7), ['breakfast 2:6-2:10 now', '- 2:10-2:14', 'late 2:14-2:24']);
});

test('a show that runs past midnight is one row', () => {
  const w = week([2, 22, 24, 'night'], [3, 0, 2, 'night'], [3, 6, 9, 'breakfast']);
  assert.deepEqual(read(w, 2, 23), ['night 2:22-3:2 now', '- 3:2-3:6', 'breakfast 3:6-3:9']);
});

test('late in the week carries on into Sunday', () => {
  const w = week([6, 20, 24, 'party'], [0, 0, 5, 'chill']);
  assert.deepEqual(read(w, 6, 21, 2), ['party 6:20-6:24 now', 'chill 0:0-0:5']);
});

test('an empty week, or one show all week, is one row', () => {
  assert.equal(read(emptyWeek(), 1, 12).length, 1);
  const all = emptyWeek();
  for (const d of Object.keys(all)) all[Number(d)]!.fill('only');
  assert.equal(read(all, 1, 12).length, 1);
});

test('the hour is the one on the station clock, on the days the clocks change too', () => {
  const at = (iso: string) => stationHour(new Date(iso), 'Europe/London');
  assert.equal(at('2026-12-29T14:30:00Z'), 14.5);
  assert.equal(at('2026-03-29T13:30:00Z'), 14.5);
  assert.equal(at('2026-10-25T14:30:00Z'), 14.5);
  assert.equal(at('2026-10-25T23:30:00Z'), 23.5);
});
