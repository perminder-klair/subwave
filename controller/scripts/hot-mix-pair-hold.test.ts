// A DJ Hot Mix show holds its pairs whatever transitions.pairDrain says
// (queue.pairDrainActive): every seam is planned for a known pair, whoever
// presents. Any other show keeps the switch, and stem mixes honour it on a Hot
// Mix show too.
// Run: npm test -- hot-mix-pair-hold
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-pair-hold-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { queue } = await import('../src/broadcast/queue.js');
const { newStyleStandDown } = await import('../src/broadcast/regular-stem-mode.js');

await settings.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
after(() => removeTempDir(root));

test('a Hot Mix show holds its pairs whatever the switch says', () => {
  const saved = settings.get();
  const holds = (hotMix: boolean, djMode: boolean, pairDrain: boolean) => {
    const now = Date.now();
    setCache({
      ...saved,
      personas: saved.personas.map((persona: object) => ({ ...persona, djMode })),
      transitions: { ...saved.transitions, pairDrain, stemMixes: true },
      shows: [{ id: 'hour', name: 'Hour', hotMix: { enabled: hotMix } }],
      scheduleOverride: { showId: 'hour', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
    } as never);
    return queue.pairDrainActive();
  };
  try {
    assert.equal(holds(true, true, false), true, 'its seams are planned for a known pair');
    assert.equal(newStyleStandDown(), 'pair-drain-off', 'stem mixes still honour the switch');
    assert.equal(holds(true, false, false), true, 'whoever presents it');
    assert.equal(holds(false, true, false), false, 'any other show keeps the switch');
    assert.equal(holds(false, true, true), true);
    assert.equal(holds(false, false, true), false);
  } finally {
    setCache(saved);
  }
});
