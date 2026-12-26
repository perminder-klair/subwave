import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tailLines } from '../src/util/file-tail.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir('file-tail-');
after(() => removeTempDir(dir));
const path = join(dir, 'radio.log');
const whole = (text: string, lines: number) => text.split('\n').slice(-lines).join('\n');

test('the tail is what reading the whole file gave', async () => {
  const long = Array.from({ length: 9000 }, (_, i) => `line ${i} ${'x'.repeat(i % 90)}`).join('\n');
  const cases = [
    '', '\n', 'one line', 'one line\n', 'a\nb\nc', '\n\n\n',
    Array.from({ length: 100 }, (_, i) => String(i)).join('\n'),
    `${Array.from({ length: 100 }, (_, i) => String(i)).join('\n')}\n`,
    long, `${long}\n`,
    // Two-, three- and four-byte characters across every chunk boundary.
    Array.from({ length: 400 }, (_, i) => `${i} ${'é—🎵'.repeat(130)}`).join('\n'),
  ];
  for (const text of cases) {
    writeFileSync(path, text);
    assert.equal(await tailLines(path, 100), whole(text, 100), JSON.stringify(text.slice(0, 20)));
  }
});

test('a log of enormous lines is cut at the byte cap instead of read whole', async () => {
  writeFileSync(path, `${'a'.repeat(300_000)}\n${'b'.repeat(300_000)}\nend`);
  const tail = await tailLines(path, 100, 100_000);
  assert.equal(tail.length, 100_000);
  assert.ok(tail.endsWith('b\nend'));
});

test('a missing log rejects, so the route can try its fallback', async () => {
  await assert.rejects(tailLines(join(dir, 'absent.log'), 100), { code: 'ENOENT' });
});
