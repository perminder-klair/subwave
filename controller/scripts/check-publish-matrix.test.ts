// Pins the whole-matrix rules for publish-images.yml (#2265), which lint.yml
// runs through scripts/check-publish-matrix.ts. Each matrix job sees only its
// own entry, so "one primary per image" and "each floating tag on one entry"
// can only be checked across the matrix. Breaking either races two builds for
// one tag on a release: two primaries race for :latest, two owners of
// :pascal race for :pascal, and whichever job finishes last owns it. The two
// CUDA images must also agree tag for tag, or one card gets a different wheel
// on the AIO and on the split stack, and the two Dockerfiles behind them must
// install the same onnxruntime on each build (#2567).
//
// Run: `npm test -- check-publish-matrix`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  AIO_DOCKERFILE,
  ANALYZER_DOCKERFILE,
  checkOnnxruntimeLockstep,
  checkPublishMatrix,
  loadMatrix,
  missingLockstepImages,
  onnxruntimeInstalls,
  WORKFLOW,
  type MatrixEntry,
} from './check-publish-matrix.js';

// Today's shape: a single-build image beside the two subwave-aio-cuda builds.
function matrix(): MatrixEntry[] {
  return [
    { image: 'subwave-aio' },
    {
      image: 'subwave-aio-cuda',
      cuda_family: 'cu128',
      primary: true,
      arch_tags: 'turing ampere ada hopper blackwell',
    },
    { image: 'subwave-aio-cuda', cuda_family: 'cu124', primary: false, arch_tags: 'maxwell pascal volta' },
  ];
}

test('the real publish-images.yml passes', () => {
  const include = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  assert.deepEqual(checkPublishMatrix(include), []);
});

test("today's shape passes, and so does a third build with its own tags", () => {
  assert.deepEqual(checkPublishMatrix(matrix()), []);
  const withCu126 = matrix();
  withCu126[2].arch_tags = '';
  withCu126.push({ image: 'subwave-aio-cuda', cuda_family: 'cu126', primary: false, arch_tags: 'maxwell pascal volta' });
  assert.deepEqual(checkPublishMatrix(withCu126), []);
});

test('two primaries for one image fail', () => {
  const m = matrix();
  m[2].primary = true;
  assert.deepEqual(checkPublishMatrix(m), ['subwave-aio-cuda has 2 primary builds; exactly one takes :latest']);
});

test('a multi-build image with no primary fails', () => {
  const m = matrix();
  m[1].primary = false;
  assert.deepEqual(checkPublishMatrix(m), ['subwave-aio-cuda has 0 primary builds; exactly one takes :latest']);
});

test('a cuda_family build must say primary: true or false', () => {
  const m = matrix();
  delete m[2].primary;
  assert.deepEqual(checkPublishMatrix(m), ['subwave-aio-cuda [cu124] must set primary: true or false']);
  m[2].primary = 'yes';
  assert.deepEqual(checkPublishMatrix(m), ['subwave-aio-cuda [cu124] must set primary: true or false']);
});

test('every build of a multi-build image needs a cuda_family', () => {
  const m = matrix();
  delete m[2].cuda_family;
  delete m[2].primary;
  delete m[2].arch_tags;
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda has 2 builds, so each needs a cuda_family to name it',
    // With no cuda_family the entry reads as the image's only build, so primary.
    'subwave-aio-cuda has 2 primary builds; exactly one takes :latest',
  ]);
});

test('an architecture tag on two builds fails', () => {
  const m = matrix();
  m[1].arch_tags = 'pascal turing ampere ada hopper blackwell';
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:pascal is on 2 builds (subwave-aio-cuda [cu128], subwave-aio-cuda [cu124]); each tag sits on exactly one',
  ]);
});

test("one build's cuda_family can't be another build's architecture tag", () => {
  const m = matrix();
  m[2].arch_tags = 'maxwell pascal volta cu128';
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:cu128 is on 2 builds (subwave-aio-cuda [cu128], subwave-aio-cuda [cu124]); each tag sits on exactly one',
  ]);
});

test('two builds with the same cuda_family fail', () => {
  const m = matrix();
  m[2].cuda_family = 'cu128';
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:cu128 is on 2 builds (subwave-aio-cuda [cu128], subwave-aio-cuda [cu128]); each tag sits on exactly one',
  ]);
});

