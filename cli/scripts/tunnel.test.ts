// The pure half of `subwave tunnel` (#2462, #2513): the container's docker
// argv, the rule for whether it still reaches Caddy, what repairTunnel() does
// about it, and the reading of the dashboard's hostnames out of cloudflared's
// log. The docker half was checked against real containers (see the PR):
// docker-compose.yml's tunnel network, a Caddy restart under a tunnel on it,
// a `compose down` while it runs, and a stopped one whose network was made
// again. These pin the decisions it rests on.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CADDY_CONTAINER,
  TUNNEL_CONTAINER,
  TUNNEL_NETWORK,
  reachesTunnelEdge,
  remakeAfterFailedStart,
  repairPlan,
  tunnelIngressServices,
  tunnelLink,
  tunnelLinkAdvice,
  tunnelNetworkAddress,
  tunnelRunArgs,
  namePrefix,
  tunnelNames,
  tunnelUpstream,
  type ContainerFacts,
  type TunnelStatus,
} from '../src/tunnel.ts';

const CADDY: ContainerFacts = { id: 'abc123', running: true, startedAt: '2026-12-07T10:00:00.000000000Z' };
const JOINED = `container:${CADDY.id}`;

test('the tunnel joins the tunnel network and dials Caddy by name', () => {
  for (const mode of ['quick', 'named'] as const) {
    const args = tunnelRunArgs(mode, tunnelUpstream(), 'https://radio.example.com');
    const net = args.indexOf('--network');
    assert.notEqual(net, -1, `${mode}: --network is set`);
    assert.equal(args[net + 1], TUNNEL_NETWORK);
    assert.ok(!args.includes('--add-host'), `${mode}: no --add-host`);
  }
  assert.equal(TUNNEL_NETWORK, 'sub-wave-tunnel-net');
  assert.equal(tunnelUpstream(), 'http://caddy:8080');
  // cloudflared's metrics default to 0.0.0.0 in a container.
  for (const mode of ['quick', 'named'] as const) {
    const args = tunnelRunArgs(mode, tunnelUpstream(), 'https://radio.example.com');
    const at = args.indexOf('--metrics');
    assert.notEqual(at, -1, `${mode}: --metrics is set`);
    assert.equal(args[at + 1], '127.0.0.1:20241');
    // A `tunnel` flag, so it goes before the subcommand (`run`) or `--url`.
    assert.ok(at > args.indexOf('tunnel') && at < args.lastIndexOf(mode === 'named' ? 'run' : '--url'));
  }
  const quick = tunnelRunArgs('quick', tunnelUpstream(), null);
  assert.equal(quick[quick.indexOf('--url') + 1], 'http://caddy:8080');
  // Only a named tunnel restarts by itself: depending on no container, it now
  // comes back after a reboot whenever docker gets to it.
  assert.ok(tunnelRunArgs('named', tunnelUpstream(), null).includes('unless-stopped'));
  assert.ok(!tunnelRunArgs('quick', tunnelUpstream(), null).includes('--restart'));
  // repairTunnel's one way back into Caddy's namespace, for a #2462 tunnel.
  const rejoin = tunnelRunArgs('named', tunnelUpstream(), null, `container:${CADDY_CONTAINER}`);
  assert.equal(rejoin[rejoin.indexOf('--network') + 1], 'container:sub-wave-caddy');
});

