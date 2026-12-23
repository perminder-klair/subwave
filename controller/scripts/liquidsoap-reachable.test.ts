// The real mixer liveness probe (broadcast/liquidsoap-control.ts
// isLiquidsoapReachable), which restartLiquidsoap trusts as proof a restart
// landed: a port that stops accepting reads as down. library-mount.test.ts
// replaces it with _setMixerReachableForTests so its fake mixer never closes a
// port and binds the number again (#2576); this file keeps the probe itself
// pinned.
//
// The port is bound once with listen(0) and closed once, never bound again (the
// runner's port rule, scripts/run-tests.ts). The down read comes right after
// the close; another process taking the freed number in that instant would
// read as up, which is the one way this can fail spuriously.
//
// Run: npm test -- liquidsoap-reachable
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import test from 'node:test';

const sockets = new Set<Socket>();
const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('error', () => {});
  socket.on('close', () => sockets.delete(socket));
});
await new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    server.off('error', reject);
    resolve();
  });
});
const address = server.address();
if (!address || typeof address === 'string') throw new Error('no TCP port');

process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(address.port);
const { isLiquidsoapReachable } = await import('../src/broadcast/liquidsoap-control.js');

test('a port that accepts is up, and one that stopped is down', async () => {
  assert.equal(await isLiquidsoapReachable(), true);

  for (const socket of sockets) socket.destroy();
  await new Promise<void>(resolve => server.close(() => resolve()));

  const started = Date.now();
  assert.equal(await isLiquidsoapReachable(), false);
  assert.ok(Date.now() - started < 800, 'a refusal is read at once, not waited out');
});
