// The two reads of the week: the listeners' GET /schedule and the dashboard's
// GET /shows/takeover. A Sub/Show that draws its host per episode stores a
// placeholder persona, and neither read may name it.
//
// Run: npm test -- programme-reads
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-programme-reads-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'reads';
process.env.ADMIN_PASS = 'reads-password';
const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { showSchema } = await import('../src/schemas/show.js');
const { router: publicRouter } = await import('../src/routes/public.js');
const { router: showsRouter } = await import('../src/routes/shows.js');

const station = await settings.load();
const first = { ...station.personas[0], id: 'p_first', name: 'First', soul: 'a private prompt' };
const second = { ...station.personas[0], id: 'p_second', name: 'Second' };
station.personas = [first, second];
const show = (id: string, extra: object) => ({
  ...showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null }).parse({ name: id, personaId: 'p_first', ...extra }), id });
station.shows = [
  show('s_plain', { guestPersonaIds: ['p_second'] }),
  show('s_random', { guestPersonaIds: ['p_second'], generation: { mode: 'generated', template: 'dj-choice', hostMode: 'random', guestMode: 'random', guestCount: { min: 0, max: 1 } } }),
  show('s_fixed', { guestPersonaIds: ['p_second'], generation: { mode: 'generated', template: 'dj-choice', hostMode: 'fixed', guestMode: 'fixed' } }),
] as never;
station.schedule[1][9] = 's_plain';
station.schedule[1][10] = 's_random';

const app = express();
app.use(publicRouter, showsRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const headers = { Authorization: `Basic ${Buffer.from('reads:reads-password').toString('base64')}` };
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await removeTempDir(root);
});
type Read = { shows: { id: string; personaId: string; guestPersonaIds?: string[] }[]; personas: object[]; schedule: unknown };
const byId = (body: Read, id: string) => body.shows.find(s => s.id === id)!;

test('listeners are never given a placeholder host or guests; fixed ones keep theirs', async () => {
  const body = await (await fetch(`${base}/schedule`)).json() as Read;
  assert.equal(byId(body, 's_plain').personaId, 'p_first');
  assert.deepEqual(byId(body, 's_plain').guestPersonaIds, ['p_second']);
  assert.equal(byId(body, 's_random').personaId, '', 'a string still, for clients that expect one');
  assert.deepEqual(byId(body, 's_random').guestPersonaIds, []);
  assert.equal(byId(body, 's_fixed').personaId, 'p_first');
  assert.deepEqual(byId(body, 's_fixed').guestPersonaIds, ['p_second']);
});

test('the dashboard read carries the week and host names its widgets draw, and no prompt', async () => {
  assert.equal((await fetch(`${base}/shows/takeover`)).status, 401);
  const res = await fetch(`${base}/shows/takeover`, { headers });
  const body = await res.json() as Read;
  assert.deepEqual(body.schedule, station.schedule);
  assert.deepEqual(body.personas, [{ id: 'p_first', name: 'First' }, { id: 'p_second', name: 'Second' }]);
  assert.equal(byId(body, 's_plain').personaId, 'p_first');
  assert.equal(byId(body, 's_random').personaId, '');
  assert.ok(!JSON.stringify(body).includes('a private prompt'));
});

test('a random host is named on the dashboard only while the show is the running takeover', async () => {
  const read = async () => byId(await (await fetch(`${base}/shows/takeover`, { headers })).json() as Read, 's_random').personaId;
  station.subShows = { ...station.subShows, eligibleHostPersonaIds: ['p_second'] };
  for (const day of Object.values(station.schedule) as (string | null)[][]) day.fill('s_random');
  assert.equal(settings.resolveActiveShow()?.persona?.id, 'p_second', 'on air in its slot');
  assert.equal(await read(), '', 'its other slots today draw their own host');
  station.scheduleOverride = { showId: 's_random', startedAt: Date.now() - 1000, expiresAt: Date.now() + 60_000 };
  assert.equal(await read(), 'p_second');
  station.scheduleOverride = null;
});
