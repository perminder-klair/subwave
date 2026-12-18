// The DJ Hot Mix capability probes: each telnet name the controller asks is
// one radio.liq registers, the answer is read as a plain true/false, and
// every other reply (an older mixer's "unknown command", no mixer) fails
// closed. Run: npm test -- hotmix-capability
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const RADIO_LIQ = readFileSync(join(here, '..', '..', 'liquidsoap', 'radio.liq'), 'utf8');

const COMMANDS = ['hotmix_status', 'hotmix_bass', 'hotmix_pots', 'hotmix_safe'];
const REPLIES = [
  ['true', 'true\nEND\n', true],
  ['false', 'false\nEND\n', false],
  ['an older mixer', 'ERROR: unknown command, type "help" to get a list of commands.\nEND\n', false],
  ['an empty reply', '', false],
] as const;

// Each probe caches its answer, so every round loads its own copy of the
// module, and the mixer gives each command a different reply per round.
let round = 0;
const asked: string[] = [];
const mixer = createServer(socket => socket.once('data', data => {
  const command = data.toString().trim();
  asked.push(command);
  socket.end(REPLIES[(COMMANDS.indexOf(command) + round) % REPLIES.length][1]);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const address = mixer.address();
if (!address || typeof address === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(address.port);

after(async () => {
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
});

type Control = typeof import('../src/broadcast/liquidsoap-control.js');
const probesOf = (c: Control) => [c.hotMixStretchBuilt, c.hotMixBassBuilt, c.hotMixPotsBuilt, c.hotMixSafeBuilt];

for (const command of COMMANDS) {
  test(`radio.liq registers ${command}`, () => {
    assert.match(RADIO_LIQ, new RegExp(`server\\.register\\(\\s*"${command}"`));
  });
}

for (let r = 0; r < REPLIES.length; r++) {
  test(`Hot Mix probes, round ${r}: each reply read as true only when it says true`, async () => {
    round = r;
    asked.length = 0;
    const control: Control = await import(`../src/broadcast/liquidsoap-control.js?round=${r}`);
    const probes = probesOf(control);
    for (let k = 0; k < probes.length; k++) {
      const [name, , expected] = REPLIES[(k + r) % REPLIES.length];
      assert.equal(await probes[k](), expected, `${COMMANDS[k]} answering ${name}`);
    }
    assert.deepEqual(asked, COMMANDS);
    // Cached: a second read asks the mixer nothing.
    for (const probe of probes) await probe();
    assert.equal(asked.length, COMMANDS.length);
  });
}

test('an unreachable mixer fails closed', async () => {
  const closed = createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = (closed.address() as { port: number }).port;
  await new Promise<void>(resolve => closed.close(() => resolve()));
  process.env.LIQUIDSOAP_PORT = String(port);
  const fresh = '../src/broadcast/liquidsoap-control.js?unreachable';
  const control: Control = await import(fresh);
  for (const [k, probe] of probesOf(control).entries()) assert.equal(await probe(), false, COMMANDS[k]);
});
