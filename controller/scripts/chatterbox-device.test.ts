// The Chatterbox worker's device choice names why CUDA was not used (#2527).
//
// A CPU-only torch build (the published subwave-tts-heavy image's
// `2.6.0+cpu`) and a CUDA build that sees no GPU both fall back to cpu, but
// they have different fixes: a CUDA image versus the host's driver, runtime
// or device reservation. One message for both sent operators hunting the
// driver. `resolve_device` takes torch as an argument, so this drives it with
// a stub and needs only a stdlib python3.
//
// Run: `npm test -- chatterbox-device`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const python = spawnSync('python3', ['--version']).status === 0;

interface Stub { requested: string; available: boolean; cuda: string | null; version: string }

function resolve(stub: Stub): [string, string | null] {
  const script = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(HERE)})
from chatterbox_worker import resolve_device
s = json.loads(sys.argv[1])
torch = SimpleNamespace(
    __version__=s["version"],
    version=SimpleNamespace(cuda=s["cuda"]),
    cuda=SimpleNamespace(is_available=lambda: s["available"]),
)
print(json.dumps(resolve_device(s["requested"], torch)))
`;
  const run = spawnSync('python3', ['-B', '-c', script, JSON.stringify(stub)], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const skip = python ? false : 'python3 not installed';

test('cpu is cpu, with nothing to warn about', { skip }, () => {
  assert.deepEqual(resolve({ requested: 'cpu', available: false, cuda: null, version: '2.6.0+cpu' }), ['cpu', null]);
});

test('cuda with a visible GPU loads on cuda, silently', { skip }, () => {
  assert.deepEqual(resolve({ requested: 'cuda', available: true, cuda: '12.4', version: '2.6.0+cu124' }), ['cuda', null]);
});

test('cuda on a CPU-only torch falls back and names the build, not the driver', { skip }, () => {
  const [device, warning] = resolve({ requested: 'cuda', available: false, cuda: null, version: '2.6.0+cpu' });
  assert.equal(device, 'cpu');
  assert.match(warning ?? '', /CPU-only torch \(2\.6\.0\+cpu\)/);
  assert.match(warning ?? '', /docs\/gpu-tts\.md/);
  assert.doesNotMatch(warning ?? '', /driver/);
});

test('cuda on a CUDA torch with no GPU falls back and points at the host', { skip }, () => {
  const [device, warning] = resolve({ requested: 'cuda', available: false, cuda: '12.4', version: '2.6.0+cu124' });
  assert.equal(device, 'cpu');
  assert.match(warning ?? '', /torch 2\.6\.0\+cu124 sees no GPU/);
  assert.match(warning ?? '', /driver/);
  assert.doesNotMatch(warning ?? '', /CPU-only/);
});