test('a name prefix gives the tunnel, Caddy and the tunnel network their own names', () => {
  const names = tunnelNames('station-b');
  assert.deepEqual(names, { container: 'station-b-tunnel', caddy: 'station-b-caddy', network: 'station-b-tunnel-net' });
  const args = tunnelRunArgs('named', tunnelUpstream(), 'https://radio.example.com', names.network, names.container);
  assert.equal(args[args.indexOf('--name') + 1], 'station-b-tunnel');
  assert.equal(args[args.indexOf('--network') + 1], 'station-b-tunnel-net');
  assert.equal(tunnelLink(names.network, { running: true, startedAt: null }, CADDY, names.network), 'attached');
  assert.equal(tunnelNetworkAddress({ [names.network]: { IPAddress: '10.217.250.4' } }, names.network), '10.217.250.4');
  assert.equal(reachesTunnelEdge('http://station-b-caddy:8080', names.caddy), true);
  assert.equal(reachesTunnelEdge('http://caddy:8080', names.caddy), true);
  assert.equal(reachesTunnelEdge('http://sub-wave-caddy:8080', names.caddy), false);
  // The default prefix keeps the names existing installs already have.
  assert.equal(tunnelNames('sub-wave').container, TUNNEL_CONTAINER);
  assert.equal(tunnelNames('sub-wave').network, TUNNEL_NETWORK);
  // The shell's prefix wins over .env, and the install's .env wins over the default.
  const before = { prefix: process.env.SUBWAVE_NAME_PREFIX, home: process.env.SUBWAVE_HOME };
  const home = mkdtempSync(join(tmpdir(), 'subwave-prefix-'));
  try {
    writeFileSync(join(home, '.env'), 'SUBWAVE_NAME_PREFIX=from-env\n');
    delete process.env.SUBWAVE_NAME_PREFIX;
    process.env.SUBWAVE_HOME = home;
    assert.equal(namePrefix(), 'from-env');
    assert.equal(tunnelNames().network, 'from-env-tunnel-net');
    process.env.SUBWAVE_NAME_PREFIX = 'station-b';
    assert.equal(namePrefix(), 'station-b');
    assert.equal(tunnelNames().container, 'station-b-tunnel');
  } finally {
    rmSync(home, { recursive: true, force: true });
    if (before.prefix === undefined) delete process.env.SUBWAVE_NAME_PREFIX;
    else process.env.SUBWAVE_NAME_PREFIX = before.prefix;
    if (before.home === undefined) delete process.env.SUBWAVE_HOME;
    else process.env.SUBWAVE_HOME = before.home;
  }
});

test('a tunnel on the tunnel network is attached, whatever Caddy is doing', () => {
  for (const tunnel of [{ running: true, startedAt: '2026-12-07T09:00:00Z' }, { running: false, startedAt: null }]) {
    assert.equal(tunnelLink(TUNNEL_NETWORK, tunnel, CADDY), 'attached');
    // Restarted after the tunnel, recreated, stopped or gone: none touches it.
    assert.equal(tunnelLink(TUNNEL_NETWORK, tunnel, { ...CADDY, id: 'def456', startedAt: '2026-12-08T00:00:00Z' }), 'attached');
    assert.equal(tunnelLink(TUNNEL_NETWORK, tunnel, { ...CADDY, running: false }), 'attached');
    assert.equal(tunnelLink(TUNNEL_NETWORK, tunnel, null), 'attached');
  }
});

test('Caddy\'s address on the tunnel network, read from docker inspect', () => {
  assert.equal(tunnelNetworkAddress({ 'sub-wave_default': { IPAddress: '172.23.0.5' }, [TUNNEL_NETWORK]: { IPAddress: '10.217.250.4' } }), '10.217.250.4');
  // A compose file from before #2513 leaves Caddy off it.
  assert.equal(tunnelNetworkAddress({ 'sub-wave_default': { IPAddress: '172.23.0.5' } }), null);
  assert.equal(tunnelNetworkAddress({ [TUNNEL_NETWORK]: { IPAddress: '' } }), null);
  assert.equal(tunnelNetworkAddress(null), null);
  assert.equal(tunnelNetworkAddress('nope'), null);
});

test('a #2462 tunnel reaches only the Caddy it joined, started since Caddy did', () => {
  const after = { running: true, startedAt: '2026-12-07T10:00:05Z' };
  assert.equal(tunnelLink(JOINED, after, CADDY), 'joined');
  // Started in the same instant: still Caddy's current namespace.
  assert.equal(tunnelLink(JOINED, { running: true, startedAt: CADDY.startedAt }, CADDY), 'joined');
});

