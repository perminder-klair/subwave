import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SHOW_COLORS, daysLabel, emptyWeek, occupants, setRange, showColorAt, toggleDay,
} from './lib';

test('twenty-four shows get twenty-four colours, and an unknown show none', () => {
  assert.equal(new Set(SHOW_COLORS).size, 24);
  assert.equal(showColorAt(24), showColorAt(0));
  assert.equal(showColorAt(-1), 'transparent');
});

test('a day presses on and off in week order, and the last one stays', () => {
  assert.deepEqual(toggleDay([5], 1), [1, 5]);
  assert.deepEqual(toggleDay([1, 5], 5), [1]);
  assert.deepEqual(toggleDay([1], 1), [1]);
  // Sunday is stored as 0 and shown last.
  assert.deepEqual(toggleDay([0], 6), [6, 0]);
});

test('a day set reads as words however it was built', () => {
  assert.equal(daysLabel([5]), 'Friday');
  assert.equal(daysLabel([5, 4, 3, 2, 1]), 'Weekdays');
  assert.equal(daysLabel([0, 6]), 'Weekend');
  assert.equal(daysLabel([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(daysLabel([5, 1]), 'Mon, Fri');
});

test('occupants names every show an order would replace, silence included', () => {
  let week = setRange(emptyWeek(), [1], 8, 10, 'a');
  week = setRange(week, [2], 8, 9, 'b');
  assert.deepEqual(occupants(week, [1], 8, 10), ['a']);
  assert.deepEqual(occupants(week, [2, 1], 8, 10), ['a', 'b', null]);
  assert.deepEqual(occupants(week, [3], 8, 10), [null]);
});
