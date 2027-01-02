// The Dash layout's round trip, its refusals, and a file nobody can read.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test, { after } from 'node:test';

process.env.ADMIN_USER = 'dash-test';
process.env.ADMIN_PASS = 'dash-test-password';
const express = (await import('express')).default;
const { STATE_DIR } = await import('../src/config.js');
const { INCLUDE_FILES } = await import('../src/backup/zip.js');
const { router } = await import('../src/routes/dash-layout.js');
const app = express();
app.use(express.json(), router);
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dash/layout`;
const Authorization = 'Basic ' + Buffer.from('dash-test:dash-test-password').toString('base64');
const file = path.join(STATE_DIR, 'dash-layout.json');
after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

const read = async () => (await fetch(url, { headers: { Authorization } })).json();
const save = (layout: unknown) => fetch(url, {
  method: 'PUT', headers: { Authorization, 'content-type': 'application/json' }, body: JSON.stringify({ layout }),
});
const LAYOUT = { widgets: [{ id: 'steer', size: 'large' }, { id: 'from-a-newer-release', size: 'small' }], phone: ['from-a-newer-release', 'steer'] };

test('both routes need the admin', async () => {
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"layout":null}' })).status, 401);
});

test('a station that never changed its Dash has no layout', async () => {
  assert.deepEqual(await read(), { layout: null });
  assert.ok(!existsSync(file));
});

test('a layout is kept whole, widgets this release does not know included', async () => {
  assert.equal((await save(LAYOUT)).status, 200);
  assert.deepEqual(await read(), { layout: LAYOUT });
});

test('a bad layout is refused and the stored one stays', async () => {
  for (const bad of [
    { ...LAYOUT, widgets: [LAYOUT.widgets[0], LAYOUT.widgets[0]] },
    { ...LAYOUT, phone: ['steer', 'steer'] },
    { ...LAYOUT, widgets: [{ id: 'steer', size: 'huge' }] },
    { ...LAYOUT, widgets: [{ id: '../settings', size: 'full' }] },
    { widgets: [] },
    'full',
  ]) assert.equal((await save(bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual(await read(), { layout: LAYOUT });
});

test('saves sent together land in turn, the last one kept', async () => {
  await Promise.all([1, 2, 3].map(n => save({ widgets: [{ id: `w${n}`, size: 'full' }], phone: null })));
  const { layout } = await read() as { layout: { widgets: unknown[] } };
  assert.equal(layout.widgets.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), layout);
});

test('a save from a layout that has changed since is refused with the one there now', async () => {
  const send = (body: unknown) => fetch(url, {
    method: 'PUT', headers: { Authorization, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const one = { widgets: [{ id: 'one', size: 'full' }], phone: null };
  const two = { widgets: [{ id: 'two', size: 'full' }], phone: null };
  await save(null);
  // Two editors opened on the same page: one save lands, whichever is first.
  const both = await Promise.all([send({ layout: one, base: null }), send({ layout: two, base: null })]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  const { layout: held } = await read() as { layout: unknown };
  const refused = await both.find(r => r.status === 409)!.json() as { layout: unknown };
  assert.deepEqual(refused.layout, held);
  // From the layout it was told of, whatever order its keys come in, it lands.
  const { widgets, phone } = held as typeof one;
  const reordered = { phone, widgets: widgets.map(({ id, size }) => ({ size, id })) };
  assert.equal((await send({ layout: LAYOUT, base: reordered })).status, 200);
  assert.equal((await send({ layout: null, base: null })).status, 409);
  assert.deepEqual(await read(), { layout: LAYOUT });
});

test('a reset goes back to no file', async () => {
  assert.equal((await save(null)).status, 200);
  assert.deepEqual(await read(), { layout: null });
  assert.ok(!existsSync(file));
});

test('an unreadable file reads as the default and is set aside, never written over', async () => {
  writeFileSync(file, '{"widgets": [');
  assert.deepEqual(await read(), { layout: null });
  assert.equal((await save(LAYOUT)).status, 200);
  const kept = readdirSync(STATE_DIR).find(f => f.startsWith('dash-layout.json.corrupt-'));
  assert.ok(kept);
  assert.equal(readFileSync(path.join(STATE_DIR, kept), 'utf8'), '{"widgets": [');
  assert.deepEqual(await read(), { layout: LAYOUT });
});

test('the layout is in the backup', () => {
  assert.ok((INCLUDE_FILES as readonly string[]).includes('dash-layout.json'));
});
