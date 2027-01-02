// A Hot Mix row the operator moves is taken back from the mixer and sent again.
// Its plan was made with the song that followed it then, so nothing of that plan
// may go out with it: not the pair id, not the early cut, not the old overlap.
//
// Run: npm test -- hot-mix-reorder

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
let djQueue: { rid: string; id: string }[] = [];
const mixer = createServer(s => s.once('data', d => {
  const cmd = d.toString().trim(); let reply = 'OK';
  if (cmd === 'dj_queue.queue') reply = djQueue.map(e => e.rid).join(' ');
  else if (cmd.startsWith('request.metadata ')) { const e = djQueue.find(x => x.rid === cmd.split(' ')[1]); reply = e ? `subsonic_id="${e.id}"` : ''; }
  else if (cmd.startsWith('dj_queue_remove ')) { const at = djQueue.findIndex(x => x.rid === cmd.split(' ')[1]); if (at >= 0) djQueue.splice(at, 1); else reply = 'NOT_FOUND'; }
  s.end(`${reply}\r\nEND\r\n`);
}));
await new Promise<void>(r => mixer.listen(0, '127.0.0.1', r));
process.env.LIQUIDSOAP_HOST = '127.0.0.1'; process.env.LIQUIDSOAP_PORT = String((mixer.address() as any).port);
const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-reorder-')); process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = await failingMusicServer();
const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { updateWithHotMix } = await import('./test-utils/hot-mix-show.js');
const { storeSteadyTrack } = await import('./test-utils/hot-mix-track.js');
const q = queue as any; q.persist = () => {}; q.persistNow = async () => {}; q.verifyPushResolved = async () => {};
await settings.load(); await library.load();
for (const [id, bpm] of [['a', 120], ['b', 121], ['c', 122], ['x', 120]] as const) await storeSteadyTrack(id, bpm);
const sent: string[] = [];
const poll = setInterval(() => { if (!existsSync(config.liquidsoap.queueFile)) return; const t = readFileSync(config.liquidsoap.queueFile, 'utf8'); sent.push(t); const id = /subsonic_id="(\w+)"/.exec(t)?.[1]; if (id) djQueue.push({ rid: `r${sent.length}`, id }); rmSync(config.liquidsoap.queueFile, { force: true }); }, 5);
after(async () => { clearInterval(poll); queue.upcoming = []; queue.current = null; library.shutdown(); mixer.close(); await removeTempDir(root); });
async function show(hot: boolean) {
  const now = Date.now();
  await updateWithHotMix({ audio: { wholeTrackBeatGrids: true }, transitions: { pairDrain: true, stemMixes: false },
    personas: settings.get().personas.map((p: object) => ({ ...p, djMode: true })),
    shows: [{ id: 's_mix', name: 'N', personaId: settings.get().personas[0].id, ...(hot ? { hotMix: { enabled: true, phraseMix: false } } : {}) }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 } } as never);
}
const row = (id: string, x: object = {}) => ({ qid: `q-${id}`, track: { id, title: id, artist: `Act ${id}`, album: id, duration: 300 }, requestedBy: 'studio', operator: true, sent: false, confirmedInLiquidsoap: false, queuedAt: new Date().toISOString(), ...x }) as any;
Object.assign(q, { _hotMixStretchBuilt: async () => true, _hotMixSafeBuilt: async () => true, _hotMixPotsBuilt: async () => true, _hotMixSource: () => null });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const key = (s: string, k: string) => new RegExp(`${k}="([^"]*)"`).exec(s)?.[1];

// x is on air, a and b are queued and planned together, and a is in the mixer.
async function handedOver() {
  sent.length = 0;
  djQueue = [];
  await show(true);
  queue.current = row('x', { sent: true, startedAt: new Date(Date.now() - 100_000).toISOString() });
  queue.upcoming = [row('a'), row('b')];
  q.senderBusy = false;
  await queue.drainToLiquidsoap();
  await wait(60);
  const a = queue.upcoming[0] as any;
  assert.ok(a.sent && a.mixOut, 'a went out planned into b');
  assert.ok(key(sent[0], 'liq_mix_out'), 'and its hand-off said so');
  return a;
}

test('a row moved behind its partner is sent again with none of the old plan', async () => {
  const a = await handedOver();
  const moved = await queue.moveUpcoming('q-b', 'next', queue.queueRevision());
  assert.equal((moved as any).ok, true);
  await wait(50);
  await queue.drainToLiquidsoap(true);
  await wait(100);
  const again = sent.slice(1).find(s => key(s, 'subsonic_id') === 'a');
  assert.ok(again, 'a went to the mixer again');
  for (const stamp of ['liq_mix_out', 'liq_safe_out', 'liq_cue_out']) {
    assert.equal(key(again, stamp), undefined, `${stamp} names a seam that no longer exists`);
  }
  assert.ok(!a.mixOut && !a.safeOut && a.crossSecBeforeSeam === undefined);
});

test('a row taken back keeps its way in, which its unchanged predecessor still plays', async () => {
  const a = await handedOver();
  a.mixIn = { id: 'x-a' };
  await q.takeBackForResend(a);
  assert.deepEqual(a.mixIn, { id: 'x-a' });
  assert.ok(!a.mixOut && !a.safeOut && a.crossSecBeforeSeam === undefined);
});
