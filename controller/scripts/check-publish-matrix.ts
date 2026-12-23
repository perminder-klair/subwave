// Whole-matrix check for .github/workflows/publish-images.yml (#2265).
//
// An image built by more than one matrix entry (today subwave-aio-cuda,
// subwave-analyzer-cuda and subwave-tts-heavy-cuda, one entry per torch wheel)
// carries rules that no
// single job can check, because each job sees only its own entry:
//   1. Exactly one entry is primary. The primary alone takes :latest, the plain
//      version tags and the plain sha- tag, so two primaries race for :latest
//      on every release and whichever job finishes last owns it; none leaves
//      the image without a :latest.
//   2. Each floating tag, a build's `cuda_family` and every name in its
//      `arch_tags`, sits on exactly one entry. Two entries owning :pascal race
//      for it the same way. An architecture tag points at the newest build that
//      still supports its GPU (the CUDA tag table in
//      docs/internals/infrastructure.md).
//   3. The two CUDA images (LOCKSTEP_IMAGES) carry the same tags on the same
//      builds: :latest on the same primary wheel, and each build and
//      architecture tag on the same cuda_family in both. An operator's card
//      names one tag for the AIO and the split stack alike, so a tag moved in
//      one image only would send the same card to different wheels.
//      subwave-tts-heavy-cuda is outside the lockstep on purpose (#2527): its
//      torch is Chatterbox's own upstream pin, not the analyzer's, so a wheel
//      can move for one without the other. Rules 1 and 2 still hold for it.
//   4. Those two images build the analyzer venv from two Dockerfiles
//      (docker/Dockerfile.aio and docker/Dockerfile.analyzer), so the same tag
//      must also get the same onnxruntime: each `pip install` of an
//      onnxruntime wheel into /opt/analyzer/venv, with its pin, its feed, its
//      flags and the build branch it runs under, is the same in both. The AIO
//      once kept the CPU wheel on its CUDA builds, so Beat This could never
//      reach the GPU there (#2567).
// The workflow's tagplan step checks only what one entry can show (a
// cuda_family build says primary: true or false; arch_tags needs a
// cuda_family). This checks the rest, from the controller leg of lint.yml:
//
//   cd controller && npm run check:publish-matrix
//
// scripts/check-publish-matrix.test.ts pins each rule and runs it against the
// real workflow.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
export const WORKFLOW = join(ROOT, '.github', 'workflows', 'publish-images.yml');
export const AIO_DOCKERFILE = join(ROOT, 'docker', 'Dockerfile.aio');
export const ANALYZER_DOCKERFILE = join(ROOT, 'docker', 'Dockerfile.analyzer');

/** One `strategy.matrix.include` entry as YAML parsed it; nothing is assumed. */
export type MatrixEntry = Record<string, unknown>;

/**
 * The build matrix of a publish-images.yml source. Throws when the list is
 * missing or empty, so a restructured workflow fails the check instead of
 * passing it with nothing compared.
 */
export function loadMatrix(source: string): MatrixEntry[] {
  const include = parse(source)?.jobs?.build?.strategy?.matrix?.include;
  if (!Array.isArray(include) || include.length === 0) {
    throw new Error('no jobs.build.strategy.matrix.include list to check');
  }
  return include;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The images that keep the same tags on the same builds (rule 3). Not
 * subwave-tts-heavy-cuda: Chatterbox's torch follows its own pin (#2527).
 */
export const LOCKSTEP_IMAGES = ['subwave-aio-cuda', 'subwave-analyzer-cuda'] as const;

/**
 * Each tag an image's builds carry → the build that carries it: every
 * cuda_family and arch_tags name, plus `latest` for the primary. A single
 * build with no cuda_family stands as `(single build)`.
 */
function tagBuilds(entries: MatrixEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of entries) {
    const family = text(e.cuda_family);
    if (!family) {
      map.set('latest', '(single build)');
      continue;
    }
    if (e.primary === true) map.set('latest', family);
    for (const tag of [family, ...text(e.arch_tags).split(/\s+/).filter(Boolean)]) map.set(tag, family);
  }
  return map;
}

