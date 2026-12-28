// The arrow keys on a radiogroup built from buttons (radioKeys.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRadioGroupKeyDown, radioMove, radioTabStop } from './radioKeys';

test('arrows move one radio and go round the ends; other keys do nothing', () => {
  assert.equal(radioMove('ArrowRight', 0, 3), 1);
  assert.equal(radioMove('ArrowDown', 2, 3), 0);
  assert.equal(radioMove('ArrowLeft', 0, 3), 2);
  assert.equal(radioMove('ArrowUp', 2, 3), 1);
  assert.equal(radioMove('Tab', 0, 3), null);
  assert.equal(radioMove('ArrowRight', 0, 1), null);
  // Focus is on something else in the group.
  assert.equal(radioMove('ArrowRight', -1, 3), null);
});

test('Tab stops on the chosen radio, or the first when none here is chosen', () => {
  assert.equal(radioTabStop(['a', 'b'], 'b'), 'b');
  assert.equal(radioTabStop(['a', 'b'], 'elsewhere'), 'a');
  assert.equal(radioTabStop(['a', 'b'], null), 'a');
  assert.equal(radioTabStop([], 'a'), undefined);
});

test('an arrow focuses and picks the next radio, and leaves other controls and shortcuts alone', () => {
  const did: string[] = [];
  const radio = (n: string) => ({ focus: () => did.push(`focus ${n}`), click: () => did.push(`click ${n}`) });
  const radios = [radio('a'), radio('b')];
  let stopped = 0;
  const press = (target: unknown, over = {}) => onRadioGroupKeyDown({
    key: 'ArrowRight', target, currentTarget: { querySelectorAll: () => radios }, preventDefault: () => { stopped++; }, ...over,
  } as never);
  press(radios[0]);
  assert.deepEqual(did, ['focus b', 'click b']);
  press({});
  press(radios[0], { altKey: true });
  assert.equal(did.length, 2);
  assert.equal(stopped, 1);
});
