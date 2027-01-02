// Every compose file gives every service and the tunnel network a name under
// SUBWAVE_NAME_PREFIX, with the old `sub-wave` names as the default, so a
// second install on one Docker host can rename them all from .env without an
// override file (#2811).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMPOSES = ['docker-compose.yml', 'docker-compose.byo.yml', 'docker-compose.dev.yml'] as const;

for (const file of COMPOSES) {
  test(`${file}: every container_name carries SUBWAVE_NAME_PREFIX, defaulting to sub-wave`, () => {
    const src = readFileSync(join(ROOT, file), 'utf8');
    const names = [...src.matchAll(/^\s*container_name:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    assert.ok(names.length > 0, 'expected at least one container_name');
    for (const name of names) {
      assert.match(name, /^\$\{SUBWAVE_NAME_PREFIX:-sub-wave\}-[\w-]+$/, `${file}: ${name}`);
    }
  });
}

test('docker-compose.yml: the tunnel network carries the same prefix', () => {
  const src = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(src, /^\s{4}name:\s*\$\{SUBWAVE_NAME_PREFIX:-sub-wave\}-tunnel-net\s*$/m);
});
