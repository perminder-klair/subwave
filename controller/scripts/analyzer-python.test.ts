// Shim that folds the pure-stdlib Python suites into `npm test`'s *.test.ts
// auto-discovery, so they actually run with the rest of the suite instead of
// only when someone remembers `python3 scripts/<file>.py`. Each suite is
// lightweight and isolated from the analyzer runtime (no torch / demucs /
// librosa / audio), with three exceptions that skip here: vocal_gate_test.py's
// case 7 needs torch and runs only inside the subwave-analyzer-heavy image,
// analyzer_downbeat_test.py's real-model case needs onnxruntime, librosa and
// the Beat This model (included in analyzer images), and every case of
// stem_beats_cues_test.py needs librosa and soundfile. The numerical suites
// use NumPy; when it is unavailable,
// this shim installs the pinned test-only wheel into a temporary directory, so
// a clean checkout's `npm test` is reproducible without modifying the user's
// Python environment. A box without python3 still skips cleanly (exit 0).

import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const SUITES = [
  'stem_beats_evidence_test.py', // synthetic K-weighted evidence; skips without analyzer level dependencies
  'analyzer_sidecar_contract_test.py', // typed missing-path response for URL fallback (#1331)
  'analyzer_embedding_test.py', // batched CLAP + embedding-only backfills (#1426)
  'analyzer_decode_test.py', // incomplete FLAC prefix recovery (#1670)
  'idle_release_test.py', // idle model release + heavy clock (#1099/#1204)
  'vocal_gate_test.py', // vocal-stem gate thresholds (#1125) + DEMUCS_OVERLAP + DEMUCS_MODEL; case 7 needs torch, skips here
  'test_chatterbox_chunk.py', // chatterbox chunk_text (#1130)
  'test_voice_level.py', // the on-air leveller both heavy-engine workers use
  'pocket_tts_runtime_test.py', // PocketTTS language-model cache (#2667)
  'tts_heavy_idle_test.py', // tts-heavy idle unload + cold-engine health (#1579)
  'analyzer_noise_test.py', // decode-noise filter + capability loss (#1300)
  'analyzer_silence_test.py', // edge dead-air measurement (silence trim)
  'stem_beats_peak_test.py', // sample ceiling and source-aligned seam guards
  'clip_qa_test.py', // clip verifier core: one defect per synthetic clip, absent is not zero (#2636)
  'clip_qa_wiring_test.py', // the verifier in the three stem renders, log only, bytes unchanged (#2640 step 5); skips without soundfile
  'stem_tempo_match_test.py', // the New Style tempo match on real audio: kicks stay together, the opening is untouched; skips without soundfile and rubberband
  'stem_handover_test.py', // the Stem Blend handover on real audio: one singer, sixteen beats, the next; else the plain blend's own bytes; skips like the one above
  'analyzer_beat_test.py', // main beat tracking is best-effort (#1647)
  'analyzer_downbeat_test.py', // ANALYZE_DOWNBEATS: off is today's grid, every fallback too; the real-model case skips here
  'analyzer_facets_test.py', // facet functions are pure; path wrappers = decode + facet
  'analyzer_whole_file_test.py', // loudness v2 + edges: one whole-file decode, absolute floor
  'analyzer_tail_placement_test.py', // tail v2: the window ends where the music stops (stored edges)
  'analyzer_loudness_curve_test.py', // tail v3: short-term loudness curve (vs ffmpeg ebur128 where available)
  'analyzer_shared_modes_test.py', // shared stems/transitions written 777/666 whatever the umask
  'analyzer_device_test.py', // cuda self-test + cpu fallback (#2280)
  'pick_window_cache_test.py', // retained window identity and pick-time CPU selection
  'stem_beats_cues_test.py', // Stem Beats cue fitting, window extraction and renders; skips without librosa/soundfile
  'analyzer_half_bar_drop_test.py', // the half-bar drop on a whole-track grid's line, no inference; skips without scipy/ffmpeg
  'analyzer_kick_beats_test.py', // the kicks on a whole-track grid's line, asked with the drop; skips without scipy/ffmpeg
  'analyzer_bar_structure_test.py', // kick, bass, mids and level per bar on a trusted bar line, no inference; skips without scipy/ffmpeg
];

const probe = spawnSync('python3', ['--version'], { stdio: 'ignore' });
if (probe.error || probe.status !== 0) {
  console.log('skipped: python3 not on PATH');
  process.exit(0);
}

const NUMPY_VERSION = '2.5.2';
const pythonEnv = { ...process.env };
let depsDir: string | null = null;
const numpyProbe = spawnSync('python3', ['-c', 'import numpy'], { stdio: 'ignore' });
if (numpyProbe.status !== 0) {
  depsDir = createTempDir(join(tmpdir(), 'subwave-python-test-deps-'));
  console.log(`— installing test dependency numpy==${NUMPY_VERSION}`);
  const install = spawnSync(
    'python3',
    ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--target', depsDir, `numpy==${NUMPY_VERSION}`],
    { stdio: 'inherit' },
  );
  if (install.error || install.status !== 0) {
    console.error(`✗ could not install test dependency numpy==${NUMPY_VERSION}`);
    process.exit(1);
  }
  pythonEnv.PYTHONPATH = pythonEnv.PYTHONPATH ? `${depsDir}:${pythonEnv.PYTHONPATH}` : depsDir;
}

const failed: string[] = [];
try {
  for (const file of SUITES) {
    console.log(`— ${file}`);
    const { status } = spawnSync('python3', [join(scriptsDir, file)], { stdio: 'inherit', env: pythonEnv });
    if (status !== 0) failed.push(file);
  }
} finally {
  if (depsDir) rmSync(depsDir, { recursive: true, force: true });
}

if (failed.length > 0) {
  console.error(`✗ python suite(s) failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('✓ analyzer-python.test.ts passed');
