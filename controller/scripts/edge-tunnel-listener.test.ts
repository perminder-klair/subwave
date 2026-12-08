// docker/Caddyfile's two listeners (#2462). `subwave tunnel` runs cloudflared
// in Caddy's network namespace against a loopback-only listener, so each
// public listener keeps their own address for every per-IP limit in
// middleware/ratelimit.ts. What makes that safe is all in the Caddyfile, so it
// is pinned here:
//
//   - The tunnel listener binds 127.0.0.1 and its port is not published, so
//     only a process in the namespace (cloudflared) reaches it. It alone
//     trusts loopback, and the client there is CF-Connecting-IP, which it
//     writes over cloudflared's X-Forwarded-For: Cloudflare APPENDS to a
//     client's chain, so the left-most entry is the client's to choose.
//   - The public listener trusts no private or loopback range (a rootless
//     port forwarder may deliver host-port traffic from 127.0.0.1), and drops
//     CF-Connecting-IP from any peer it doesn't trust.
//   - Both serve one route table, and the CLI dials the port declared here.
//
// The text is read, not run: CI has no Caddy. The behaviour was checked against
// caddy:2-alpine (see the PR): a forged chain through the tunnel listener
// reached the upstream as `<CF-Connecting-IP>, 127.0.0.1`, and a forged
// CF-Connecting-IP from the LAN or localhost reached it as nothing.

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
  const m = text.match(/trusted_proxies\s+static\s+([^}]*?)(?=\s(?:client_ip_headers|trusted_proxies_strict)\b|$)/);
  assert.ok(m, 'a trusted_proxies static list');
  return m[1].trim().split(/\s+/);
}

// The site listener that is not :80.
const PORT = Number([...caddyfile.matchAll(/^:(\d+)\s*\{/gm)].map((m) => m[1]).find((p) => p !== '80'));

test('the tunnel listener binds loopback only, and is the only one that trusts it', () => {
  assert.ok(Number.isInteger(PORT) && PORT > 0, 'a second site listener besides :80');
  const site = block(new RegExp(`^:${PORT}\\s*\\{`));
  assert.ok(site.includes('bind 127.0.0.1'), 'binds 127.0.0.1, so nothing outside the namespace reaches it');

  const servers = block(new RegExp(`^\\s*servers\\s+127\\.0\\.0\\.1:${PORT}\\s*\\{`));
  assert.deepEqual(trusted(servers), ['127.0.0.1/32'], 'trusts loopback, IPv4 only, nothing else');
  assert.ok(servers.includes('client_ip_headers CF-Connecting-IP'), 'the client is the address Cloudflare set');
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
  const compose = readFileSync(root + 'docker-compose.yml', 'utf8');
  assert.doesNotMatch(compose, new RegExp(`:${PORT}"?\\s*$`, 'm'), 'docker-compose.yml publishes no tunnel port');

  const cli = readFileSync(root + 'cli/src/tunnel.ts', 'utf8');
  assert.match(cli, new RegExp(`export const TUNNEL_EDGE_PORT = ${PORT};`));
  // The namespace the CLI joins is the bundled edge's.
  const name = cli.match(/export const CADDY_CONTAINER = '([^']+)'/)?.[1];
  assert.ok(name && new RegExp(`container_name:\\s*${name}\\b`).test(compose), `${name} is the caddy service's container_name`);
});
