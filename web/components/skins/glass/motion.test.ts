// Glass's motion numbers: the kick, the lens's walk and what it follows.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diveLens,
  kickOptics,
  lensTarget,
  pageFit,
  POINTER_HOLD_MS,
  sleeveIds,
  sungWord,
  wanderPoint,
} from './motion';
import { restPulse, stepPulse } from '../levels';

const DT = 1 / 60;

test('a bass that only stays loud is not a kick', () => {
  const p = restPulse();
  for (let i = 0; i < 600; i++) stepPulse(p, { bass: 0.9, level: 0.8 }, DT);
  assert.ok(p.kick < 0.02, `kick ${p.kick}`);
  assert.ok(p.level > 0.75);
});

test('a jump in the bass is a kick, and it lets go', () => {
  const p = restPulse();
  for (let i = 0; i < 300; i++) stepPulse(p, { bass: 0.4, level: 0.5 }, DT);
  for (let i = 0; i < 4; i++) stepPulse(p, { bass: 0.8, level: 0.5 }, DT);
  assert.ok(p.kick > 0.5, `kick ${p.kick}`);
  for (let i = 0; i < 60; i++) stepPulse(p, { bass: 0.4, level: 0.5 }, DT);
  assert.ok(p.kick < 0.05, `kick ${p.kick}`);
});

test('a soft track kicks as full as a hard one', () => {
  const p = restPulse();
  for (let beat = 0; beat < 20; beat++) {
    for (let i = 0; i < 4; i++) stepPulse(p, { bass: 0.5, level: 0.3 }, DT);
    if (beat === 19) break;
    for (let i = 0; i < 26; i++) stepPulse(p, { bass: 0.42, level: 0.3 }, DT);
  }
  assert.ok(p.kick > 0.6, `kick ${p.kick}`);
});

test('a kick swells the lens from its resting optics and no kick leaves them', () => {
  const base = { zoom: 1.12, refraction: 2.2, dispersion: 1.1, rimShine: 0.75 };
  const lens = { ...base };
  kickOptics(base, 1, lens);
  assert.ok(lens.zoom > base.zoom && lens.dispersion > base.dispersion && lens.refraction > base.refraction);
  assert.equal(lens.rimShine, 1);
  kickOptics(base, 0, lens);
  assert.deepEqual(lens, base);
});

test('a wandering lens stays whole inside the room', () => {
  const [w, h] = [1280, 720];
  const d = diveLens(w, h);
  for (let t = 0; t < 600; t += 0.37) {
    const p = wanderPoint(t, w, h, d);
    assert.ok(p.x - d / 2 >= 0 && p.x + d / 2 <= w, `x at ${t}`);
    assert.ok(p.y - d / 2 >= 0 && p.y + d / 2 <= h, `y at ${t}`);
  }
});

test('a room smaller than the lens keeps it in the middle', () => {
  assert.deepEqual(wanderPoint(42, 100, 100, 300), { x: 50, y: 50 });
});

test('the lens follows a moving pointer, then the sung word, then its own walk', () => {
  const wander = { x: 1, y: 1 };
  const word = { x: 2, y: 2 };
  const pointer = { x: 3, y: 3, at: 1000 };
  assert.equal(lensTarget({ now: 1100, pointer, word, wander }).x, 3);
  assert.equal(lensTarget({ now: 1000 + POINTER_HOLD_MS, pointer, word, wander }).x, 2);
  assert.equal(lensTarget({ now: 5000, pointer: null, word: null, wander }).x, 1);
});

test('the sung word starts at the first and ends on the last', () => {
  assert.equal(sungWord(0, 5), 0);
  assert.equal(sungWord(0.2, 5), 0);
  assert.equal(sungWord(0.21, 5), 1);
  assert.equal(sungWord(1, 5), 4);
  assert.equal(sungWord(0.5, 0), -1);
});

test('a long line is set smaller, within bounds', () => {
  assert.equal(pageFit(10), 1);
  assert.equal(pageFit(52), 0.5);
  assert.equal(pageFit(400), 0.5);
});

test('sleeves leave out the track on air and never show one twice', () => {
  const got = sleeveIds(
    'now',
    [{ subsonic_id: 'now' }, { subsonic_id: 'a' }, {}, { subsonic_id: 'n1' }, { subsonic_id: 'b' }, { subsonic_id: 'c' }, { subsonic_id: 'd' }],
    [{ subsonic_id: 'n1' }, { subsonic_id: 'now' }, { subsonic_id: 'n2' }, { subsonic_id: 'n3' }],
  );
  assert.deepEqual(got, { played: ['a', 'b', 'c'], next: ['n1', 'n2'] });
});
