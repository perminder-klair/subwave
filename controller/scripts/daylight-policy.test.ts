// Issue #2433: the DJ said "still dark out there" at 07:48, 28 minutes after
// sunrise, because darkness came from Open-Meteo's cached `is_day`. Darkness is
// now the sun's elevation at the moment being described.

import assert from 'node:assert/strict';
import test from 'node:test';

import { daylightAt, solarElevation } from '../src/util/daylight-policy.js';

// Vienna, 2026-11-28: civil dawn ~06:47, sunrise 07:20, sunset ~16:00,
// civil dusk ~16:35 (CET, UTC+1).
const VIENNA = { lat: 48.2082, lng: 16.3738 };
const at = (utc: string) => new Date(utc);
const vienna = (utc: string) => daylightAt(at(utc), VIENNA.lat, VIENNA.lng);

test('the sun sits on the horizon at the published sunrise', () => {
  const alt = solarElevation(at('2026-11-28T06:20:00Z'), VIENNA.lat, VIENNA.lng);
  assert.ok(alt > -2 && alt < 0.5, `sunrise elevation ${alt}`);
});

test('the reported moment: 07:48 after sunrise is not dark', () => {
  assert.deepEqual(vienna('2026-11-28T06:48:00Z'), { isDark: false });
});

test('morning civil twilight carries no darkness tag', () => {
  assert.deepEqual(vienna('2026-11-28T06:05:00Z'), { isDark: false }); // 07:05, sun below the horizon
});

test('the hour before first light is before dawn, the night is after dark', () => {
  assert.deepEqual(vienna('2026-11-28T05:15:00Z'), { isDark: true, darkness: 'before dawn' }); // 06:15
  assert.deepEqual(vienna('2026-11-28T02:00:00Z'), { isDark: true, darkness: 'after dark' });  // 03:00
  assert.deepEqual(vienna('2026-11-28T19:00:00Z'), { isDark: true, darkness: 'after dark' });  // 20:00
});

test('evening twilight is not yet dark; past civil dusk is', () => {
  assert.deepEqual(vienna('2026-11-28T15:10:00Z'), { isDark: false }); // 16:10, just after sunset
  assert.deepEqual(vienna('2026-11-28T16:00:00Z'), { isDark: true, darkness: 'after dark' }); // 17:00
});

test('high latitude: polar night is dark at noon, midsummer night is not', () => {
  const tromso = { lat: 69.65, lng: 18.96 };
  assert.equal(daylightAt(at('2026-12-21T11:00:00Z'), tromso.lat, tromso.lng)?.isDark, false,
    'Tromsø midwinter noon is civil twilight, not dark');
  assert.equal(daylightAt(at('2026-12-21T22:00:00Z'), tromso.lat, tromso.lng)?.isDark, true);
  assert.deepEqual(daylightAt(at('2026-06-21T23:00:00Z'), tromso.lat, tromso.lng), { isDark: false });
});

test('southern hemisphere and western longitudes', () => {
  // Buenos Aires (UTC-3), midsummer: 21:30 local is twilight, 23:00 is dark.
  assert.deepEqual(daylightAt(at('2026-12-21T12:00:00Z'), -34.6, -58.38), { isDark: false });
  assert.equal(daylightAt(at('2026-12-22T02:00:00Z'), -34.6, -58.38)?.isDark, true);
});

test('coordinates that cannot place the station answer null', () => {
  for (const [lat, lng] of [[undefined, 16], [48, null], ['x', 16], [91, 0], [0, 181], [NaN, 0]] as const) {
    assert.equal(daylightAt(at('2026-11-28T12:00:00Z'), lat, lng), null, `${lat},${lng}`);
  }
  assert.equal(daylightAt(new Date('nope'), 48, 16), null);
});

test('the prompt says "before dawn" ahead of first light, never "after dark"', async () => {
  const { buildContextLines } = await import('../src/llm/internal/prompts/context.js');
  const line = (clock: Record<string, unknown>) => buildContextLines({ clock: { hhmm: '06:15', ...clock } }, { contextFields: ['clock'] }).join('\n');
  assert.match(line({ isDark: true, darkness: 'before dawn' }), /before dawn/);
  assert.doesNotMatch(line({ isDark: true, darkness: 'before dawn' }), /after dark/);
  assert.match(line({ isDark: true }), /after dark/, 'a reading without the word keeps the old tag');
  assert.doesNotMatch(line({ isDark: false }), /after dark|before dawn/);
});
