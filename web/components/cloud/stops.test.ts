import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudCatalog, CloudPlan } from '@/lib/cloud';
import { aroundTheClock, buildStops, crateCount, judgeTalk, talkHours, toAddress } from './stops';

const plan = (tier: string, name: string): CloudPlan => ({
  tier,
  name,
  usd: { month: 1, year: 10 },
  annual: true,
  voiceHours: 0,
});
const CATALOG: CloudCatalog = {
  brain: [plan('brain', 'Brain'), plan('brain-voice', 'Brain Studio')],
  hosted: [plan('base', 'Hosted'), plan('premium', 'Hosted Pro')],
};

test('the free station comes first, then the plans in order', () => {
  assert.deepEqual(buildStops(CATALOG).map((s) => s.id), ['self', 'brain', 'brain-voice', 'base', 'premium']);
  assert.equal(buildStops(CATALOG)[0]?.plan, null);
});

test('a plan takes the name the catalog gives it', () => {
  const renamed = { ...CATALOG, brain: [plan('brain', 'Brain Mini')] };
  assert.equal(buildStops(renamed)[1]?.name, 'Brain Mini');
});

test('a plan no longer sold is not offered', () => {
  const stops = buildStops({ ...CATALOG, hosted: [plan('base', 'Hosted')] });
  assert.ok(!stops.some((s) => s.id === 'premium'));
});

test('with no catalog every plan still stands, without a price', () => {
  const stops = buildStops(null);
  assert.equal(stops.length, 5);
  assert.ok(stops.every((s) => s.plan === null));
});

test('crates follow the storage and never run away', () => {
  assert.equal(crateCount(20, 20), 1);
  assert.equal(crateCount(100, 20), 5);
  assert.equal(crateCount(2000, 20), 5);
  assert.equal(crateCount(undefined, 20), 1);
});

test('listening hours read as the portal says them', () => {
  assert.equal(aroundTheClock(150_000), 200);
  assert.equal(aroundTheClock(400_000), 550);
});

test('talk adds up over a 30-day month', () => {
  assert.equal(talkHours(2, 12), 12);
  assert.equal(talkHours(1.5, 8), 6);
});

test('a plan covers its own hours exactly, and prices only what is over', () => {
  assert.deepEqual(judgeTalk(10, 10, 2), { kind: 'fits', spare: 0 });
  assert.deepEqual(judgeTalk(12, 10, 2), { kind: 'over', over: 2, usd: 4 });
  assert.deepEqual(judgeTalk(12, 10), { kind: 'over', over: 2, usd: null });
});

test('nothing is priced past the point where extra hours stop', () => {
  assert.equal(judgeTalk(32, 8, 2).kind, 'over');
  assert.deepEqual(judgeTalk(32.1, 8, 2), { kind: 'beyond' });
});

test('a typed name becomes an address the portal could accept', () => {
  assert.equal(toAddress('Night Bus FM!'), 'night-bus-fm');
  assert.equal(toAddress('  88.1 Café  '), 'cafe');
  assert.equal(toAddress('--'), '');
  assert.ok(!toAddress('a'.repeat(29) + ' bcd').endsWith('-'));
});
