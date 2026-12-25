// The order of the cards is a promise to the people who run the stations, so its
// fairness is counted, not assumed.
//
// Run: `npm test -- stations/place`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stationStats } from '../../lib/stations';
import { cityOf, drawnFor, hostLabel, westToEast } from './place';

const DAY = 86_400_000;
const slugs = Array.from({ length: 19 }, (_, i) => ({ slug: `station-${i}` }));
const names = (list: { slug: string }[]) => list.map((s) => s.slug);

test('the order holds all day, changes the next, and loses nobody', () => {
  const morning = names(drawnFor(400 * DAY + 1, slugs));
  assert.deepEqual(names(drawnFor(401 * DAY - 1, [...slugs].reverse())), morning);
  assert.notDeepEqual(names(drawnFor(401 * DAY, slugs)), morning);
  assert.deepEqual([...morning].sort(), names(slugs).sort());
});

test('over the years every station tops the list about as often as any other', () => {
  const firsts = new Map<string, number>();
  const days = 19 * 400;
  for (let d = 0; d < days; d++) {
    const top = drawnFor(d * DAY, slugs)[0]!.slug;
    firsts.set(top, (firsts.get(top) ?? 0) + 1);
  }
  for (const { slug } of slugs) {
    const n = firsts.get(slug) ?? 0;
    // 400 expected; five standard deviations either way.
    assert.ok(n > 300 && n < 500, `${slug} was first ${n} times`);
  }
});

test('the dial runs west to east, with the unplaced at the end', () => {
  const order = westToEast([{ lon: undefined }, { lon: 145 }, { lon: -118 }, { lon: 0 }]);
  assert.deepEqual(order.map((s) => s.lon), [-118, 0, 145, undefined]);
});

test('labels', () => {
  assert.equal(cityOf({ name: 'Klair Radio', location: 'Punjab, India' }), 'Punjab');
  assert.equal(cityOf({ name: 'Klair Radio' }), 'Klair Radio');
  assert.equal(hostLabel('https://www.getsubwave.com'), 'getsubwave.com');
});

test('one country under several names is counted once', () => {
  const at = (country: string) => ({ slug: country, name: country, url: 'https://x.test', country });
  const { countries } = stationStats([at('US'), at('USA'), at('United States'), at('UK'), at('France')]);
  assert.equal(countries, 3);
});
