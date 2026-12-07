// The pure half of `subwave tunnel` (#2462): the container's docker argv, the
// rule for whether it still reaches Caddy, and the reading of the dashboard's
// hostnames out of cloudflared's log. The docker half was checked against real
// containers (see the PR); these pin the decisions it rests on.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CADDY_CONTAINER,
  reachesTunnelEdge,
  tunnelIngressServices,
  tunnelLink,
  tunnelLinkAdvice,
  tunnelRunArgs,
  tunnelUpstream,
  type ContainerFacts,
  type TunnelStatus,
} from '../src/tunnel.ts';

const CADDY: ContainerFacts = { id: 'abc123', running: true, startedAt: '2026-12-07T10:00:00.000000000Z' };
const JOINED = `container:${CADDY.id}`;

test('the tunnel runs in Caddy\'s namespace and dials its loopback listener', () => {
  for (const mode of ['quick', 'named'] as const) {
    const args = tunnelRunArgs(mode, tunnelUpstream(), 'https://radio.example.com');
    const net = args.indexOf('--network');
    assert.notEqual(net, -1, `${mode}: --network is set`);
    assert.equal(args[net + 1], `container:${CADDY_CONTAINER}`);
    // docker refuses a host mapping beside a container network mode, and the
    // tunnel no longer goes out through the host.
    assert.ok(!args.includes('--add-host'), `${mode}: no --add-host`);
  }
  assert.equal(tunnelUpstream(), 'http://127.0.0.1:8080');
  const quick = tunnelRunArgs('quick', tunnelUpstream(), null);
  assert.equal(quick[quick.indexOf('--url') + 1], 'http://127.0.0.1:8080');
});

test('a tunnel is attached only to the Caddy it joined, started since Caddy did', () => {
  const after = { running: true, startedAt: '2026-12-07T10:00:05Z' };
  assert.equal(tunnelLink(JOINED, after, CADDY), 'attached');
  // Started in the same instant: still Caddy's current namespace.
  assert.equal(tunnelLink(JOINED, { running: true, startedAt: CADDY.startedAt }, CADDY), 'attached');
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

test('a stopped tunnel joined to the current Caddy is attached: starting it joins the live namespace', () => {
  assert.equal(tunnelLink(JOINED, { running: false, startedAt: '2026-12-07T09:00:00Z' }, CADDY), 'attached');
});

test('no Caddy, a stopped Caddy, or an unreadable start time is detached, never attached', () => {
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

test('only the loopback tunnel listener counts as reaching the edge', () => {
  for (const ok of ['http://127.0.0.1:8080', 'http://localhost:8080', 'http://127.0.0.1:8080/']) {
    assert.equal(reachesTunnelEdge(ok), true, ok);
  }
  for (const bad of [
    'http://host.docker.internal:7700', // the pre-#2462 dashboard address
    'http://127.0.0.1:80',              // the public listener: trusts no loopback
    'http://127.0.0.1:7700',
    'https://127.0.0.1:8080',
    'http://[::1]:8080',                // the listener binds IPv4 only
    'http://caddy:80',
    'not a url',
  ]) {
    assert.equal(reachesTunnelEdge(bad), false, bad);
  }
});

const status = (over: Partial<TunnelStatus>): TunnelStatus => ({
  mode: 'named', running: true, url: 'https://radio.example.com', saved: true, savedUrl: null, link: 'attached', startFailed: false, ...over,
});

test('advice: an attached or stopped tunnel needs none; detached fails, legacy warns', () => {
  assert.equal(tunnelLinkAdvice(status({})), null);
  assert.equal(tunnelLinkAdvice(status({ running: false, link: 'detached' })), null);
  assert.equal(tunnelLinkAdvice(status({ mode: null, link: null })), null);

  const named = tunnelLinkAdvice(status({ link: 'detached' }));
  assert.equal(named?.failing, true);
  assert.match(named!.fix, /subwave tunnel start`/);
  const quick = tunnelLinkAdvice(status({ mode: 'quick', link: 'detached' }));
  assert.match(quick!.fix, /--quick/);

  const legacy = tunnelLinkAdvice(status({ link: 'legacy' }));
  assert.equal(legacy?.failing, false);
  assert.ok(legacy!.fix.includes('http://127.0.0.1:8080'), 'names the dashboard address to set');
});

test('advice: a tunnel docker failed to start against a gone Caddy fails; one stopped by hand needs none', () => {
  // Measured: a restart of a tunnel whose Caddy was recreated leaves it exited
  // with State.Error "No such container: <old caddy id>".
  const failed = tunnelLinkAdvice(status({ running: false, link: 'detached', startFailed: true }));
  assert.equal(failed?.failing, true);
  assert.match(failed!.fix, /subwave tunnel start`/);
  assert.equal(tunnelLinkAdvice(status({ running: false, link: 'detached', startFailed: false })), null);
  assert.equal(tunnelLinkAdvice(status({ running: false, link: 'attached', startFailed: true })), null);
});
