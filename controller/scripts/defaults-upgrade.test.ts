// Recommended defaults an upgrade turns on (settings/defaults-upgrade.ts):
// silence trim, equal-power crossfades, tail readings from the curve and
// energy fill-in are on by default, and a station that has already saved (so
// stores each as an explicit `false`) is switched on once, saved at boot,
// after which an operator's "off" sticks. The audible fade end stays opt-in.
// Voice levelling is on only for a station that has never saved.
//
// Run: `npm test -- defaults-upgrade`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(path.join(tmpdir(), 'subwave-defaults-upgrade-'));
const { STATE_DIR } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { LIQ_EQUAL_POWER_CROSSFADE_PATH } = await import('../src/settings/liquidsoap.js');
const U = await import('../src/settings/defaults-upgrade.js');

const SETTINGS = path.join(STATE_DIR, 'settings.json');

// A station saved before the upgrade: every section whole, the four off.
const savedBefore = {
  silenceTrim: { enabled: false, minGapMs: 1500 },
  transitions: { equalPowerCrossfade: false, fadeAudibleEnd: false, tailFromCurve: false },
  embedding: { audioEnergy: { fillEmpty: false, overruleLlm: false } },
  tts: { enabled: true, voiceLevelling: false },
};

async function coldLoad(stored: object | null) {
  if (stored) writeFileSync(SETTINGS, JSON.stringify(stored));
  else rmSync(SETTINGS, { force: true });
  setCache(null);
  await settings.load();
  return settings.get();
}

function four(s: { silenceTrim: { enabled: boolean }; transitions: Record<string, boolean>; embedding: { audioEnergy: { fillEmpty: boolean } } }) {
  return [
    s.silenceTrim.enabled,
    s.transitions.equalPowerCrossfade,
    s.transitions.tailFromCurve,
    s.embedding.audioEnergy.fillEmpty,
  ];
}

test('a revision lists what it turns on; a station past it has nothing pending', () => {
  assert.equal(U.DEFAULTS_REVISION, 1);
  assert.equal(U.pendingTurnOn(0).length, 4);
  assert.ok(!U.pendingTurnOn(0).some(p => p.join('.') === 'transitions.fadeAudibleEnd'), 'the audible fade end stays opt-in');
  assert.deepEqual(U.pendingTurnOn(1), []);
  for (const bad of [undefined, -1, 1.5, '1', null]) assert.equal(U.storedDefaultsRevision({ defaultsRevision: bad }), 0, String(bad));
  assert.equal(U.storedDefaultsRevision({ defaultsRevision: 1 }), 1);
});

test('a saved station is switched on, saved once at boot, and told so', async () => {
  const s = await coldLoad(savedBefore);
  assert.deepEqual(four(s), [true, true, true, true], 'on in memory at load');
  assert.equal(s.transitions.fadeAudibleEnd, false, 'the audible fade end is left as stored');
  assert.equal(s.tts.voiceLevelling, false, 'a stored voice mix is kept');
  const line = await settings.applyPendingDefaultsUpgrade();
  assert.match(line ?? '', /silence trim.*equal-power/);
  const disk = JSON.parse(readFileSync(SETTINGS, 'utf8'));
  assert.equal(disk.defaultsRevision, 1);
  assert.deepEqual(four(disk), [true, true, true, true], 'written to settings.json');
  assert.equal(disk.transitions.fadeAudibleEnd, false);
  assert.equal(readFileSync(LIQ_EQUAL_POWER_CROSSFADE_PATH, 'utf8'), 'true', 'and to the mixer file');
  assert.equal(await settings.applyPendingDefaultsUpgrade(), null, 'once');
});

test('an operator who turns one off keeps it off through a restart', async () => {
  await coldLoad(savedBefore);
  await settings.applyPendingDefaultsUpgrade();
  await settings.update({ silenceTrim: { enabled: false }, transitions: { equalPowerCrossfade: false } } as never);
  const s = await coldLoad(JSON.parse(readFileSync(SETTINGS, 'utf8')));
  assert.equal(s.silenceTrim.enabled, false);
  assert.equal(s.transitions.equalPowerCrossfade, false);
  assert.equal(s.transitions.tailFromCurve, true);
  assert.equal(await settings.applyPendingDefaultsUpgrade(), null);
});

test('a station that never saved takes the defaults, voice levelling included, and writes nothing', async () => {
  const s = await coldLoad(null);
  assert.deepEqual(four(s), [true, true, true, true]);
  assert.equal(s.transitions.fadeAudibleEnd, false);
  assert.equal(s.tts.voiceLevelling, true);
  assert.equal(s.defaultsRevision, 1);
  assert.equal(await settings.applyPendingDefaultsUpgrade(), null);
  assert.equal(existsSync(SETTINGS), false, 'boot does not create settings.json');
});

test('a station that saved before voice levelling existed keeps it off', async () => {
  const { voiceLevelling: _v, ...tts } = savedBefore.tts;
  const s = await coldLoad({ ...savedBefore, tts });
  assert.equal(s.tts.voiceLevelling, false);
  const malformed = await coldLoad({ ...savedBefore, tts: { ...tts, voiceLevelling: 'yes' } });
  assert.equal(malformed.tts.voiceLevelling, false);
});

test("a new station's seed file (its name alone) is not a save", async () => {
  const s = await coldLoad({ station: { name: 'Night Shift' } });
  assert.equal(s.tts.voiceLevelling, true);
  assert.equal(await settings.applyPendingDefaultsUpgrade(), null);
  assert.equal(JSON.parse(readFileSync(SETTINGS, 'utf8')).defaultsRevision, undefined, 'left as it was');
});

test('the revision cannot be set through a settings patch', async () => {
  await coldLoad(savedBefore);
  await settings.applyPendingDefaultsUpgrade();
  await settings.update({ defaultsRevision: 0 } as never).catch(() => {});
  setCache(null);
  await settings.load();
  assert.equal(settings.get().defaultsRevision, 1);
  assert.equal(await settings.applyPendingDefaultsUpgrade(), null);
});