test('arch_tags needs a cuda_family', () => {
  const m = matrix();
  m[0].arch_tags = 'turing';
  assert.deepEqual(checkPublishMatrix(m), ['subwave-aio: arch_tags needs a cuda_family']);
});

test('latest is never a build or architecture tag', () => {
  const m = matrix();
  m[2].arch_tags = 'maxwell pascal volta latest';
  assert.deepEqual(checkPublishMatrix(m), [
    "subwave-aio-cuda [cu124]: latest is the primary build's plain tag, never a build or architecture tag",
  ]);
});

test('an entry with no image fails', () => {
  assert.deepEqual(checkPublishMatrix([...matrix(), { cuda_family: 'cu126' }]), ['matrix entry 4 has no image']);
});

test('a workflow without the matrix fails instead of passing with nothing checked', () => {
  assert.throws(() => loadMatrix('jobs:\n  build:\n    runs-on: ubuntu-latest\n'), /no jobs\.build\.strategy\.matrix\.include/);
  assert.throws(() => loadMatrix('jobs:\n  build:\n    strategy:\n      matrix:\n        include: []\n'), /no jobs/);
});

// Both CUDA images, in lockstep: the analyzer's two builds mirror the AIO's.
function lockstep(): MatrixEntry[] {
  return [
    ...matrix(),
    {
      image: 'subwave-analyzer-cuda',
      cuda_family: 'cu128',
      primary: true,
      arch_tags: 'turing ampere ada hopper blackwell',
    },
    { image: 'subwave-analyzer-cuda', cuda_family: 'cu124', primary: false, arch_tags: 'maxwell pascal volta' },
  ];
}

test('both CUDA images with the same tags on the same builds pass', () => {
  assert.deepEqual(checkPublishMatrix(lockstep()), []);
});

test('a tag moved to another build in one CUDA image only fails', () => {
  const m = lockstep();
  m[3].arch_tags = 'pascal turing ampere ada hopper blackwell';
  m[4].arch_tags = 'maxwell volta';
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:pascal is on cu124 but subwave-analyzer-cuda:pascal is on cu128; both CUDA images keep each tag on the same build',
  ]);
});

test('a tag one CUDA image carries and the other lacks fails', () => {
  const m = lockstep();
  m[4].arch_tags = 'maxwell pascal';
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:volta has no subwave-analyzer-cuda:volta; both CUDA images carry the same tags',
  ]);
});

test('the two CUDA images must give :latest the same primary wheel', () => {
  const m = lockstep();
  m[3].primary = false;
  m[4].primary = true;
  assert.deepEqual(checkPublishMatrix(m), [
    'subwave-aio-cuda:latest is on cu128 but subwave-analyzer-cuda:latest is on cu124; both CUDA images keep each tag on the same build',
  ]);
});

test('a CUDA image left as one plain build is out of lockstep', () => {
  const m = [...matrix(), { image: 'subwave-analyzer-cuda' }];
  const errors = checkPublishMatrix(m);
  assert.ok(
    errors.includes('subwave-aio-cuda:pascal has no subwave-analyzer-cuda:pascal; both CUDA images carry the same tags'),
    errors.join('\n'),
  );
  assert.ok(errors.some((e) => e.startsWith('subwave-aio-cuda:latest is on cu128 but subwave-analyzer-cuda:latest')), errors.join('\n'));
});

test('moving one tag in one image of the real workflow fails the check', () => {
  const include = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  const analyzer = include.filter((e) => e.image === 'subwave-analyzer-cuda');
  const cu124 = analyzer.find((e) => e.cuda_family === 'cu124');
  const cu128 = analyzer.find((e) => e.cuda_family === 'cu128');
  assert.ok(cu124 && cu128, 'the real workflow has both analyzer builds');
  cu124.arch_tags = 'maxwell pascal';
  cu128.arch_tags = `volta ${String(cu128.arch_tags)}`;
  assert.deepEqual(checkPublishMatrix(include), [
    'subwave-aio-cuda:volta is on cu124 but subwave-analyzer-cuda:volta is on cu128; both CUDA images keep each tag on the same build',
  ]);
});

