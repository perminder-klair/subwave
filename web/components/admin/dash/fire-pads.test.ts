// The Dash's fire pads (fire-pads.ts): which skills get a pad, and how many
// pads show before the "N more" pad. The fold's rules are the ones its
// comment states: the more pad takes the cap's last cell, a built-in never
// folds, and a fold never hides a single pad.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FOLD_SMALL, FOLD_WIDE, STRIP_MAX_COLUMNS, firableSkills, shownBeforeFold, stripColumns } from './fire-pads';
import type { Skill } from '../skills/shared';

test('only an enabled, ready skill with no tool held for review gets a pad', () => {
  const skills: Skill[] = [
    { name: 'weather' },
    { name: 'news', enabled: false },
    { name: 'traffic', ready: false },
    { name: 'imported', toolPending: true },
    { name: 'curiosity', enabled: true, ready: true },
  ];
  assert.deepEqual(firableSkills(skills).map((s) => s.name), ['curiosity', 'weather']);
});

test('pads sort by the name the operator sees, the label before the slug', () => {
  const skills: Skill[] = [
    { name: 'zz-deep-cuts', label: 'Album anniversary' },
    { name: 'aa-weather', label: 'Weather' },
    { name: 'music-news' },
  ];
  assert.deepEqual(firableSkills(skills).map((s) => s.name), ['zz-deep-cuts', 'music-news', 'aa-weather']);
});

test('no skills read yet is no pads, and the caller\'s list is never reordered', () => {
  assert.deepEqual(firableSkills(undefined), []);
  const skills: Skill[] = [{ name: 'b' }, { name: 'a' }];
  firableSkills(skills);
  assert.deepEqual(skills.map((s) => s.name), ['b', 'a']);
});

test('pads that fit in the cap all show', () => {
  for (const total of [0, 1, 3, FOLD_SMALL]) assert.equal(shownBeforeFold(total, FOLD_SMALL, 3), total);
  for (const total of [3, 9, FOLD_WIDE]) assert.equal(shownBeforeFold(total, FOLD_WIDE, 3), total);
});

test('past the cap, the more pad takes the last cell', () => {
  // Phone: 3 pads and the more pad fill two rows of two.
  assert.equal(shownBeforeFold(6, FOLD_SMALL, 3), 3);
  assert.equal(shownBeforeFold(20, FOLD_SMALL, 3), 3);
  // Wide: 9 pads and the more pad are the ten cells.
  assert.equal(shownBeforeFold(12, FOLD_WIDE, 3), 9);
  assert.equal(shownBeforeFold(30, FOLD_WIDE, 4), 9);
});

test('a fold never hides a single pad', () => {
  // One over the cap hides two: the pad that did not fit, and the one the
  // more pad displaces.
  assert.equal(shownBeforeFold(FOLD_SMALL + 1, FOLD_SMALL, 3), FOLD_SMALL - 1);
  assert.equal(shownBeforeFold(FOLD_WIDE + 1, FOLD_WIDE, 3), FOLD_WIDE - 1);
  // A single hidden pad comes only from the pinned built-ins pushing the fold
  // later; then it shows instead of a "1 more" pad (below), and at no size does
  // the fold hide exactly one.
  const cases: Array<[number, number]> = [[FOLD_SMALL, 3], [FOLD_SMALL, 4], [FOLD_WIDE, 3], [FOLD_WIDE, 4]];
  for (let total = 0; total <= 30; total++) {
    for (const [cap, pinned] of cases) {
      assert.notEqual(total - shownBeforeFold(total, cap, pinned), 1, `total ${total}, cap ${cap}, pinned ${pinned}`);
    }
  }
});

test('a built-in segment never folds', () => {
  // Phone, a show with guests: four built-ins and two skills.
  assert.equal(shownBeforeFold(6, FOLD_SMALL, 4), 4);
  // Four built-ins and one skill: hiding that one pad is a fold of one.
  assert.equal(shownBeforeFold(5, FOLD_SMALL, 4), 5);
  for (let total = 4; total <= 30; total++) {
    assert.ok(shownBeforeFold(total, FOLD_SMALL, 4) >= 4);
    assert.ok(shownBeforeFold(total, FOLD_WIDE, 4) >= 4);
  }
});

test('a wide strip breaks into even rows', () => {
  assert.equal(stripColumns(10), 5);
  assert.equal(stripColumns(7), 7);
  assert.equal(stripColumns(8), 4);
  assert.equal(stripColumns(12), 6);
  assert.equal(stripColumns(15), 5);
  assert.equal(stripColumns(0), 1);
  for (let cells = 1; cells <= 40; cells++) {
    const columns = stripColumns(cells);
    const rows = Math.ceil(cells / columns);
    assert.ok(columns <= STRIP_MAX_COLUMNS, `${cells} cells`);
    // Never an extra row, and the short row is short by less than one per row.
    assert.equal(rows, Math.ceil(cells / STRIP_MAX_COLUMNS), `${cells} cells`);
    assert.ok(columns * rows - cells < rows, `${cells} cells`);
  }
});