test('a restarted Caddy (same id, later start) leaves a running tunnel detached', () => {
  // Measured: `docker restart` of Caddy keeps its id, and the tunnel stays
  // Running in the old namespace with nothing listening.
  const before = { running: true, startedAt: '2026-12-07T09:59:59Z' };
  assert.equal(tunnelLink(JOINED, before, CADDY), 'detached');
});

test('a recreated Caddy (new id) leaves the tunnel detached, running or not', () => {
  const recreated = { ...CADDY, id: 'def456' };
  assert.equal(tunnelLink(JOINED, { running: true, startedAt: '2026-12-07T11:00:00Z' }, recreated), 'detached');
  // `docker start` on it fails: the container it joined is gone.
  assert.equal(tunnelLink(JOINED, { running: false, startedAt: null }, recreated), 'detached');
});

test('a stopped #2462 tunnel joined to the current Caddy is joined: starting it joins the live namespace', () => {
  assert.equal(tunnelLink(JOINED, { running: false, startedAt: '2026-12-07T09:00:00Z' }, CADDY), 'joined');
});

test('no Caddy, a stopped Caddy, or an unreadable start time is detached, never joined', () => {
  const on = { running: true, startedAt: '2026-12-07T10:00:05Z' };
  assert.equal(tunnelLink(JOINED, on, null), 'detached');
  assert.equal(tunnelLink(JOINED, on, { ...CADDY, running: false }), 'detached');
  assert.equal(tunnelLink(JOINED, { running: true, startedAt: null }, CADDY), 'detached');
  assert.equal(tunnelLink(JOINED, on, { ...CADDY, startedAt: 'garbage' }), 'detached');
});

test('a tunnel on a bridge network is the pre-#2462 shape', () => {
  for (const mode of ['default', 'bridge', 'sub-wave_default', '']) {
    assert.equal(tunnelLink(mode, { running: true, startedAt: null }, CADDY), 'legacy');
  }
});

// What cloudflared 2024+ prints when a remotely managed tunnel connects.
const CONFIG_LINE = (service: string) =>
  `2026-12-07T10:00:03Z INF Updated to new configuration config="{\\"ingress\\":[{\\"hostname\\":\\"radio.example.com\\", \\"originRequest\\":{}, \\"service\\":\\"${service}\\"}, {\\"service\\":\\"http_status:404\\"}], \\"warp-routing\\":{\\"enabled\\":false}}" version=4`;

test('the dashboard\'s services are read from the last configuration logged', () => {
  const logs = [
    '2026-12-07T10:00:01Z INF Registered tunnel connection connIndex=0',
    CONFIG_LINE('http://host.docker.internal:7700'),
    CONFIG_LINE('http://127.0.0.1:8080'),
  ].join('\n');
  // The catch-all 404 rule is not a service; the newer configuration wins.
  assert.deepEqual(tunnelIngressServices(logs), ['http://127.0.0.1:8080']);
  assert.deepEqual(tunnelIngressServices(CONFIG_LINE('http://host.docker.internal:7700')), ['http://host.docker.internal:7700']);
});

test('no configuration logged yet is null, not an empty list', () => {
  assert.equal(tunnelIngressServices('INF Registered tunnel connection connIndex=0'), null);
  assert.equal(tunnelIngressServices(''), null);
  // A configuration with only the catch-all: logged, and empty.
  assert.deepEqual(
    tunnelIngressServices('INF Updated to new configuration config="{\\"ingress\\":[{\\"service\\":\\"http_status:404\\"}]}" version=1'),
    [],
  );
});

test('only Caddy\'s tunnel listener, by name, counts as reaching the edge', () => {
  for (const ok of ['http://caddy:8080', 'http://caddy:8080/', 'http://sub-wave-caddy:8080']) {
    assert.equal(reachesTunnelEdge(ok), true, ok);
  }
  for (const bad of [
    'http://127.0.0.1:8080',            // the #2462 address: cloudflared's own loopback now
    'http://localhost:8080',
    'http://host.docker.internal:7700', // the pre-#2462 dashboard address
    'http://caddy:80',                  // the public listener: trusts no tunnel peer
    'https://caddy:8080',
    'http://caddy:7700',
    'not a url',
  ]) {
    assert.equal(reachesTunnelEdge(bad), false, bad);
  }
});

