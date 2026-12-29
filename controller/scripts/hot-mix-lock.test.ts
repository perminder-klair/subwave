// DJ Hot Mix cannot be turned on yet: the planner and the picks read a show's
// `hotMix` block, and no way in accepts one.
//   - a save through settings.update, a hand-edited schedule.json on a cold
//     load, and both show parsers drop the block, so hotMixOf is null;
//   - nothing writes the mixer's liquidsoap_hotmix.txt;
//   - with the block injected the same show does read as on, so the null above
//     is the lock, not a reader that never answers.
// Run: npm test -- hot-mix-lock
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-lock-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { updateWithHotMix } = await import('./test-utils/hot-mix-show.js');
const { hotMixOf } = await import('../src/music/hot-mix-policy.js');
const { repairShowForLoad, showSchema } = await import('../src/schemas/show.js');
const { queue } = await import('../src/broadcast/queue.js');
const { requestsClosure } = await import('../src/util/requests-open.js');

const SCHEDULE = join(root, 'schedule.json');
const BLOCK = { enabled: true, maxStepPct: 4, curve: [{ at: 0, bpm: 120 }], closeRequests: true, phraseBars: 16, phraseMix: true, preferPhraseReady: true };

before(async () => {
  await settings.load();
  // No DJ mode: only a Hot Mix show could hold a pair here.
  await settings.update({ personas: settings.get().personas.map((p: object) => ({ ...p, djMode: false })) } as never);
});
after(() => removeTempDir(root));

const showOnAir = () => {
  const now = Date.now();
  return {
    shows: [{ id: 's_mix', name: 'Night Mix', topic: '', personaId: settings.get().personas[0].id, hotMix: BLOCK }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  };
};

function assertLocked(when: string) {
  const [saved] = settings.get().shows;
  assert.equal(saved?.name, 'Night Mix', `${when}: the show itself is kept`);
  assert.equal('hotMix' in saved, false, `${when}: no block on the show`);
  const onAir = settings.resolveActiveShow();
  assert.equal(onAir?.name, 'Night Mix', `${when}: it is on air`);
  assert.equal(hotMixOf(onAir), null, when);
  assert.equal(queue.pairDrainActive(), false, `${when}: no pair is held for it`);
  assert.deepEqual(requestsClosure({ disabledByEnv: false, stationEnabled: true, show: onAir }), { open: true }, `${when}: requests stay open`);
  assert.deepEqual(readdirSync(root).filter((f) => /hotmix/i.test(f)), [], `${when}: no mixer file`);
}

test('a show saved with the block comes back without it, in memory and on disk', async () => {
  const saved = await settings.update(showOnAir() as never);
  assert.equal(saved.requiresRestart, false);
  assertLocked('saved');
  assert.doesNotMatch(readFileSync(SCHEDULE, 'utf8'), /hotMix/);
});

test('a block written into schedule.json by hand is dropped on a cold load, and by the next save', async () => {
  const onDisk = JSON.parse(readFileSync(SCHEDULE, 'utf8'));
  onDisk.shows[0].hotMix = BLOCK;
  writeFileSync(SCHEDULE, JSON.stringify(onDisk));
  setCache(null);
  await settings.load();
  assertLocked('cold load');
  await settings.ensureLiquidsoapSettingsFile();
  await settings.update({ jingleRatio: settings.get().jingleRatio === 3 ? 4 : 3 });
  assertLocked('after a boot and a save');
  assert.doesNotMatch(readFileSync(SCHEDULE, 'utf8'), /hotMix/);
});

test('neither show parser knows the field', () => {
  const show = { name: 'Night Mix', personaId: 'p', hotMix: BLOCK };
  const parsed = showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null });
  for (const [how, raw] of [['save', show], ['load', repairShowForLoad(show, null)]] as const) {
    const r = parsed.safeParse(raw);
    assert.ok(r.success, how);
    assert.equal('hotMix' in r.data, false, how);
  }
});

test('the same show with the block injected does read as on', async () => {
  await updateWithHotMix(showOnAir());
  assert.equal(hotMixOf(settings.resolveActiveShow())?.maxStepPct, 4);
  assert.equal(queue.pairDrainActive(), true);
  assert.equal(existsSync(join(root, 'liquidsoap_hotmix.txt')), false, 'and still nothing writes the mixer file');
});
