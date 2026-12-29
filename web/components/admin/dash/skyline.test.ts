import assert from 'node:assert/strict';
import test from 'node:test';
import { BILLBOARD_ROOF, CITY, CITY_H, CITY_W, litWindows, MOST_LIT, skyAt } from './skyline';

test('one lit window for every listener, and none for an empty room', () => {
  for (const n of [0, 1, 7, MOST_LIT]) assert.equal(litWindows(n).lit.size, n);
  assert.equal(litWindows(3).each, 1);
});

test('a crowd shares the windows, and says how many each stands for', () => {
  const { lit, each } = litWindows(1000);
  assert.equal(each, 5);
  assert.equal(lit.size, 200);
});

test('a listener joining lights one more window and moves none', () => {
  const before = litWindows(5).lit;
  const after = litWindows(6).lit;
  for (const i of before) assert.ok(after.has(i));
});

test('the first listeners show on the narrowest card', () => {
  for (const i of litWindows(5).lit) assert.ok(Math.abs(CITY.panes[i]!.x - CITY_W / 2) < 175);
});

test('the city stays on its card, windows on their buildings', () => {
  assert.ok(CITY.panes.length > MOST_LIT);
  for (const p of CITY.panes) {
    assert.ok(CITY.front.some(b => p.x >= b.x && p.x + 5 <= b.x + b.w && p.y >= CITY_H - b.h && p.y + 7 <= CITY_H), JSON.stringify(p));
  }
  assert.ok(CITY.front.includes(BILLBOARD_ROOF));
});

test('noon is day with a high sun, midnight night with a moon', () => {
  const noon = skyAt(12.75);
  assert.deepEqual([noon.body, noon.day, noon.glow], ['sun', 1, 0]);
  assert.ok(noon.height > 0.99);
  const midnight = skyAt(0);
  assert.deepEqual([midnight.body, midnight.day, midnight.x], ['moon', 0, 0]);
  assert.ok(skyAt(19.4).glow > 0.7 && skyAt(19.4).height < 0.1);
  for (let h = 0; h < 24; h += 0.25) assert.ok(skyAt(h).height >= 0 && skyAt(h).day >= 0 && skyAt(h).day <= 1);
});