const status = (over: Partial<TunnelStatus>): TunnelStatus => ({
  mode: 'named', running: true, url: 'https://radio.example.com', saved: true, savedUrl: null, link: 'attached', startFailed: false, ...over,
});

test('advice: an attached running tunnel needs none; detached fails; joined and legacy warn with the move', () => {
  assert.equal(tunnelLinkAdvice(status({})), null);
  assert.equal(tunnelLinkAdvice(status({ mode: null, link: null })), null);

  const named = tunnelLinkAdvice(status({ link: 'detached' }));
  assert.equal(named?.failing, true);
  assert.ok(named!.fix.includes('http://caddy:8080'), 'moving it names the dashboard address');
  assert.match(named!.fix, /subwave restart` puts it back as it is/, 'and the way back meanwhile');
  const quick = tunnelLinkAdvice(status({ mode: 'quick', link: 'detached' }));
  assert.match(quick!.fix, /--quick/);

  for (const link of ['joined', 'legacy'] as const) {
    const old = tunnelLinkAdvice(status({ link }));
    assert.equal(old?.failing, false, link);
    assert.ok(old!.fix.includes('http://caddy:8080'), `${link}: names the dashboard address to set`);
    assert.match(old!.fix, /subwave tunnel start`/, link);
  }
  assert.match(tunnelLinkAdvice(status({ link: 'joined' }))!.problem, /Caddy restarts/);
  assert.match(tunnelLinkAdvice(status({ mode: 'quick', link: 'joined' }))!.fix, /--quick/);
});

test('advice: a tunnel docker failed to start fails, whatever its link', () => {
  // On the network the only cause is its network removed while it was stopped,
  // and `tunnel start` makes it again with the same address.
  const attached = tunnelLinkAdvice(status({ running: false, link: 'attached', startFailed: true }));
  assert.equal(attached?.failing, true);
  assert.match(attached!.problem, /could not start/);
  assert.match(attached!.problem, /network was removed/);
  assert.equal(attached!.fix, 'Run `subwave tunnel start` to bring it back (same address).');
  // In Caddy's namespace, a reboot that started it first.
  for (const link of ['detached', 'joined'] as const) {
    const failed = tunnelLinkAdvice(status({ running: false, link, startFailed: true }));
    assert.equal(failed?.failing, true, link);
    assert.match(failed!.problem, /before Caddy at boot/, link);
    assert.ok(failed!.fix.includes('http://caddy:8080'), link);
  }
  const quick = tunnelLinkAdvice(status({ mode: 'quick', running: false, link: 'attached', startFailed: true }));
  assert.equal(quick?.failing, true);
  assert.match(quick!.fix, /--quick/);
  const legacy = tunnelLinkAdvice(status({ running: false, link: 'legacy', startFailed: true }));
  assert.equal(legacy?.failing, true);
  assert.ok(legacy!.fix.includes('http://caddy:8080'));
  assert.ok(!legacy!.fix.includes('as it is'), 'nothing puts a legacy tunnel back as it is');
});

