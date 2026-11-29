// Doctor warning dismissal & Ollama GPU VRAM detection (#2406):
//   - Heavy local Ollama embedding models loaded in GPU VRAM (/api/ps reports
//     size_vram > 0) do not trigger the CPU/NAS warning.
//   - Individual warnings can be dismissed and restored persistently; dismissed
//     warnings drop out of active warn counts and health badges, while a check
//     that escalates to `fail` always surfaces.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-doctor-dismiss-'));

const doctor = await import('../src/doctor.js');
const { applyDismissals, resetDismissedCache } = await import('../src/doctor/dismissed.js');

test('ollamaModelLoadedOnGpu detects VRAM-backed models and fails closed otherwise', async () => {
  const withVram: typeof fetch = async (input) => {
    assert.equal(String(input), 'http://ollama.local:11434/api/ps');
    return Response.json({
      models: [{ name: 'bge-m3:latest', model: 'bge-m3:latest', size_vram: 1_200_000_000 }],
    });
  };
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3', 'http://ollama.local:11434/', withVram), true);
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3:latest', 'http://ollama.local:11434', withVram), true);
  assert.equal(await doctor.ollamaModelLoadedOnGpu('mxbai-embed-large', 'http://ollama.local:11434', withVram), false);

  const cpuOnly: typeof fetch = async () =>
    Response.json({ models: [{ name: 'bge-m3:latest', size_vram: 0 }] });
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3', 'http://ollama.local:11434', cpuOnly), false);

  const emptyPs: typeof fetch = async () => Response.json({ models: [] });
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3', 'http://ollama.local:11434', emptyPs), false);

  const errored: typeof fetch = async () => new Response('down', { status: 503 });
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3', 'http://ollama.local:11434', errored), false);

  const throwing: typeof fetch = async () => { throw new Error('ECONNREFUSED'); };
  assert.equal(await doctor.ollamaModelLoadedOnGpu('bge-m3', 'http://ollama.local:11434', throwing), false);
});

test('applyDismissals silences matching warnings only and never hides failures', () => {
  const sections = [
    {
      name: 'Music library',
      findings: [
        { label: 'connection', status: 'ok' as const },
        { label: 'embedding model', status: 'warn' as const, detail: 'ollama:bge-m3 · heavy for a local host' },
        { label: 'source: navidrome', status: 'fail' as const, detail: 'unreachable' },
      ],
    },
  ];
  const keys = new Set([
    doctor.warningKey('Music library', 'embedding model'),
    // Even if a key matches a fail or ok finding, only `warn` may be dismissed.
    doctor.warningKey('Music library', 'source: navidrome'),
    doctor.warningKey('Music library', 'connection'),
  ]);
  const projected = applyDismissals(sections, keys);
  assert.equal(projected[0].findings[0].dismissed, undefined);
  assert.equal(projected[0].findings[1].dismissed, true);
  assert.equal(projected[0].findings[2].dismissed, undefined);
  assert.deepEqual(doctor.tallyCounts(projected), { ok: 1, warn: 0, fail: 1, skip: 0 });
});

test('dismissWarning and restoreWarning persist across reloads and update cached summary', async () => {
  await doctor.restoreAllWarnings();
  await doctor.finalizeReport([
    {
      name: 'Music library',
      findings: [
        { label: 'connection', status: 'ok' },
        { label: 'embedding model', status: 'warn', detail: 'ollama:bge-m3 · heavy for a local host' },
      ],
    },
    {
      name: 'Tuning',
      findings: [
        { label: 'loudness', status: 'warn', detail: 'custom target' },
      ],
    },
  ]);

  let summary = await doctor.lastSummary();
  assert.equal(summary.overall, 'attention');
  assert.deepEqual(summary.counts, { ok: 1, warn: 2, fail: 0, skip: 0 });

  // Dismiss one warning: active warn count drops to 1.
  let updated = await doctor.dismissWarning('Music library', 'embedding model');
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 1, fail: 0, skip: 0 });
  assert.equal(updated.report?.sections[0].findings[1].dismissed, true);

  // Dismiss the second warning: station badge immediately flips to healthy.
  updated = await doctor.dismissWarning('Tuning', 'loudness');
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 0, fail: 0, skip: 0 });
  summary = await doctor.lastSummary();
  assert.equal(summary.overall, 'healthy');

  // Persisted to disk: reloading in-memory cache still sees both dismissals.
  resetDismissedCache();
  assert.deepEqual(await doctor.listDismissed(), [
    'Music library::embedding model',
    'Tuning::loudness',
  ]);
  const reloaded = await doctor.lastRun();
  assert.deepEqual(reloaded.report?.counts, { ok: 1, warn: 0, fail: 0, skip: 0 });

  // Restoring one warning brings warn count back to 1 and overall to attention.
  updated = await doctor.restoreWarning('Tuning', 'loudness');
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 1, fail: 0, skip: 0 });
  summary = await doctor.lastSummary();
  assert.equal(summary.overall, 'attention');

  // Restoring all clears every dismissal.
  updated = await doctor.restoreAllWarnings();
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 2, fail: 0, skip: 0 });
  assert.deepEqual(await doctor.listDismissed(), []);
});
