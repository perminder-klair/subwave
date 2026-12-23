// The admin Run tab's "Discogs tags for the whole library" reaches the tagger:
// POST /tag-library forwards `discogsBackfill` through broadcast/tagger.ts as
// --discogs-backfill, only for an explicit true and only with the enrich step
// (the pass runs inside it), and a run without the field stays as it was.
// The pass's side of the flag is in discogs-tags-scope.test.ts.
// Run: npm test -- discogs-backfill-flag
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import type { Server } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

const STATE = createTempDir(join(tmpdir(), 'subwave-discogs-backfill-flag-'));
process.env.STATE_DIR = STATE;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
// Nothing in this test may reach a real music server or mixer.
// It answers every call with an error at once (test-utils/http.ts).
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const started: string[][] = [];
const spawn = cp.spawn;
cp.spawn = ((command: string, args: readonly string[], opts: cp.SpawnOptions) => {
  if (command === 'npx' && opts?.cwd === '/app') {
    started.push([...args]);
    return spawn(process.execPath, ['-e', 'process.exit(0)'], { ...opts, cwd: STATE });
  }
  return spawn(command, args, opts);
}) as typeof cp.spawn;
syncBuiltinESMExports();

const t = await import('../src/broadcast/tagger.js');
const express = (await import('express')).default;
const jingles = await import('../src/routes/jingles.js');

let server: Server;
let base = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(jingles.router);
  server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await removeTempDir(STATE);
});

// One run through the route: whether it spawned with the flag.
async function backfills(body: unknown): Promise<boolean> {
  const res = await fetch(`${base}/tag-library`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  for (let i = 0; i < 400 && t.tagger.running; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(t.tagger.running, false);
  return (started.at(-1) as string[]).includes('--discogs-backfill');
}

test('POST /tag-library forwards the whole-library Discogs lookup', async () => {
  assert.equal(await backfills({}), false, 'a plain run stays as it was');
  assert.equal(await backfills({ discogsBackfill: true }), true);
  assert.equal(await backfills({ discogsBackfill: true, enrich: true, tagMoods: false }), true);
});

test('only an explicit true counts, and never without the enrich step', async () => {
  assert.equal(await backfills({ discogsBackfill: 'true' }), false);
  assert.equal(await backfills({ discogsBackfill: 1 }), false);
  assert.equal(await backfills({ discogsBackfill: true, enrich: false }), false, '--skip-enrich runs no Discogs pass');
});
