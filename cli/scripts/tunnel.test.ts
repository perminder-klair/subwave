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
  // cloudflared's metrics default to 0.0.0.0 in a container, which in Caddy's
  // namespace is caddy:20241 to the whole compose network.
  for (const mode of ['quick', 'named'] as const) {
    const args = tunnelRunArgs(mode, tunnelUpstream(), 'https://radio.example.com');
    const at = args.indexOf('--metrics');
    assert.notEqual(at, -1, `${mode}: --metrics is set`);
    assert.equal(args[at + 1], '127.0.0.1:20241');
    // A `tunnel` flag, so it goes before the subcommand (`run`) or `--url`.
    assert.ok(at > args.indexOf('tunnel') && at < args.lastIndexOf(mode === 'named' ? 'run' : '--url'));
  }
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

test('advice: an attached running tunnel needs none; detached fails, legacy warns', () => {
  assert.equal(tunnelLinkAdvice(status({})), null);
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

test('advice: a tunnel docker failed to start fails, whatever its link', () => {
  // Measured: after Caddy was recreated, a restart of the tunnel leaves it
  // exited with State.Error "No such container: <old caddy id>" (detached).
  // At boot docker starts both in parallel, and a tunnel that loses the race
  // fails with "cannot join network of a non running container" and is never
  // retried; Caddy keeps its id across the reboot, so it reads attached.
  for (const link of ['detached', 'attached'] as const) {
    const failed = tunnelLinkAdvice(status({ running: false, link, startFailed: true }));
    assert.equal(failed?.failing, true, link);
    assert.match(failed!.problem, /could not start/, link);
    assert.match(failed!.fix, /subwave tunnel start`/, link);
  }
  const quick = tunnelLinkAdvice(status({ mode: 'quick', running: false, link: 'attached', startFailed: true }));
  assert.equal(quick?.failing, true);
  assert.match(quick!.fix, /--quick/);
  // A legacy tunnel's fix moves it, since `tunnel start` makes the new shape.
  const legacy = tunnelLinkAdvice(status({ running: false, link: 'legacy', startFailed: true }));
  assert.equal(legacy?.failing, true);
  assert.ok(legacy!.fix.includes('http://127.0.0.1:8080'));
});

test('advice: a tunnel stopped by hand warns with the way back, in the same words everywhere', () => {
  for (const link of ['detached', 'attached'] as const) {
    const stopped = tunnelLinkAdvice(status({ running: false, link, startFailed: false }));
    assert.equal(stopped?.failing, false, link);
    assert.equal(stopped?.problem, 'named tunnel is stopped.');
    assert.match(stopped!.fix, /subwave tunnel start`/);
  }
  const quick = tunnelLinkAdvice(status({ mode: 'quick', running: false, link: 'attached' }));
  assert.equal(quick?.failing, false);
  assert.match(quick!.fix, /--quick/);
});
