import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitWeek, redoWeek, savedWeek, startHistory, undoWeek } from './history';
import { cloneWeek, copyDay, emptyWeek, setRange } from './lib';

const book = (week = emptyWeek(), day = 1, id = 'a') => setRange(week, [day], 6, 8, id);

test('undo and redo walk the edits and carry their names', () => {
  const first = commitWeek(startHistory(emptyWeek()), book(), 'one');
  const second = commitWeek(first, book(first.week, 2, 'b'), 'two');
  const back = undoWeek(second);
  assert.equal(back.week, first.week);
  assert.equal(back.future[0]?.label, 'two');
  assert.equal(back.past.at(-1)?.label, 'one');
  assert.deepEqual(redoWeek(back), second);
});

test('an edit that changes no hour is not a step', () => {
  const state = commitWeek(startHistory(emptyWeek()), book(), 'one');
  assert.equal(commitWeek(state, cloneWeek(state.week), 'same'), state);
});

test('a new edit after an undo drops the redo', () => {
  const state = undoWeek(commitWeek(startHistory(emptyWeek()), book(), 'one'));
  assert.equal(commitWeek(state, book(undefined, 3), 'other').future.length, 0);
});

test('with nothing to walk, both leave the state alone', () => {
  const state = startHistory(emptyWeek());
  assert.equal(undoWeek(state), state);
  assert.equal(redoWeek(state), state);
});

test('fifty steps are kept', () => {
  let state = startHistory(emptyWeek());
  for (let i = 0; i < 60; i++) state = commitWeek(state, setRange(state.week, [1], 0, 1, `s${i}`), `${i}`);
  assert.equal(state.past.length, 50);
  assert.equal(state.past[0]?.label, '10');
});

test('a save keeps the history, and an edit made while it was in flight', () => {
  const sent = commitWeek(startHistory(emptyWeek()), book(), 'one');
  const stored = cloneWeek(sent.week);
  const saved = savedWeek(sent, sent.week, stored);
  assert.equal(saved.week, stored);
  assert.equal(saved.past.length, 1);
  const later = commitWeek(sent, book(sent.week, 4), 'later');
  assert.equal(savedWeek(later, sent.week, stored), later);
});

test('a copied day replaces the others hour for hour, silence included', () => {
  const week = setRange(book(), [2, 3], 0, 24, 'b');
  const next = copyDay(week, 1, [2, 1]);
  assert.deepEqual(next[2], week[1]);
  assert.deepEqual(next[3], week[3]);
  assert.deepEqual(next[1], week[1]);
  // A copy, not the same array: editing one day later must not edit both.
  assert.notEqual(next[2], next[1]);
});
