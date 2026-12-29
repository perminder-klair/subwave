// docker/Caddyfile's two listeners (#2462, #2513). `subwave tunnel` runs
// cloudflared on docker-compose.yml's tunnel network, which holds only it and
// Caddy, against the tunnel listener, so each public listener keeps their own
// address for every per-IP limit in middleware/ratelimit.ts. What makes that
// safe is all in the Caddyfile and the compose file, so it is pinned here:
//
//   - The tunnel listener's port is not published. It trusts the tunnel
//     network's container range (and loopback, for a tunnel still in Caddy's
//     namespace), and the client there is CF-Connecting-IP, which it writes
//     over cloudflared's X-Forwarded-For: Cloudflare APPENDS to a client's
//     chain, so the left-most entry is the client's to choose. Any other peer
//     (a container on the compose network reaches the port too) is its own
//     client, and its CF-Connecting-IP is dropped.
//   - The network's gateway, the address this host's traffic comes from, is
//     pinned outside that range: left to docker it is the range's first
//     address, and the host would be trusted.
//   - The public listener trusts no private or loopback range (a rootless
//     port forwarder may deliver host-port traffic from 127.0.0.1), and drops
//     CF-Connecting-IP from any peer it doesn't trust.
//   - Both serve one route table, and the CLI dials the port, network and
//     name declared here.
//
// The text is read, not run: CI has no Caddy. The behaviour was checked against
// caddy:2-alpine on a copy of the network (see the PR): through the tunnel
// listener a forged chain from a tunnel peer reached the upstream as
// `<CF-Connecting-IP>, <peer>`, and a forged CF-Connecting-IP from the compose
// network or from this host (the gateway) reached it as nothing, with the peer
// as the client; through a Caddy restart the tunnel kept answering.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const caddyfile = readFileSync(root + 'docker/Caddyfile', 'utf8');
const lines = caddyfile.split('\n');

// The body of the brace block opened on the first line matching `head`, with
// comments and blank lines dropped.
function block(head: RegExp, from = 0): string[] {
  const at = lines.findIndex((l, i) => i >= from && head.test(l));
  assert.notEqual(at, -1, `a block opening ${head}`);
  const out: string[] = [];
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    const line = lines[i].replace(/#.*$/, '').trim();
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (i > at && line) out.push(line);
    if (depth === 0 && i > at) break;
  }
  return out.slice(0, -1); // the closing brace
}

// A global `servers` block's trusted ranges, continuation lines joined.
function trusted(body: string[]): string[] {
  const text = body.join(' ').replace(/\\\s+/g, ' ');
  // `.*?`, not `[^}]*?`: a range may be an env placeholder, `{$NAME:default}`.
  const m = text.match(/trusted_proxies\s+static\s+(.*?)(?=\s(?:client_ip_headers|trusted_proxies_strict)\b|$)/);
  assert.ok(m, 'a trusted_proxies static list');
  return m[1].trim().split(/\s+/);
}