test('the real workflow builds both CUDA images, so the lockstep rule compares something', () => {
  const include = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  assert.deepEqual(missingLockstepImages(include), []);
  const renamed = include.map((e) =>
    e.image === 'subwave-analyzer-cuda' ? { ...e, image: 'subwave-analyzer-gpu' } : e,
  );
  assert.deepEqual(checkPublishMatrix(renamed), [], 'rule 3 alone passes a renamed image');
  assert.deepEqual(missingLockstepImages(renamed), [
    "no subwave-analyzer-cuda build, so the CUDA images' lockstep (rule 3) compares nothing",
  ]);
});

// subwave-tts-heavy-cuda (#2527) is a two-build image on the same tag table,
// but outside the lockstep: Chatterbox's torch is its own upstream pin, so a
// wheel can move for it alone. Rules 1 and 2 still bind it.
test('the real workflow builds subwave-tts-heavy-cuda once per wheel, cu128 primary', () => {
  const builds = loadMatrix(readFileSync(WORKFLOW, 'utf8'))
    .filter((e) => e.image === 'subwave-tts-heavy-cuda')
    .map((e) => ({ family: e.cuda_family, primary: e.primary, arch: e.arch_tags, big: e.big_build, platforms: e.platforms }));
  assert.deepEqual(builds, [
    { family: 'cu128', primary: true, arch: 'turing ampere ada hopper blackwell', big: true, platforms: 'linux/amd64' },
    { family: 'cu124', primary: false, arch: 'maxwell pascal volta', big: true, platforms: 'linux/amd64' },
  ]);
});

test('subwave-tts-heavy-cuda moving a tag on its own passes: it is not in the lockstep', () => {
  const include = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  const tts = include.filter((e) => e.image === 'subwave-tts-heavy-cuda');
  const cu124 = tts.find((e) => e.cuda_family === 'cu124');
  const cu128 = tts.find((e) => e.cuda_family === 'cu128');
  assert.ok(cu124 && cu128, 'the real workflow has both tts-heavy builds');
  cu124.arch_tags = 'maxwell pascal';
  cu128.arch_tags = `volta ${String(cu128.arch_tags)}`;
  assert.deepEqual(checkPublishMatrix(include), []);
});

test('subwave-tts-heavy-cuda still needs one primary and one owner per tag', () => {
  const twoPrimaries = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  for (const e of twoPrimaries) if (e.image === 'subwave-tts-heavy-cuda') e.primary = true;
  assert.deepEqual(checkPublishMatrix(twoPrimaries), ['subwave-tts-heavy-cuda has 2 primary builds; exactly one takes :latest']);

  const sharedTag = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
  const cu128 = sharedTag.find((e) => e.image === 'subwave-tts-heavy-cuda' && e.cuda_family === 'cu128');
  assert.ok(cu128);
  cu128.arch_tags = `pascal ${String(cu128.arch_tags)}`;
  const errors = checkPublishMatrix(sharedTag);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /subwave-tts-heavy-cuda.*pascal|pascal.*subwave-tts-heavy-cuda/);
});

// The analyze worker names a card's tag in its fallback warning from its own
// sm → tag table (_ARCH_TAGS in analyze_worker.py). A tag added to or renamed
// in the matrix, or in that table, alone would have the warning point
// operators at a tag that is never published.
function workerArchTags(source: string, file = 'analyze_worker.py'): string[] {
  const table = /^_ARCH_TAGS = \(\n([\s\S]*?)^\)/m.exec(source);
  assert.ok(table, `${file} has an _ARCH_TAGS table`);
  return [...table[1].matchAll(/\(\(\d+, \d+\), "([a-z]+)"\)/g)].map((m) => m[1]);
}

test("the analyze worker's arch-tag table names exactly the published architecture tags", () => {
  const worker = readFileSync(join(import.meta.dirname, 'analyze_worker.py'), 'utf8');
  const fromWorker = workerArchTags(worker);
  const published = loadMatrix(readFileSync(WORKFLOW, 'utf8'))
    .filter((e) => e.image === 'subwave-analyzer-cuda')
    .flatMap((e) => String(e.arch_tags ?? '').split(/\s+/).filter(Boolean));
  assert.ok(fromWorker.length > 0, 'the table parsed');
  assert.deepEqual([...fromWorker].sort(), [...published].sort());
});

