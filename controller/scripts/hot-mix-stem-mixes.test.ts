// show.hotMix.stemMixes: whether a stem mix may take the seam into a Hot Mix
// show's track when the show can't beat-match the pair. Driven through the real
// drain with the renderer stubbed.

import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-stems-'));
process.env.STATE_DIR = root;
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
// No music server: the pair's ReplayGain lookup fails fast instead of on DNS.
process.env.NAVIDROME_URL = 'http://127.0.0.1:9';
const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { stemMixesAllowedIn } = await import('../src/broadcast/regular-stem-mode.js');
const { repairHotMix, showSchema } = await import('../src/schemas/show.js');
const { config } = await import('../src/config.js');

const q = queue as any;
q.persist = () => {};
q.persistNow = async () => {};
q.verifyPushResolved = async () => {};
let renders: string[] = [];
q._renderBlend = async (_out: any, incoming: any) => { renders.push(incoming.id); return null; };
q._renderStemBeats = async (_out: any, incoming: any) => { renders.push(`beats:${incoming.id}`); return null; };

const poll = setInterval(() => { if (existsSync(config.liquidsoap.queueFile)) rmSync(config.liquidsoap.queueFile, { force: true }); }, 5);

const HOT = { id: 's_hot', name: 'Hot', hotMix: { enabled: true, maxStepPct: 3 } };
const HOT_STEMS = { ...HOT, hotMix: { ...HOT.hotMix, stemMixes: true } };
const PLAIN = { id: 's_plain', name: 'Plain' };
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  qid: `q-${id}`, track: { id, title: id, artist: 'x', duration: 240 }, requestedBy: null, sent: false,
  confirmedInLiquidsoap: false, queuedAt: new Date().toISOString(), ...extra,
}) as any;

async function drain(show: unknown, beatMatched = false): Promise<string[]> {
  renders = [];
  q.selectionShow = () => show;
  // The planner is not under test: a matched pair carries its plan, a refused one doesn't.
  q.planHotMixSeam = async (item: any) => { if (beatMatched) item.mixOut = { id: 'm', leadSec: 20, endSec: 230 }; };
  queue.current = { ...row('A'), sent: true, startedAt: new Date(Date.now() - 130_000).toISOString() };
  queue.upcoming = [row('B'), row('C')];
  queue.senderBusy = false;
  await queue.drainToLiquidsoap();
  return renders.filter(id => id === 'C' || id === 'beats:C');
}

beforeEach(async () => {
  await settings.load();
  // A DJ-mode persona holds the pair, which every stem render needs.
  await settings.update({ personas: settings.get().personas.map((p: any) => ({ ...p, djMode: true })) } as never);
  await settings.update({ transitions: { stemMixes: true, pairDrain: true }, audio: { wholeTrackBeatGrids: true } } as never);
});
after(async () => {
  queue.upcoming = [];
  queue.current = null;
  clearInterval(poll);
  await removeTempDir(root);
});

test('off, a Hot Mix show never asks for a stem mix, and other shows still do', async () => {
  assert.deepEqual(await drain(HOT), []);
  assert.ok((await drain(PLAIN)).includes('C'));
  assert.ok((await drain(null)).includes('C'), 'no show on air');
});

test('on, a pair the show cannot beat-match may take one, a matched pair never', async () => {
  assert.ok((await drain(HOT_STEMS)).includes('C'));
  assert.deepEqual(await drain(HOT_STEMS, true), []);
});

test('the block stores the switch only when it is on, and only a true turns it on', () => {
  assert.equal(stemMixesAllowedIn(HOT as never), false);
  assert.equal(stemMixesAllowedIn(HOT_STEMS as never), true);
  assert.equal(stemMixesAllowedIn(PLAIN as never), true);
  assert.equal(repairHotMix({ enabled: true, stemMixes: true }).stemMixes, true);
  for (const off of [undefined, false, null, 'yes', 1]) assert.equal('stemMixes' in repairHotMix({ enabled: true, stemMixes: off }), false);
  const save = (stemMixes: unknown) => showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null })
    .parse({ id: 's_abc123', name: 'Hot', topic: 'x', personaId: 'p1', hotMix: { enabled: true, stemMixes } }).hotMix as Record<string, unknown>;
  assert.equal(save(true).stemMixes, true);
  assert.equal('stemMixes' in save(false), false);
  assert.equal('stemMixes' in save(undefined), false);
});
