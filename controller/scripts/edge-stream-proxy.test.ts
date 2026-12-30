// Both bundled Caddyfiles (docker/Caddyfile and docker/aio/Caddyfile, in
// lockstep) protect Icecast-KH stream mounts behind TLS-terminating proxies
// (#2405, #2925):
//   1. Rewrite Icecast-KH's WebKit `302 Location: http://...` to `https://...`
//      ONLY when the incoming request arrived over HTTPS
//      (`X-Forwarded-Proto: https`), leaving plain-HTTP LAN installs untouched.
//   2. Strip `Cookie` upstream (`header_up -Cookie`) so large same-host cookie
//      jars never trip Icecast-KH's ~4 KB request-header TCP reset limit.
//   3. Strip `Range` upstream (`header_up -Range`): a live mount is not
//      seekable, and a 206 continuation at an old byte offset appends Icecast's
//      connect burst behind the paused audio, leaving a resumed listener further
//      behind live after every interruption (#2925).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const FILES = ['docker/Caddyfile', 'docker/aio/Caddyfile'];

function streamBlock(file: string): string[] {
  const lines = readFileSync(root + file, 'utf8').split('\n');
  const at = lines.findIndex((l) => /^\s*handle\s+@streams\s*\{/.test(l));
  assert.notEqual(at, -1, `${file} has a handle @streams block`);
  const out: string[] = [];
  let depth = 1;
  for (const raw of lines.slice(at + 1)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth === 0) return out;
    out.push(line);
  }
  assert.fail(`${file}: handle @streams never closes`);
}

function reverseProxyBlock(block: string[]): string[] {
  const at = block.findIndex((l) => /^reverse_proxy\s+\S+\s*\{$/.test(l));
  assert.notEqual(at, -1, 'handle @streams contains a reverse_proxy block');
  const out: string[] = [];
  let depth = 1;
  for (const line of block.slice(at + 1)) {
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth === 0) return out;
    out.push(line);
  }
  assert.fail('reverse_proxy block never closes');
}

for (const file of FILES) {
  test(`${file} rewrites Icecast http:// Location to https:// only when X-Forwarded-Proto is https`, () => {
    const block = streamBlock(file);
    assert.ok(
      block.includes('@stream_https header X-Forwarded-Proto https'),
      `${file}: defines @stream_https matcher on X-Forwarded-Proto https`,
    );
    assert.ok(
      block.includes('header @stream_https >Location ^http:// https://'),
      `${file}: defers Location http:// -> https:// rewrite to HTTPS requests only`,
    );
    // An unconditional header_down Location rewrite would break plain-HTTP LAN installs.
    assert.equal(
      block.some((l) => /^header_down\s+Location\b/i.test(l)),
      false,
      `${file}: must not rewrite Location unconditionally for plain-HTTP listeners`,
    );
  });

  test(`${file} strips Cookie before proxying streams to Icecast`, () => {
    const proxy = reverseProxyBlock(streamBlock(file));
    assert.ok(
      proxy.includes('header_up -Cookie'),
      `${file}: strips Cookie on the Icecast reverse_proxy`,
    );
  });

  test(`${file} strips Range before proxying streams to Icecast`, () => {
    const proxy = reverseProxyBlock(streamBlock(file));
    assert.ok(
      proxy.includes('header_up -Range'),
      `${file}: strips Range on the Icecast reverse_proxy so a resume gets the live edge`,
    );
  });
}