// The Chatterbox worker has its own copy (it ships in the tts-heavy image, not
// the analyzer's), and its fallback warning names TTS_HEAVY_CUDA_TAG from it
// (#2527). tts-heavy-cuda is outside the lockstep, so it is pinned to its own
// image's tags.
test("the Chatterbox worker's arch-tag table names exactly subwave-tts-heavy-cuda's tags", () => {
  const worker = readFileSync(join(import.meta.dirname, 'chatterbox_worker.py'), 'utf8');
  const fromWorker = workerArchTags(worker, 'chatterbox_worker.py');
  const published = loadMatrix(readFileSync(WORKFLOW, 'utf8'))
    .filter((e) => e.image === 'subwave-tts-heavy-cuda')
    .flatMap((e) => String(e.arch_tags ?? '').split(/\s+/).filter(Boolean));
  assert.ok(fromWorker.length > 0, 'the table parsed');
  assert.deepEqual([...fromWorker].sort(), [...published].sort());
});

// Rule 4 (#2567): the AIO and the analyzer image build the same analyzer venv
// from two Dockerfiles, so each build gets the same onnxruntime in both. The
// AIO kept the CPU wheel on its CUDA builds, and Beat This never reached the
// GPU there.

const AIO_SOURCE = readFileSync(AIO_DOCKERFILE, 'utf8');
const ANALYZER_SOURCE = readFileSync(ANALYZER_DOCKERFILE, 'utf8');

/** One edit to a Dockerfile source, asserting the text it replaces is there once. */
function edit(source: string, from: string, to: string): string {
  assert.equal(source.split(from).length, 2, `expected one ${JSON.stringify(from)}`);
  return source.replace(from, to);
}

test('the real Dockerfile.aio and Dockerfile.analyzer install the same onnxruntime wheels', () => {
  assert.deepEqual(checkOnnxruntimeLockstep(AIO_SOURCE, ANALYZER_SOURCE), []);
  assert.deepEqual(onnxruntimeInstalls(ANALYZER_SOURCE), [
    '[ "$WITH_CUDA" = "1" ] && [ "$TORCH_CUDA" = "cu128" ]: --no-deps onnxruntime-gpu==1.27.0 from https://aiinfra.pkgs.visualstudio.com/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/',
    '!([ "$WITH_CUDA" = "1" ] && [ "$TORCH_CUDA" = "cu128" ]) && [ "$WITH_CUDA" = "1" ]: onnxruntime-gpu==1.20.2 from PyPI',
    '!([ "$WITH_CUDA" = "1" ] && [ "$TORCH_CUDA" = "cu128" ]) && !([ "$WITH_CUDA" = "1" ]): onnxruntime==1.27.0 from PyPI',
  ]);
});