test('advice: a tunnel stopped by hand warns with the way back, in the same words everywhere', () => {
  for (const link of ['attached', 'joined', 'detached'] as const) {
    const stopped = tunnelLinkAdvice(status({ running: false, link, startFailed: false }));
    assert.equal(stopped?.failing, false, link);
    assert.equal(stopped?.problem, 'named tunnel is stopped.');
    assert.match(stopped!.fix, /subwave tunnel start`/);
  }
  // Only `subwave start` resumes one stopped by hand, so no `restart` promise.
  assert.ok(!tunnelLinkAdvice(status({ running: false, link: 'joined' }))!.fix.includes('as it is'));
  const quick = tunnelLinkAdvice(status({ mode: 'quick', running: false, link: 'attached' }));
  assert.equal(quick?.failing, false);
  assert.match(quick!.fix, /--quick/);
});

const facts = (over: Partial<Parameters<typeof repairPlan>[0]>): Parameters<typeof repairPlan>[0] => ({
  mode: 'named', running: true, startFailed: false, link: 'attached', ...over,
});

test('repair: a tunnel on the network needs nothing while it runs, and is started when it was paused', () => {
  assert.equal(repairPlan(facts({})), null, 'a Caddy restart or recreate leaves it connected');
  assert.equal(repairPlan(facts({ running: false })), null, 'stopped by hand stays stopped');
  assert.equal(repairPlan(facts({ running: false }), { resume: true }), 'start', '`subwave start` resumes it');
  assert.equal(repairPlan(facts({ running: false, startFailed: true })), 'start', 'docker failed to start it');
  // A quick tunnel is never resumed: its address would be one nobody was shown.
  assert.equal(repairPlan(facts({ mode: 'quick', running: false }), { resume: true }), null);
  assert.equal(repairPlan(facts({ mode: null })), null);
});

test('repair: a cut-off #2462 tunnel is put back as it was, or moved once its dashboard names the new address', () => {
  const cutOff = facts({ link: 'detached' });
  assert.equal(repairPlan(cutOff, {}, ['http://127.0.0.1:8080'], true), 'rejoin');
  assert.equal(repairPlan(cutOff, {}, null, true), 'rejoin', 'no configuration logged: as it was');
  assert.equal(repairPlan(cutOff, {}, [], true), 'rejoin', 'no hostname yet: as it was');
  assert.equal(repairPlan(cutOff, {}, ['http://caddy:8080', 'http://127.0.0.1:8080'], true), 'rejoin', 'every hostname must reach it');
  assert.equal(repairPlan(cutOff, {}, ['http://caddy:8080'], true), 'move');
  // Paused by `subwave stop`, or lost the boot race: the same choice.
  assert.equal(repairPlan(facts({ link: 'joined', running: false }), { resume: true }, ['http://caddy:8080'], true), 'move');
  assert.equal(repairPlan(facts({ link: 'joined', running: false, startFailed: true })), 'rejoin');
  // Still in the live namespace: left alone.
  assert.equal(repairPlan(facts({ link: 'joined' }), {}, ['http://caddy:8080'], true), null);
});

test('repair: a dashboard already on the new address is not enough; Caddy must be on the tunnel network to move', () => {
  // A binary newer than the install's compose file: Caddy is off the network,
  // and `docker run --network` would refuse it after the old one was removed.
  const cutOff = facts({ link: 'detached' });
  assert.equal(repairPlan(cutOff, {}, ['http://caddy:8080'], false), 'rejoin');
  assert.equal(repairPlan(cutOff, {}, ['http://caddy:8080']), 'rejoin', 'unknown is no');
  assert.equal(repairPlan(facts({ link: 'joined', running: false }), { resume: true }, ['http://caddy:8080'], false), 'rejoin');
  assert.equal(repairPlan(facts({ link: 'joined', running: false, startFailed: true }), {}, ['http://sub-wave-caddy:8080'], false), 'rejoin');
  // The edge alone never moves one whose dashboard still names the old address.
  assert.equal(repairPlan(cutOff, {}, ['http://127.0.0.1:8080'], true), 'rejoin');
});

test('repair: a refused `docker start` is made again only on the network, with Caddy on it', () => {
  assert.equal(remakeAfterFailedStart('attached', true), true, 'its network was made again: made again on the new one');
  assert.equal(remakeAfterFailedStart('attached', false), false, 'Caddy off the network: left as it is');
  assert.equal(remakeAfterFailedStart('legacy', true), false, 'a legacy tunnel is only ever resumed');
  assert.equal(remakeAfterFailedStart('legacy', false), false);
  // A quick one's address can't be kept.
  assert.equal(repairPlan(facts({ mode: 'quick', link: 'detached' })), 'close');
});

test('repair: a legacy tunnel is only ever resumed, in its old shape', () => {
  assert.equal(repairPlan(facts({ link: 'legacy' })), null);
  assert.equal(repairPlan(facts({ link: 'legacy', running: false }), { resume: true }), 'start');
});