/** Every whole-matrix rule the entries break, one message each; empty when they pass. */
export function checkPublishMatrix(include: MatrixEntry[]): string[] {
  const errors: string[] = [];
  const byImage = new Map<string, MatrixEntry[]>();
  include.forEach((entry, i) => {
    const image = text(entry.image);
    if (!image) {
      errors.push(`matrix entry ${i + 1} has no image`);
      return;
    }
    byImage.set(image, [...(byImage.get(image) ?? []), entry]);
  });

  for (const [image, entries] of byImage) {
    const families = entries.map((e) => text(e.cuda_family));
    const label = (i: number) => (families[i] ? `${image} [${families[i]}]` : image);

    if (entries.length > 1 && families.some((f) => !f)) {
      errors.push(`${image} has ${entries.length} builds, so each needs a cuda_family to name it`);
    }

    // tagplan's own reading: an entry with no cuda_family is the image's only
    // build, so it is primary whatever it says.
    let primaries = 0;
    entries.forEach((e, i) => {
      if (!families[i]) {
        if (text(e.arch_tags)) errors.push(`${label(i)}: arch_tags needs a cuda_family`);
        primaries += 1;
      } else if (e.primary === true) {
        primaries += 1;
      } else if (e.primary !== false) {
        errors.push(`${label(i)} must set primary: true or false`);
      }
    });
    if (primaries !== 1) {
      errors.push(`${image} has ${primaries} primary builds; exactly one takes :latest`);
    }

    const owners = new Map<string, Set<number>>();
    entries.forEach((e, i) => {
      if (!families[i]) return;
      const arch = text(e.arch_tags).split(/\s+/).filter(Boolean);
      for (const tag of [families[i], ...arch]) {
        if (tag === 'latest') {
          errors.push(`${label(i)}: latest is the primary build's plain tag, never a build or architecture tag`);
        }
        owners.set(tag, (owners.get(tag) ?? new Set<number>()).add(i));
      }
    });
    for (const [tag, who] of owners) {
      if (who.size > 1) {
        const names = [...who].map(label).join(', ');
        errors.push(`${image}:${tag} is on ${who.size} builds (${names}); each tag sits on exactly one`);
      }
    }
  }

  const [a, b] = LOCKSTEP_IMAGES;
  const aEntries = byImage.get(a);
  const bEntries = byImage.get(b);
  if (aEntries && bEntries) {
    const aTags = tagBuilds(aEntries);
    const bTags = tagBuilds(bEntries);
    for (const tag of new Set([...aTags.keys(), ...bTags.keys()])) {
      const onA = aTags.get(tag);
      const onB = bTags.get(tag);
      if (onA === onB) continue;
      if (!onA || !onB) {
        const [has, lacks] = onA ? [a, b] : [b, a];
        errors.push(`${has}:${tag} has no ${lacks}:${tag}; both CUDA images carry the same tags`);
      } else {
        errors.push(`${a}:${tag} is on ${onA} but ${b}:${tag} is on ${onB}; both CUDA images keep each tag on the same build`);
      }
    }
  }
  return errors;
}

/**
 * Rule 3 compares the CUDA images only when both are built, so the real
 * workflow must build both: one renamed or dropped would otherwise pass the
 * check with nothing compared. Fixtures that test one image alone skip this.
 */
export function missingLockstepImages(include: MatrixEntry[]): string[] {
  const images = new Set(include.map((e) => text(e.image)));
  return LOCKSTEP_IMAGES.filter((image) => !images.has(image)).map(
    (image) => `no ${image} build, so the CUDA images' lockstep (rule 3) compares nothing`,
  );
}

/** The analyzer venv's pip, the only one rule 4 reads (the AIO's Kokoro venv is its own). */
const ANALYZER_PIP = '/opt/analyzer/venv/bin/pip';
const IS_ANALYZER_PIP = /^\/opt\/analyzer\/venv\/bin\/pip3?$/;

/**
 * Each RUN instruction of a Dockerfile as one line of shell: continuation
 * lines joined, and the comment lines Docker drops from inside one removed.
 */
function runInstructions(source: string): string[] {
  const runs: string[] = [];
  let current: string[] | null = null;
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (current === null) {
      if (!/^RUN\s/i.test(line)) continue;
      current = [];
    } else if (line.startsWith('#')) {
      continue;
    }
    const continues = line.endsWith('\\');
    current.push(continues ? line.slice(0, -1) : line);
    if (!continues) {
      runs.push(current.join(' ').replace(/^RUN\s+/i, ''));
      current = null;
    }
  }
  if (current !== null) runs.push(current.join(' ').replace(/^RUN\s+/i, ''));
  return runs;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Every `pip install` of an onnxruntime wheel into the analyzer venv, in file
 * order, as `<branch>: <flags> <spec> from <feed>`. The branch is the chain of
 * if/elif/else tests it runs under (an elif or else carries the tests before it,
 * negated), so a pin moved to another build reads as a difference too. Only the
 * shell shapes these Dockerfiles use are read: `&&` and `;` lists and
 * if/elif/else/fi.
 */
