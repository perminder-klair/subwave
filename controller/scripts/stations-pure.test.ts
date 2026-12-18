// Unit pins for the pure multi-station helpers.
// Run: `npm test -- stations-pure`.

import assert from 'node:assert/strict';
import {
  MAX_STATIONS,
  STATION_ID_RE,
  parseActivePointer,
  slugifyStationName,
  duplicateAction,
  conversionAction,
  conversionLinksInPlace,
  relocatedStemsAction,
  conversionLogAction,
} from '../src/stations/pure.js';

// The per-install station ceiling — the manager, the route's `limit` field,
// and the admin UI all key off this one constant.
assert.equal(MAX_STATIONS, 8);

// --- station id validation -------------------------------------------------
assert.ok(STATION_ID_RE.test('main'));
assert.ok(STATION_ID_RE.test('late-night-2'));
assert.ok(STATION_ID_RE.test('a'));
assert.ok(!STATION_ID_RE.test(''));
assert.ok(!STATION_ID_RE.test('Main'));
assert.ok(!STATION_ID_RE.test('-lead'));
assert.ok(!STATION_ID_RE.test('../evil'));
assert.ok(!STATION_ID_RE.test('a/b'));
assert.ok(!STATION_ID_RE.test('a'.repeat(42))); // 41 chars max

// --- active.json parsing ---------------------------------------------------
assert.equal(parseActivePointer('{"activeId":"main"}'), 'main');
assert.equal(parseActivePointer(' {"activeId": "late-night-2"} '), 'late-night-2');
assert.equal(parseActivePointer('{"activeId":"../evil"}'), null);
assert.equal(parseActivePointer('{"activeId":42}'), null);
assert.equal(parseActivePointer('{}'), null);
assert.equal(parseActivePointer('not json'), null);
assert.equal(parseActivePointer(''), null);

// --- slugify ----------------------------------------------------------------
assert.equal(slugifyStationName('Late Night FM'), 'late-night-fm');
assert.equal(slugifyStationName('SUB/WAVE'), 'sub-wave');
assert.equal(slugifyStationName('  ***  '), 'station'); // nothing usable → fallback
assert.equal(slugifyStationName('a'.repeat(60)), 'a'.repeat(41)); // capped to the RE max
assert.ok(STATION_ID_RE.test(slugifyStationName('Ünïcode Béats!!')));

// --- duplicate allowlist (spec §5) ------------------------------------------
// copy: station identity + derived config
for (const f of [
  'settings.json', 'secrets.env',
  'schedule.json', 'jingles.m3u', 'jingles.json', 'beds.json', 'bed.mp3',
  'voices', 'persona-avatars', 'jingles', 'beds', 'skills', 'sfx',
  'liquidsoap_crossfade.txt', 'liquidsoap_station_name.txt',
  'icecast_listener_auth.txt', 'themes', 'sfx.json',
]) assert.equal(duplicateAction(f), 'copy', f);
// Credentials and source-specific data must be configured for the new station.
for (const f of ['setup-config.json', 'library.db', 'moods.json', 'playlist-recipes.json'])
  assert.equal(duplicateAction(f), 'skip');
// skip: runtime + listener history + everything unknown (allowlist default)
for (const f of [
  'session.json', 'sessions', 'logs', 'archive', 'queue.json', 'show-preparations.json',
  'recent-plays.json', 'now-playing.json', 'jingle-playing.json',
  'bed-playing.json', 'listeners.jsonl', 'audience.json', 'likes.json',
  'seen-curiosity.json', 'next.txt', 'jingle-now.txt', 'say.txt', 'intro.txt', 'sfx.txt',
  'auto.m3u', 'library.db-wal', 'library.db-shm', 'station.json',
  'settings.json.bak-pre-ollama', 'some-future-file.xyz',
]) assert.equal(duplicateAction(f), 'skip', f);

// --- conversion classification (spec §6) --------------------------------------
for (const f of ['stations', 'icecast-secrets.env', 'hf-cache', 'analyze-tmp', 'lost+found', 'router'])
  assert.equal(conversionAction(f), 'keep', f);
for (const f of ['settings.json', 'library.db', 'jingles', 'archive', 'session.json', 'show-preparations.json'])
  assert.equal(conversionAction(f), 'move', f);
// `logs` is split (#2349): liquidsoap's radio.log, which the AIO links and
// compose mounts at the root, stays; the station's own history moves with it.
assert.equal(conversionAction('logs'), 'split');
// Only the stem cache is linked in place, and only because it is another mount.
assert.equal(conversionLinksInPlace('stems', 'EBUSY'), true);
assert.equal(conversionLinksInPlace('stems', 'EXDEV'), true);
assert.equal(conversionLinksInPlace('stems', 'EACCES'), false);
assert.equal(conversionLinksInPlace('stems', undefined), false);
assert.equal(conversionLinksInPlace('voices', 'EBUSY'), false);
// A relocated cache moves whole into its station segment, bar the segment's parent.
assert.equal(relocatedStemsAction('stations'), 'keep');
for (const f of ['track-1', '.subwave-stems', '.orphans']) assert.equal(relocatedStemsAction(f), 'move', f);
for (const f of ['radio.log', 'radio.log.old', '.write-probe', 'web-dev.log', 'web-dev.pid'])
  assert.equal(conversionLogAction(f), 'keep', f);
for (const f of [
  'events-2026-11-15.jsonl', 'requests.log', 'subsonic.log', 'picks.log', 'llm-debug.log',
  'radio.logx', 'my-radio.log', 'web-dev.log.1',
]) assert.equal(conversionLogAction(f), 'move', f);

console.log('stations-pure.test: OK');
