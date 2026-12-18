// The bundled Piper voice is pinned to one piper-voices revision (#2623).
// Upstream retrains voices in place on `main`; the retrained en_GB-alan-medium
// needs Piper 1.5, and the 2023 binary both images install aborts on its
// phoneme map before it reads a word, so every line failed and the rescue
// chain's last link was gone. Dockerfile.controller and Dockerfile.aio carry
// the same block, so this reads both: no `main` download, one revision, both
// files checksummed, and a line spoken at build time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DOCKERFILES = ['Dockerfile.controller', 'Dockerfile.aio'];

// The voice block: from the pinned revision to the end of its RUN.
function voiceBlock(name: string): string {
  const text = readFileSync(join(here, '..', '..', 'docker', name), 'utf8');
  const start = text.indexOf('ARG PIPER_VOICES_REV=');
  assert.notEqual(start, -1, `${name} has no PIPER_VOICES_REV`);
  const end = text.indexOf('\n\n', start);
  return text.slice(start, end === -1 ? undefined : end);
}

for (const name of DOCKERFILES) {
  test(`${name}: the Piper voice is never fetched from main`, () => {
    const text = readFileSync(join(here, '..', '..', 'docker', name), 'utf8');
    const urls = text.match(/https:\/\/huggingface\.co\/rhasspy\/piper-voices\/\S+/g) ?? [];
    assert.equal(urls.length, 2, 'the model and its config');
    for (const url of urls) {
      assert.match(url, /\/resolve\/\$\{PIPER_VOICES_REV\}\//, url);
    }
  });

  test(`${name}: the revision is a full commit, and both files are checksummed and spoken`, () => {
    const block = voiceBlock(name);
    assert.match(block, /^ARG PIPER_VOICES_REV=[0-9a-f]{40}$/m);
    assert.match(block, /^ARG PIPER_VOICE_SHA256=[0-9a-f]{64}$/m);
    assert.match(block, /^ARG PIPER_VOICE_CONFIG_SHA256=[0-9a-f]{64}$/m);
    assert.equal(block.match(/sha256sum -c/g)?.length, 2);
    assert.match(block, /\| piper \\\n\s+--model \/opt\/piper\/voices\/en_GB-alan-medium\.onnx /);
  });
}

test('both images pin the same voice', () => {
  const [controller, aio] = DOCKERFILES.map(voiceBlock);
  assert.equal(controller, aio);
});
