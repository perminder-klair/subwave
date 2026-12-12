// The Chatterbox worker's device choice names why CUDA was not used (#2527).
//
// A CPU-only torch build (the published subwave-tts-heavy image's
// `2.6.0+cpu`) and a CUDA build that sees no GPU both fall back to cpu, but
// they have different fixes: a CUDA image versus the host's driver, runtime
// or device reservation. One message for both sent operators hunting the
// driver. A card torch sees but has no kernels for (a Pascal card under the
// cu128 build) fails the worker's one-op self-test, falls back too, and is
// named with the TTS_HEAVY_CUDA_TAG for its build. `resolve_device` takes torch as an argument, so this drives it with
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

interface Stub {
  requested: string;
  available: boolean;
  cuda: string | null;
  version: string;
  /** The card torch sees, when `available`. */
  gpu?: { name: string; capability: [number, number]; archList: string[] | null; fails?: string; failType?: string };
}

function resolve(stub: Stub): [string, string | null] {
  const script = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(HERE)})
from chatterbox_worker import resolve_device
s = json.loads(sys.argv[1])
gpu = s.get("gpu") or {}

def fail():
    if gpu.get("fails"):
        raise type(gpu.get("failType") or "RuntimeError", (Exception,), {})(gpu["fails"])

class Tensor:
    def mul_(self, k):
        fail()
        return self
    def sum(self):
        return SimpleNamespace(item=lambda: 16.0)

def arch_list():
    if gpu.get("archList") is None:
        raise RuntimeError("no arch list")
    return gpu["archList"]

torch = SimpleNamespace(
    __version__=s["version"],
    version=SimpleNamespace(cuda=s["cuda"]),
    ones=lambda n, device: Tensor(),
    cuda=SimpleNamespace(
        is_available=lambda: s["available"],
        synchronize=lambda: None,
        empty_cache=lambda: None,
        get_device_name=lambda i: gpu.get("name", "unknown GPU"),
        get_device_capability=lambda i: tuple(gpu["capability"]),
        get_arch_list=arch_list,
    ),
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

const RTX_3050 = { name: 'NVIDIA GeForce RTX 3050', capability: [8, 6] as [number, number] };
const CU128_ARCHES = ['sm_75', 'sm_80', 'sm_86', 'sm_90', 'sm_100', 'sm_120', 'compute_120'];
const CU124_ARCHES = ['sm_50', 'sm_60', 'sm_70', 'sm_75', 'sm_80', 'sm_86', 'sm_90'];

test('cuda with a card that runs the test op loads on cuda, silently', { skip }, () => {
  assert.deepEqual(
    resolve({ requested: 'cuda', available: true, cuda: '12.8', version: '2.9.1+cu128', gpu: { ...RTX_3050, archList: CU128_ARCHES } }),
    ['cuda', null],
  );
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

// An upgrade from a local cu124 build to the published :latest (cu128, torch
// 2.9.1, Turing and newer) lands a Pascal card on a wheel with no kernels for
// it. torch still sees the card, so without the self-test every line would
// fail at synthesis; with it the worker falls back and names the tag to set.
test('a Pascal card under the cu128 build falls back and names TTS_HEAVY_CUDA_TAG=pascal', { skip }, () => {
  const [device, warning] = resolve({
    requested: 'cuda', available: true, cuda: '12.8', version: '2.9.1+cu128',
    gpu: { name: 'NVIDIA GeForce GTX 1060', capability: [6, 1], archList: CU128_ARCHES, fails: 'CUDA error: no kernel image is available for execution on the device' },
  });
  assert.equal(device, 'cpu');
  assert.match(warning ?? '', /GTX 1060 \(sm_61/);
  assert.match(warning ?? '', /TTS_HEAVY_CUDA_TAG=pascal/);
  assert.match(warning ?? '', /falling back to cpu/);
  assert.doesNotMatch(warning ?? '', /CPU-only|sees no GPU/);
});

test('the arch list names the tag when torch\'s own error does not say "no kernel image"', { skip }, () => {
  const [device, warning] = resolve({
    requested: 'cuda', available: true, cuda: '12.8', version: '2.9.1+cu128',
    gpu: { name: 'Tesla V100', capability: [7, 0], archList: CU128_ARCHES, fails: 'CUDA error: unspecified launch failure' },
  });
  assert.equal(device, 'cpu');
  assert.match(warning ?? '', /TTS_HEAVY_CUDA_TAG=volta/);
});

test('a Pascal card on the cu124 build passes the test op and stays on cuda', { skip }, () => {
  assert.deepEqual(
    resolve({ requested: 'cuda', available: true, cuda: '12.4', version: '2.6.0+cu124', gpu: { name: 'NVIDIA GeForce GTX 1060', capability: [6, 1], archList: CU124_ARCHES } }),
    ['cuda', null],
  );
});

test('a card out of memory falls back without blaming the build', { skip }, () => {
  const [device, warning] = resolve({
    requested: 'cuda', available: true, cuda: '12.8', version: '2.9.1+cu128',
    gpu: { ...RTX_3050, archList: CU128_ARCHES, fails: 'CUDA out of memory. Tried to allocate 2.00 MiB', failType: 'OutOfMemoryError' },
  });
  assert.equal(device, 'cpu');
  assert.match(warning ?? '', /no free memory/);
  assert.doesNotMatch(warning ?? '', /TTS_HEAVY_CUDA_TAG/);
});

test('an arch list torch cannot report names no tag on its own', { skip }, () => {
  const [device, warning] = resolve({
    requested: 'cuda', available: true, cuda: '12.8', version: '2.9.1+cu128',
    gpu: { ...RTX_3050, archList: null, fails: 'CUDA error: unspecified launch failure' },
  });
  assert.equal(device, 'cpu');
  assert.doesNotMatch(warning ?? '', /TTS_HEAVY_CUDA_TAG/);
  assert.match(warning ?? '', /driver/);
});
