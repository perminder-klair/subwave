// Doctor warning dismissal & Ollama GPU VRAM detection (#2406):
//   - A heavy local Ollama embedding model wholly in GPU VRAM (/api/ps reports
//     size_vram >= size) does not trigger the CPU/NAS warning; a partial
//     offload is reported as one, with its share.
//   - Individual warnings can be dismissed and restored persistently. A
//     dismissal names section, label AND detail, so a new or changed warning
//     under the same label shows again; dismissed warnings drop out of active
//     warn counts and health badges, while a check that escalates to `fail`
//     always surfaces.
// STATE_DIR is the per-file temp dir the test runner hands every file.
import assert from 'node:assert/strict';
import test from 'node:test';

const doctor = await import('../src/doctor.js');
const { applyDismissals, resetDismissedCache } = await import('../src/doctor/dismissed.js');

const GB = 1_000_000_000;

test('ollamaModelPlacement tells whole-GPU, partial offload and not-loaded apart, failing closed', async () => {
  const ps = (models: unknown[]): typeof fetch => async (input) => {
    assert.equal(String(input), 'http://ollama.local:11434/api/ps');
    return Response.json({ models });
  };
  const whole = ps([{ name: 'bge-m3:latest', model: 'bge-m3:latest', size: 1.2 * GB, size_vram: 1.2 * GB }]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434/', whole), { where: 'gpu' });
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3:latest', 'http://ollama.local:11434', whole), { where: 'gpu' });
  assert.deepEqual(await doctor.ollamaModelPlacement('mxbai-embed-large', 'http://ollama.local:11434', whole), { where: 'unknown' });

  // Some layers on the CPU: an honest share, floored so it never reads 100%.
  const split = ps([{ name: 'bge-m3:latest', size: 2 * GB, size_vram: 1.999 * GB }]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', split), { where: 'partial', vramPercent: 99 });
  const third = ps([{ name: 'bge-m3:latest', size: 3 * GB, size_vram: 1 * GB }]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', third), { where: 'partial', vramPercent: 33 });

  // An exact tag wins over another loaded tag of the same model.
  const twoTags = ps([
    { name: 'bge-m3:fp16', size: 2 * GB, size_vram: 1 * GB },
    { name: 'bge-m3:latest', size: 1.2 * GB, size_vram: 1.2 * GB },
  ]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3:latest', 'http://ollama.local:11434', twoTags), { where: 'gpu' });

  const unknown = { where: 'unknown' };
  const cpuOnly = ps([{ name: 'bge-m3:latest', size: 1.2 * GB, size_vram: 0 }]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', cpuOnly), unknown);
  // No usable size to compare against: not proof it is wholly on the GPU.
  const noSize = ps([{ name: 'bge-m3:latest', size_vram: 1.2 * GB }]);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', noSize), unknown);
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', ps([])), unknown);

  const errored: typeof fetch = async () => new Response('down', { status: 503 });
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', errored), unknown);
  const throwing: typeof fetch = async () => { throw new Error('ECONNREFUSED'); };
  assert.deepEqual(await doctor.ollamaModelPlacement('bge-m3', 'http://ollama.local:11434', throwing), unknown);
});

test('applyDismissals silences the exact matching warning only and never hides failures', () => {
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
    doctor.warningKey('Music library', 'embedding model', 'ollama:bge-m3 · heavy for a local host'),
    // Even if a key matches a fail or ok finding, only `warn` may be dismissed.
    doctor.warningKey('Music library', 'source: navidrome', 'unreachable'),
    doctor.warningKey('Music library', 'connection'),
  ]);
  const projected = applyDismissals(sections, keys);
  assert.equal(projected[0].findings[0].dismissed, undefined);
  assert.equal(projected[0].findings[1].dismissed, true);
  assert.equal(projected[0].findings[2].dismissed, undefined);
  assert.deepEqual(doctor.tallyCounts(projected), { ok: 1, warn: 0, fail: 1, skip: 0 });

  // The same label with a different detail (another model) is a new warning.
  const changed = applyDismissals([{
    name: 'Music library',
    findings: [{ label: 'embedding model', status: 'warn' as const, detail: 'ollama:mxbai-embed-large · heavy for a local host' }],
  }], keys);
  assert.equal(changed[0].findings[0].dismissed, undefined);
  assert.deepEqual(doctor.tallyCounts(changed), { ok: 0, warn: 1, fail: 0, skip: 0 });
});

test('one dismissed warning never silences its neighbours under a shared label', () => {
  const lists = (...shows: string[]) => [{
    name: 'Content',
    findings: shows.map((sh) => ({
      label: 'show lists',
      status: 'warn' as const,
      detail: `"${sh}": no listed jingle exists — its automatic jingle slots are skipped`,
    })),
  }];
  const keys = new Set([
    doctor.warningKey('Content', 'show lists', '"Morning": no listed jingle exists — its automatic jingle slots are skipped'),
  ]);
  const projected = applyDismissals(lists('Morning', 'Late Night'), keys);
  assert.equal(projected[0].findings[0].dismissed, true);
  assert.equal(projected[0].findings[1].dismissed, undefined);
  assert.deepEqual(doctor.tallyCounts(projected), { ok: 0, warn: 1, fail: 0, skip: 0 });
});

test('dismissWarning and restoreWarning persist across reloads and update cached summary', async () => {
  await doctor.restoreAllWarnings();
  const heavy = 'ollama:bge-m3 · heavy for a local host';
  await doctor.finalizeReport([
    {
      name: 'Music library',
      findings: [
        { label: 'connection', status: 'ok' },
        { label: 'embedding model', status: 'warn', detail: heavy },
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

  // A stale detail matches nothing: the warning stays active.
  let updated = await doctor.dismissWarning('Music library', 'embedding model', 'ollama:other');
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 2, fail: 0, skip: 0 });
  await doctor.restoreWarning('Music library', 'embedding model', 'ollama:other');

  // Dismiss one warning: active warn count drops to 1.
  updated = await doctor.dismissWarning('Music library', 'embedding model', heavy);
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 1, fail: 0, skip: 0 });
  assert.equal(updated.report?.sections[0].findings[1].dismissed, true);

  // Dismiss the second warning: station badge immediately flips to healthy.
  updated = await doctor.dismissWarning('Tuning', 'loudness', 'custom target');
  assert.deepEqual(updated.report?.counts, { ok: 1, warn: 0, fail: 0, skip: 0 });
  summary = await doctor.lastSummary();
  assert.equal(summary.overall, 'healthy');

  // Persisted to disk: reloading in-memory cache still sees both dismissals.
  resetDismissedCache();
  assert.deepEqual(await doctor.listDismissed(), [
    { section: 'Music library', label: 'embedding model', detail: heavy },
    { section: 'Tuning', label: 'loudness', detail: 'custom target' },
  ]);
  const reloaded = await doctor.lastRun();
  assert.deepEqual(reloaded.report?.counts, { ok: 1, warn: 0, fail: 0, skip: 0 });

  // The next run finds the same warning with a changed detail: it shows again,
  // and the escalated one surfaces as a failure.
  await doctor.finalizeReport([
    { name: 'Music library', findings: [{ label: 'embedding model', status: 'fail', detail: heavy }] },
    { name: 'Tuning', findings: [{ label: 'loudness', status: 'warn', detail: 'custom target -12 LUFS' }] },
  ]);
  summary = await doctor.lastSummary();
  assert.deepEqual(summary.counts, { ok: 0, warn: 1, fail: 1, skip: 0 });

  // Back to the original warnings: both dismissals still hold.
  await doctor.finalizeReport([
    { name: 'Music library', findings: [{ label: 'embedding model', status: 'warn', detail: heavy }] },
    { name: 'Tuning', findings: [{ label: 'loudness', status: 'warn', detail: 'custom target' }] },
  ]);
  summary = await doctor.lastSummary();
  assert.deepEqual(summary.counts, { ok: 0, warn: 0, fail: 0, skip: 0 });

  // Restoring one warning brings warn count back to 1 and overall to attention.
  updated = await doctor.restoreWarning('Tuning', 'loudness', 'custom target');
  assert.deepEqual(updated.report?.counts, { ok: 0, warn: 1, fail: 0, skip: 0 });
  summary = await doctor.lastSummary();
  assert.equal(summary.overall, 'attention');

  // Restoring all clears every dismissal.
  updated = await doctor.restoreAllWarnings();
  assert.deepEqual(updated.report?.counts, { ok: 0, warn: 2, fail: 0, skip: 0 });
  assert.deepEqual(await doctor.listDismissed(), []);
});

test('two quick dismissals both reach disk', async () => {
  await doctor.restoreAllWarnings();
  await Promise.all([
    doctor.dismissWarning('A', 'one', 'x'),
    doctor.dismissWarning('B', 'two', 'y'),
  ]);
  resetDismissedCache();
  assert.deepEqual(await doctor.listDismissed(), [
    { section: 'A', label: 'one', detail: 'x' },
    { section: 'B', label: 'two', detail: 'y' },
  ]);
  await doctor.restoreAllWarnings();
});
