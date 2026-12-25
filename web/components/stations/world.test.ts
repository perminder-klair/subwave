// The map's day and night are claims about real places, so they are checked
// against skies anyone can look up.
//
// Run: `npm test -- stations/world`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAP_H, MAP_W, nightPath, project, skyOver, subsolar, sunHeight } from './world';

const at = (iso: string) => Date.parse(iso);
const near = (a: number, b: number, by: number) =>
  assert.ok(Math.abs(a - b) <= by, `${a} is not within ${by} of ${b}`);

const BIRMINGHAM = { lat: 52.4862, lon: -1.8904 };
const MELBOURNE = { lat: -37.81, lon: 144.96 };

test('the sun stands over the tropics at the solstices and the equator between', () => {
  near(subsolar(at('2026-06-21T12:00:00Z')).lat, 23.4, 0.2);
  near(subsolar(at('2026-12-21T12:00:00Z')).lat, -23.4, 0.2);
  near(subsolar(at('2026-03-20T14:46:00Z')).lat, 0, 0.2);
});

test('it is overhead near Greenwich at noon UTC, give or take the equation of time', () => {
  near(subsolar(at('2026-04-15T12:00:00Z')).lon, 0, 0.5);
  // Early November is when a sundial runs furthest ahead: sixteen minutes, 4 degrees.
  near(subsolar(at('2026-11-03T12:00:00Z')).lon, -4.1, 0.5);
});

test('one moment is midday in one city and midnight in another', () => {
  const noon = at('2026-12-25T12:30:00Z');
  assert.ok(sunHeight(BIRMINGHAM.lat, BIRMINGHAM.lon, noon) > 6);
  assert.deepEqual(skyOver(BIRMINGHAM, noon), { light: 'day', words: 'Daylight' });
  assert.deepEqual(skyOver(MELBOURNE, noon), { light: 'night', words: 'After dark' });
});

test('sunrise and sunset are told apart', () => {
  // Birmingham on 25 December 2026: up at about 08:18, down at about 15:58.
  assert.equal(skyOver(BIRMINGHAM, at('2026-12-25T08:18:00Z'))?.words, 'Sunrise');
  assert.equal(skyOver(BIRMINGHAM, at('2026-12-25T15:58:00Z'))?.words, 'Sunset');
});

test('a station with no coordinates has no sky to report', () => {
  assert.equal(skyOver({}, 0), null);
});

test('places land inside the map, further north higher up', () => {
  const north = project(BIRMINGHAM.lat, BIRMINGHAM.lon);
  const south = project(MELBOURNE.lat, MELBOURNE.lon);
  assert.ok(north.y < south.y && north.x < south.x);
  near(north.x, 0.4947, 0.001);
  // Off the map's edge is held at the edge, never drawn outside it.
  assert.equal(project(-80, 0).y, 1);
});

test('the night closes on the pole that is in the dark', () => {
  assert.match(nightPath(at('2026-12-21T12:00:00Z')), /^M0 0L.*L360 0Z$/);
  assert.match(nightPath(at('2026-06-21T12:00:00Z')), new RegExp(`^M0 ${MAP_H}L.*L${MAP_W} ${MAP_H}Z$`));
  // Never NaN at the equinox, where the curve stands on end.
  assert.doesNotMatch(nightPath(at('2026-03-20T14:46:00Z')), /NaN|Infinity/);
});