test('the AIO before #2567, the CPU wheel on every build, fails', () => {
  const before = [
    'RUN python3 -m venv /opt/analyzer/venv && \\',
    '    /opt/analyzer/venv/bin/pip install --no-cache-dir --upgrade pip && \\',
    '    /opt/analyzer/venv/bin/pip install --no-cache-dir librosa==0.11.0 soundfile==0.14.0 pyloudnorm==0.2.0 onnxruntime==1.27.0 && \\',
    '    /opt/analyzer/venv/bin/python -c "import onnxruntime"',
  ].join('\n');
  const errors = checkOnnxruntimeLockstep(before, ANALYZER_SOURCE);
  assert.equal(errors.length, 4, errors.join('\n'));
  assert.match(errors[0], /^Dockerfile\.aio lacks the analyzer's onnxruntime install \[.*cu128.*onnxruntime-gpu==1\.27\.0 from .*onnxruntime-cuda-12/);
  assert.match(errors[3], /^Dockerfile\.aio has an onnxruntime install the analyzer lacks \[always: onnxruntime==1\.27\.0 from PyPI\]/);
});

test('a pin bumped in one Dockerfile only fails', () => {
  const aio = edit(AIO_SOURCE, 'onnxruntime-gpu==1.20.2', 'onnxruntime-gpu==1.20.1');
  const errors = checkOnnxruntimeLockstep(aio, ANALYZER_SOURCE);
  assert.equal(errors.length, 2, errors.join('\n'));
  assert.match(errors[0], /lacks the analyzer's onnxruntime install .*onnxruntime-gpu==1\.20\.2/);
  assert.match(errors[1], /the analyzer lacks .*onnxruntime-gpu==1\.20\.1/);
});

test('the CUDA 12 feed swapped for PyPI in one Dockerfile only fails', () => {
  const aio = edit(
    AIO_SOURCE,
    '--index-url https://aiinfra.pkgs.visualstudio.com/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/ \\\n',
    '\\\n',
  );
  const errors = checkOnnxruntimeLockstep(aio, ANALYZER_SOURCE);
  assert.equal(errors.length, 2, errors.join('\n'));
  assert.match(errors[1], /the analyzer lacks .*--no-deps onnxruntime-gpu==1\.27\.0 from PyPI/);
});

test('--no-deps dropped in one Dockerfile only fails', () => {
  const aio = edit(AIO_SOURCE, '--no-cache-dir --no-deps \\', '--no-cache-dir \\');
  assert.equal(checkOnnxruntimeLockstep(aio, ANALYZER_SOURCE).length, 2);
});

test('the same pins under swapped build branches fail', () => {
  const aio = edit(
    edit(AIO_SOURCE, 'pip install --no-cache-dir onnxruntime-gpu==1.20.2;', 'pip install --no-cache-dir SWAP;'),
    'pip install --no-cache-dir onnxruntime==1.27.0;',
    'pip install --no-cache-dir onnxruntime-gpu==1.20.2;',
  ).replace('SWAP', 'onnxruntime==1.27.0');
  const errors = checkOnnxruntimeLockstep(aio, ANALYZER_SOURCE);
  assert.equal(errors.length, 4, errors.join('\n'));
});

test('a later RUN that reinstalls the CPU wheel into the analyzer venv fails', () => {
  const aio = `${AIO_SOURCE}\nRUN /opt/analyzer/venv/bin/pip install --no-cache-dir onnxruntime==1.27.0\n`;
  const errors = checkOnnxruntimeLockstep(aio, ANALYZER_SOURCE);
  assert.deepEqual(errors, [
    "Dockerfile.aio has an onnxruntime install the analyzer lacks [always: onnxruntime==1.27.0 from PyPI]; both CUDA images give each build the same onnxruntime (rule 4)",
  ]);
});

test('an unpinned onnxruntime install still counts, and another venv does not', () => {
  const stray = `${AIO_SOURCE}\nRUN /opt/analyzer/venv/bin/pip install "onnxruntime-gpu<1.24"\n`;
  assert.match(checkOnnxruntimeLockstep(stray, ANALYZER_SOURCE)[0], /\[always: onnxruntime-gpu<1\.24 from PyPI\]/);
  const kokoro = `${AIO_SOURCE}\nRUN /opt/kokoro/venv/bin/pip install onnxruntime==1.27.0\n`;
  assert.deepEqual(checkOnnxruntimeLockstep(kokoro, ANALYZER_SOURCE), []);
});

test('a feed spelled --index-url=URL or -i URL, or a pip3, is read the same', () => {
  const feed = 'https://aiinfra.pkgs.visualstudio.com/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/';
  const equals = edit(AIO_SOURCE, `--index-url ${feed} \\`, `--index-url=${feed} \\`);
  assert.deepEqual(checkOnnxruntimeLockstep(equals, ANALYZER_SOURCE), []);
  const short = edit(AIO_SOURCE, `--index-url ${feed} \\`, `-i ${feed} \\`);
  assert.deepEqual(checkOnnxruntimeLockstep(short, ANALYZER_SOURCE), []);
  const other = edit(AIO_SOURCE, `--index-url ${feed} \\`, '--index-url=https://example.invalid/simple/ \\');
  assert.equal(checkOnnxruntimeLockstep(other, ANALYZER_SOURCE).length, 2);
  const pip3 = `${AIO_SOURCE}\nRUN /opt/analyzer/venv/bin/pip3 install onnxruntime==1.27.0\n`;
  assert.match(checkOnnxruntimeLockstep(pip3, ANALYZER_SOURCE)[0], /\[always: onnxruntime==1\.27\.0 from PyPI\]/);
});

test('a Dockerfile with no onnxruntime install fails instead of passing with nothing compared', () => {
  assert.deepEqual(checkOnnxruntimeLockstep('FROM debian\n', ANALYZER_SOURCE), [
    'Dockerfile.aio: no onnxruntime install into /opt/analyzer/venv/bin/pip found to compare',
  ]);
  assert.deepEqual(checkOnnxruntimeLockstep(AIO_SOURCE, 'FROM debian\n'), [
    'Dockerfile.analyzer: no onnxruntime install into /opt/analyzer/venv/bin/pip found to compare',
  ]);
});
