// The voice engines' request timeouts and the mixer's port, mistyped. parseInt
// read "180s" as 180 ms and "abc" as NaN, which setTimeout fires at once, so a
// typo made to allow more time cut every line off instead.
//
// Run: npm test -- env-timeouts

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = createTempDir(join(tmpdir(), 'subwave-env-timeouts-'));
process.env.STATE_DIR = dir;

const VARS = {
  KOKORO_REQUEST_TIMEOUT_MS: '3 minutes',
  CHATTERBOX_REQUEST_TIMEOUT_MS: '180s',
  POCKET_TTS_REQUEST_TIMEOUT_MS: 'abc',
  LIQUIDSOAP_PORT: 'telnet',
};
Object.assign(process.env, VARS);

// Answers after longer than "3 minutes" read as 3 ms, and far inside the default.
const kokoroServer = await listen((_req, res) => {
  setTimeout(() => res.writeHead(200, { 'content-type': 'audio/wav' }).end('RIFF-a-spoken-line'), 250);
});
process.env.KOKORO_URL = kokoroServer.url;

const { envIssues } = await import('../src/util/env.js');
const kokoro = await import('../src/audio/kokoro.js');
await import('../src/audio/chatterbox.js');
await import('../src/audio/pocketTts.js');
await import('../src/broadcast/liquidsoap-control.js');

after(async () => {
  kokoroServer.server.closeAllConnections();
  await kokoroServer.close();
  await removeTempDir(dir);
});

test('a mistyped timeout still leaves the voice time to answer', async () => {
  const file = await kokoro.speak('hello');
  assert.equal(await readFile(file, 'utf8'), 'RIFF-a-spoken-line');
});

test('each mistyped value is reported with the default it fell back to', () => {
  const seen = Object.fromEntries(envIssues().filter(i => i.name in VARS).map(i => [i.name, i.usedInstead]));
  assert.deepEqual(seen, {
    KOKORO_REQUEST_TIMEOUT_MS: '180000',
    CHATTERBOX_REQUEST_TIMEOUT_MS: '180000',
    POCKET_TTS_REQUEST_TIMEOUT_MS: '120000',
    LIQUIDSOAP_PORT: '1234',
  });
});