export function onnxruntimeInstalls(source: string): string[] {
  const installs: string[] = [];
  for (const run of runInstructions(source)) {
    // Each level: the tests of the chain so far and the branch now taken.
    const levels: { tests: string[]; branch: string }[] = [];
    let collecting: { kind: 'if' | 'elif'; parts: string[] } | null = null;
    const open = (kind: 'if' | 'elif', test: string) => {
      if (kind === 'if') levels.push({ tests: [test], branch: test });
      else {
        const level = levels[levels.length - 1];
        if (!level) return;
        level.branch = [...level.tests.map((t) => `!(${t})`), test].join(' && ');
        level.tests.push(test);
      }
    };
    for (let seg of run.split(/\s*(?:&&|;)\s*/)) {
      seg = squash(seg);
      if (!seg) continue;
      if (collecting) {
        if (seg === 'then' || seg.startsWith('then ')) {
          open(collecting.kind, collecting.parts.join(' && '));
          collecting = null;
          seg = seg.slice(4).trim();
          if (!seg) continue;
        } else {
          collecting.parts.push(seg);
          continue;
        }
      }
      const head = /^(if|elif)\s+(.*)$/.exec(seg);
      if (head) {
        collecting = { kind: head[1] as 'if' | 'elif', parts: [head[2]] };
        continue;
      }
      if (seg === 'else' || seg.startsWith('else ')) {
        const level = levels[levels.length - 1];
        if (level) level.branch = level.tests.map((t) => `!(${t})`).join(' && ');
        seg = seg.slice(4).trim();
        if (!seg) continue;
      }
      if (seg === 'fi') {
        levels.pop();
        continue;
      }
      const words = seg.split(' ');
      const pip = words.findIndex((w) => IS_ANALYZER_PIP.test(w));
      if (pip === -1 || words[pip + 1] !== 'install') continue;
      // `--index-url=URL` and `-i URL` read as `--index-url URL`, so a spelling
      // never hides a feed.
      const args = words
        .slice(pip + 2)
        .map((w) => w.replace(/^["']|["']$/g, ''))
        .flatMap((w) => (/^--[a-z-]+=/.test(w) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w]))
        .map((w) => (w === '-i' ? '--index-url' : w));
      const specs = args.filter((w) => /^onnxruntime(-gpu)?\b/.test(w));
      if (!specs.length) continue;
      const feed = (flag: string) => {
        const i = args.indexOf(flag);
        return i === -1 ? null : args[i + 1];
      };
      const flags = args.filter((w) => w === '--no-deps' || w === '--pre').join(' ');
      const from = [feed('--index-url') ?? 'PyPI', feed('--extra-index-url')].filter(Boolean).join(' + ');
      const branch = levels.map((l) => l.branch).join(' && ') || 'always';
      for (const spec of specs) installs.push(`${branch}: ${flags ? `${flags} ` : ''}${spec} from ${from}`);
    }
  }
  return installs;
}

/**
 * Rule 4: the AIO and the analyzer image install the same onnxruntime wheels
 * under the same build branches. Empty when they agree; a Dockerfile with no
 * onnxruntime install at all fails, so a restructured RUN is never passed with
 * nothing compared.
 */
export function checkOnnxruntimeLockstep(aioSource: string, analyzerSource: string): string[] {
  const aio = onnxruntimeInstalls(aioSource);
  const analyzer = onnxruntimeInstalls(analyzerSource);
  const errors: string[] = [];
  if (!analyzer.length) errors.push(`Dockerfile.analyzer: no onnxruntime install into ${ANALYZER_PIP} found to compare`);
  if (!aio.length) errors.push(`Dockerfile.aio: no onnxruntime install into ${ANALYZER_PIP} found to compare`);
  if (errors.length) return errors;
  const missing = (from: string[], other: string[]) => {
    const left = [...other];
    return from.filter((x) => {
      const i = left.indexOf(x);
      if (i === -1) return true;
      left.splice(i, 1);
      return false;
    });
  };
  for (const x of missing(analyzer, aio)) errors.push(`Dockerfile.aio lacks the analyzer's onnxruntime install [${x}]`);
  for (const x of missing(aio, analyzer)) errors.push(`Dockerfile.aio has an onnxruntime install the analyzer lacks [${x}]`);
  if (!errors.length && aio.join('\n') !== analyzer.join('\n')) {
    errors.push('Dockerfile.aio installs the same onnxruntime wheels as Dockerfile.analyzer, in another order');
  }
  return errors.map((e) => `${e}; both CUDA images give each build the same onnxruntime (rule 4)`);
}

function main() {
  let errors: string[];
  let include: MatrixEntry[] = [];
  try {
    include = loadMatrix(readFileSync(WORKFLOW, 'utf8'));
    errors = [...missingLockstepImages(include), ...checkPublishMatrix(include)];
  } catch (err) {
    errors = [(err as Error).message];
  }
  let dockerErrors: string[];
  try {
    dockerErrors = checkOnnxruntimeLockstep(readFileSync(AIO_DOCKERFILE, 'utf8'), readFileSync(ANALYZER_DOCKERFILE, 'utf8'));
  } catch (err) {
    dockerErrors = [(err as Error).message];
  }
  if (errors.length || dockerErrors.length) {
    for (const e of errors) console.error(`publish-images.yml: ${e}`);
    for (const e of dockerErrors) console.error(e);
    process.exit(1);
  }
  const multi = [...new Set(include.filter((e) => text(e.cuda_family)).map((e) => text(e.image)))];
  console.log(
    `publish-images.yml: ${include.length} builds pass` +
      (multi.length ? ` (one primary and one owner per tag for ${multi.join(', ')}; ${LOCKSTEP_IMAGES.join(' and ')} in lockstep)` : ''),
  );
  console.log('Dockerfile.aio and Dockerfile.analyzer install the same onnxruntime wheels');
}

// Importable by scripts/check-publish-matrix.test.ts without exiting.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
