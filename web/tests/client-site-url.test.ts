// SITE_URL is a runtime variable that never reaches the browser bundle, so
// lib/site.ts gives a client component one answer on the server and another in
// the browser, and the page fails to hydrate. A client file takes the answer as
// a prop instead. The header and footer have a server wrapper for this
// (Masthead.tsx, DialFooter.tsx); a client file imports their views.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const webRoot = join(import.meta.dirname, '..');
const BANNED = /from\s+['"][^'"]*(?:lib\/site|landing\/Masthead|landing\/DialFooter|\.\/Masthead|\.\/DialFooter)['"]/;
const CLIENT = /^\s*['"]use client['"]/;

function clientFiles(): string[] {
  return ['app', 'components', 'hooks', 'lib'].flatMap((root) =>
    readdirSync(join(webRoot, root), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(root, f))
      .filter((f) => CLIENT.test(readFileSync(join(webRoot, f), 'utf8'))),
  );
}

test('no client file reads the site host for itself', () => {
  const files = clientFiles();
  assert.ok(files.length > 50, 'found the client files');
  assert.deepEqual(files.filter((f) => BANNED.test(readFileSync(join(webRoot, f), 'utf8'))), []);
});