// The site listener that is not :80.
const PORT = Number([...caddyfile.matchAll(/^:(\d+)\s*\{/gm)].map((m) => m[1]).find((p) => p !== '80'));

const compose = readFileSync(root + 'docker-compose.yml', 'utf8');

// docker-compose.yml's top-level `networks.tunnel` block, as text.
function tunnelNetwork(): string {
  const at = compose.search(/^networks:\s*$/m);
  assert.notEqual(at, -1, 'a top-level networks block');
  const rest = compose.slice(at).split('\n').slice(1);
  const end = rest.findIndex((l) => /^\S/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}

// A compose default: `${NAME:-value}`.
function composeDefault(text: string, key: string): string {
  const m = text.match(new RegExp(`${key}:\\s*\\$\\{\\w+:-([^}]+)\\}`));
  assert.ok(m, `${key} has a default`);
  return m[1];
}

const ipv4 = (a: string) => a.split('.').reduce((n, o) => n * 256 + Number(o), 0);
function cidr(c: string): [number, number] {
  const [addr, bits] = c.split('/');
  const size = 2 ** (32 - Number(bits));
  const start = ipv4(addr) - (ipv4(addr) % size);
  return [start, start + size - 1];
}
const within = (inner: string, outer: string) => {
  const [a, b] = cidr(inner);
  const [c, d] = cidr(outer);
  return a >= c && b <= d;
};

test('the tunnel listener trusts the tunnel network\'s container range and loopback, nothing else', () => {
  assert.ok(Number.isInteger(PORT) && PORT > 0, 'a second site listener besides :80');
  const site = block(new RegExp(`^:${PORT}\\s*\\{`));
  assert.ok(!site.some((l) => l.startsWith('bind ')), 'listens on the tunnel network, not loopback alone');

  const servers = block(new RegExp(`^\\s*servers\\s+:${PORT}\\s*\\{`));
  const ranges = trusted(servers);
  assert.deepEqual(ranges, ['{$SUBWAVE_TUNNEL_PEERS:10.217.250.4/30}', '127.0.0.1/32'],
    'the peers compose hands it, and loopback for a tunnel still in Caddy\'s namespace');
  assert.ok(servers.includes('client_ip_headers CF-Connecting-IP'), 'the client is the address Cloudflare set');
});

test('the tunnel network holds the trusted range, with this host\'s gateway outside it', () => {
  const net = tunnelNetwork();
  assert.match(net, /^ {2}tunnel:\s*$/m);
  const subnet = composeDefault(net, 'subnet');
  const gateway = composeDefault(net, 'gateway');
  const peers = composeDefault(net, 'ip_range');
  assert.ok(within(peers, subnet), `${peers} sits inside ${subnet}`);
  assert.ok(within(`${gateway}/32`, subnet), `${gateway} is in ${subnet}`);
  assert.ok(!within(`${gateway}/32`, peers), `the gateway ${gateway} is never a trusted peer`);
  // Outside docker's default pools, so it can't land on a network docker
  // already handed out (172.17-31.x, 192.168.x).
  assert.doesNotMatch(subnet, /^(172\.(1[7-9]|2\d|3[01])\.|192\.168\.)/);
  // The same range the Caddyfile defaults to, and the one compose hands Caddy.
  assert.ok(caddyfile.includes(`{$SUBWAVE_TUNNEL_PEERS:${peers}}`), 'the Caddyfile defaults to the same range');
  assert.ok(compose.includes(`SUBWAVE_TUNNEL_PEERS=\${SUBWAVE_TUNNEL_PEERS:-${peers}}`), 'compose hands Caddy the range');
  assert.ok(net.includes('ip_range: ${SUBWAVE_TUNNEL_PEERS:-'), 'one variable for the range on both sides');
  // The trusted peers are an IPv4 range: a tunnel reaching Caddy over IPv6
  // would be untrusted, and every listener would share its address.
  assert.match(net, /^ {4}enable_ipv6: false\s*$/m, 'IPv4 only, whatever the daemon defaults to');
});

test('only Caddy joins the tunnel network from the compose file', () => {
  const services = compose.slice(compose.search(/^services:/m), compose.search(/^networks:/m));
  const joiners = [...services.matchAll(/^ {2}([\w-]+):\s*$[\s\S]*?(?=^ {2}[\w-]+:\s*$|(?![\s\S]))/gm)]
    .filter((m) => /^ {6}- tunnel\s*$/m.test(m[0]))
    .map((m) => m[1]);
  assert.deepEqual(joiners, ['caddy']);
});

test('the tunnel listener drops CF-Connecting-IP from any peer it does not trust', () => {
  const site = block(new RegExp(`^:${PORT}\\s*\\{`));
  assert.equal(site.find((l) => l.startsWith('@cf_unvouched')), '@cf_unvouched not vars {http.vars.trusted_proxy} true');
  const drop = site.indexOf('request_header @cf_unvouched -CF-Connecting-IP');
  assert.notEqual(drop, -1);
  assert.ok(drop < site.indexOf('import station'), 'before the routes see the request');
});

test('the tunnel listener hands on the client address as the whole X-Forwarded-For', () => {
  const site = block(new RegExp(`^:${PORT}\\s*\\{`));
  // Over, not appended to: cloudflared's chain starts with whatever the
  // listener's own client sent.
  assert.ok(site.includes('request_header X-Forwarded-For {client_ip}'), site.join('\n'));
});

test('the public listener trusts only Cloudflare\'s edges, never private space or loopback', () => {
  const ranges = trusted(block(/^\s*servers\s+:80\s*\{/));
  assert.ok(ranges.length > 10, 'the Cloudflare list');
  for (const r of ranges) {
    assert.doesNotMatch(r, /^(private_ranges|127\.|::1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd|0\.0\.0\.0)/i, r);
  }
  // An unkeyed `servers` block would apply to both listeners.
  assert.ok(!lines.some((l) => /^\s*servers\s*\{/.test(l)), 'every servers block names its listener');
});

test('the public listener drops CF-Connecting-IP from any peer it does not trust', () => {
  const site = block(/^:80\s*\{/);
  const matcher = site.find((l) => l.startsWith('@cf_unvouched'));
  assert.equal(matcher, '@cf_unvouched not vars {http.vars.trusted_proxy} true');
  assert.ok(site.includes('request_header @cf_unvouched -CF-Connecting-IP'));
  // The drop has to come before the routes see the request.
  assert.ok(site.indexOf('request_header @cf_unvouched -CF-Connecting-IP') < site.indexOf('import station'));
});

test('both listeners serve the one route table', () => {
  for (const head of [/^:80\s*\{/, new RegExp(`^:${PORT}\\s*\\{`)]) {
    const site = block(head);
    assert.equal(site.at(-1), 'import station', `${head} ends by importing the shared routes`);
    assert.ok(!site.some((l) => /^(handle|handle_path|reverse_proxy)\b/.test(l)), `${head} adds no routes of its own`);
  }
  const station = block(/^\(station\)\s*\{/);
  assert.ok(station.some((l) => l.startsWith('handle_path /api/*')), 'the snippet carries the routes');
});

test('the tunnel port is not published, and the CLI dials the one declared here', () => {
  assert.doesNotMatch(compose, new RegExp(`:${PORT}"?\\s*$`, 'm'), 'docker-compose.yml publishes no tunnel port');

  const cli = readFileSync(root + 'cli/src/tunnel.ts', 'utf8');
  assert.match(cli, new RegExp(`export const TUNNEL_EDGE_PORT = ${PORT};`));
  // The network the CLI joins is compose's, and the name it dials is Caddy's
  // service there; the container name is the one a #2462 tunnel joined. Both
  // carry SUBWAVE_NAME_PREFIX, so a second install on one host gets its own.
  const network = cli.match(/export const DEFAULT_NAME_PREFIX = '([^']+)'/)?.[1];
  assert.ok(network && new RegExp(`^ {4}name: \\$\\{SUBWAVE_NAME_PREFIX:-${network}\\}-tunnel-net\\s*$`, 'm').test(tunnelNetwork()), 'the tunnel network carries the name prefix');
  assert.match(cli, /export const TUNNEL_EDGE_HOST = 'caddy';/);
  assert.match(compose, /^ {2}caddy:\s*$/m, 'caddy is the edge\'s service name');
  assert.ok(new RegExp(`container_name:\\s*\\$\\{SUBWAVE_NAME_PREFIX:-${network}\\}-caddy\\b`).test(compose), 'the caddy container carries the name prefix');
});
