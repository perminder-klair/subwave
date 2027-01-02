// Tests for the whole-file facets in the analysis pass: how `loudness` v2 and
// `edges` are planned, requested and stored, and the opt-in backfill that
// queues them on a regular analysis run.
//
// The contracts pinned here:
//   - an analyzer known to lack the whole-file facets (no ffmpeg, or an image
//     that predates them) gets none planned: they are skipped and counted, not
//     planned into a pass that can only write window figures;
//   - a track planned for whole-file facets alone is never staged: no capped
//     download, one URL request the analyzer's ffmpeg streams;
//   - a track planned for window facets too sends its staged path AND the
//     stream URL, so the whole-file facets still read the whole file;
//   - the answers land as loudness v2 + edges and the pass settles them;
//   - an upgraded library is read once more for the 25 ms levels (#2691), and
//     only by an analyzer that says it gives them, however many runs it takes;
//   - the backfill is off with ANALYZE_WHOLE_FILE=0, and when on it is
//     an ordinary facet plan over the tracks that need either facet.
//
// Real better-sqlite3 DB in a temp STATE_DIR; the analyzer and Navidrome are
// a local HTTP stub. Run: `npm test -- whole-file-pass`.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const requests: Array<Record<string, unknown>> = [];
let streamReads = 0;
let inflight = 0;
let maxInflight = 0;
let wholeFileCapable: boolean | null = true;
// Drop the sample peak from whole-file loudness answers (an incomplete set).
let partialLoudness = false;
// The 25 ms levels (loudness v3): null = an analyzer that predates them.
let fineCapable: boolean | null = null;

function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url?.startsWith('/health')) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: true, engines: ['analyze'], analyze_audio_capable: false, analyze_vocal_capable: false,
      analyze_facets_capable: true, analyze_whole_file_concurrency: 8,
      ...(fineCapable == null ? {} : { analyze_fine_levels_capable: fineCapable }),
      ...(wholeFileCapable == null ? {} : { analyze_whole_file_capable: wholeFileCapable, analyze_loudness_curve_capable: wholeFileCapable }),
    }));
    return;
  }
  if (req.url?.startsWith('/analyze')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const r = JSON.parse(body);
      if (r.compare_librosa_tempos || r.score_librosa_pulse) {
        res.end(JSON.stringify({ ok: false, error: 'BPM comparison unsupported' }));
        return;
      }
      requests.push(r);
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      const ok: Record<string, unknown> = {
        head: { bpm: 99, key: 'Dm', intro_ms: 500, confidence: 0.8 },
        loudness: {
          loudness_lufs: -13.5, peak_db: 0.2, sample_peak_db: -0.3, lra_lu: 8.1, loudness_version: 2,
          loudness_curve: { whole: { startMs: 3000, stepMs: 1000, lufs: [-140, -141] } },
        },
        edges: { edge_lead_ms: 800, edge_tail_ms: 3100, decoded_duration_ms: 213_407 },
      };
      if (fineCapable) Object.assign(ok.loudness as object, {
        loudness_version: 3, fine_levels: { encoding: 'rms-u8', floorDb: -80, frameMs: 25, data: 'AAH/' },
      });
      if (partialLoudness) delete (ok.loudness as Record<string, unknown>).sample_peak_db;
      const facets: Record<string, unknown> = {};
      for (const f of r.facets) facets[f] = { status: 'ok', data: ok[f] };
      res.setHeader('Content-Type', 'application/json');
      setTimeout(() => {
      inflight -= 1;
      res.end(JSON.stringify({
        ok: true, facets,
        source: r.path ? { kind: 'path', duration_s: 214, complete: r.complete ?? null }
          : { kind: 'whole-file', duration_s: 213.407, complete: true },
      }));
      }, 40);
    });
    return;
  }
  // Navidrome stream: the controller's capped staging download.
  streamReads += 1;
  res.setHeader('Content-Type', 'audio/flac');
  res.end(Buffer.alloc(1024, 1));
}

const server = createServer(handler);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
const stateDir = createTempDir(join(tmpdir(), 'subwave-whole-pass-'));
process.env.STATE_DIR = stateDir;
process.env.ANALYZE_URL = `http://127.0.0.1:${port}`;
process.env.NAVIDROME_URL = `http://127.0.0.1:${port}`;
process.env.NAVIDROME_USER = 'u';
process.env.NAVIDROME_PASS = 'p';
delete process.env.ANALYZE_AUDIO_EMBEDDING;
delete process.env.ANALYZE_VOCAL_ACTIVITY;
process.env.ANALYZE_WHOLE_FILE = '0'; // on by default; these runs measure only what they plan
delete process.env.ANALYZE_CONCURRENCY;
process.env.ANALYZE_WHOLE_FILE_CONCURRENCY = '3';

const db = await import('../src/music/library-db.js');
const P = await import('../src/music/acoustics-plan.js');
const { runAnalysisPass, wholeFileBackfillPlan, wholeFileSkipNotice } = await import('../src/music/analyze.js');
const analyzer = await import('../src/music/analyzer.js');
const { config } = await import('../src/config.js');
const setWholeFile = (on: boolean) => { (config.analyzer as { wholeFile: boolean }).wholeFile = on; };
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  analyzer.shutdown();
  server.close();
  db.close();
  await removeTempDir(stateDir);
});

for (const id of ['w1', 'w2', 'w3', 'w4']) {
  db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 214 });
  db.upsertTrackAnalysis(id, { bpm: 100, musicalKey: 'C', loudnessLufs: -9, peakDb: -1, source: 'full' });
}
for (const id of ['a', 'b', 'c']) db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 214 });
for (const id of ['a', 'b', 'c']) db.upsertTrackAnalysis(id, { bpm: 100, musicalKey: 'C', loudnessLufs: -9, peakDb: -1, source: 'full' });
await analyzer.isAvailable();

const plan = (facets: string, ids = db.allTrackIdsOrdered(), wholeFile: boolean | null = true) => {
  const f = P.parseFacets(facets);
  return P.planAcoustics({
    ids, facets: f, where: { kind: 'needs' }, state: db.loadFacetState(f),
    capabilities: { clap: false, demucs: false, tailVocal: false, wholeFile },
  });
};

test('an analyzer without the whole-file facets gets none planned', () => {
  const p = plan('loudness,edges', ['a'], false);
  assert.equal(p.items.length, 0);
  assert.deepEqual(p.byFacet.map((c) => [c.facet, c.skipped]), [
    ['loudness', { 'no-whole-file': 1 }], ['edges', { 'no-whole-file': 1 }],
  ]);
  // Unknown is planned, with a note, like the other capabilities.
  const unknown = plan('edges', ['a'], null);
  assert.equal(unknown.items.length, 1);
  assert.ok(unknown.warnings.some((w) => w.includes('whole-file')), unknown.warnings.join('\n'));
});

test('whole-file facets alone: no staging download, one URL request', async () => {
  requests.length = 0;
  streamReads = 0;
  const stats = await runAnalysisPass({ plan: plan('loudness,edges', ['a']) });
  assert.equal(stats.analyzed, 1);
  assert.equal(streamReads, 0, 'the capped staging download was fetched');
  assert.equal(requests.length, 1);
  const r = requests[0];
  assert.deepEqual(r.facets, ['loudness', 'edges']);
  assert.ok(typeof r.url === 'string' && !('path' in r), JSON.stringify(r));
  const t = db.getTrack('a')!;
  assert.equal(t.loudnessLufs, -13.5);
  assert.equal(t.peakDb, 0.2);
  assert.equal(t.edgeLeadMs, 800);
  assert.equal(t.edgeTailMs, 3100);
  assert.equal(t.decodedDurationMs, 213_407);
  const rows = db.loadFacetState(['loudness', 'edges']).get('a')!;
  assert.deepEqual([rows.get('loudness')?.status, rows.get('loudness')?.version], ['ok', 2]);
  assert.deepEqual([rows.get('edges')?.status, rows.get('edges')?.version], ['ok', 1]);
  assert.ok(!db.facetNeedsIds('edges').includes('a'));
});

test('with a window facet too, the staged path travels with the stream URL', async () => {
  requests.length = 0;
  db.requireDb().prepare(`UPDATE track_facet_status SET version = 0 WHERE track_id = 'b' AND facet = 'head'`).run();
  await runAnalysisPass({ plan: plan('head,edges', ['b']) });
  assert.equal(requests.length, 1);
  const r = requests[0];
  assert.deepEqual(r.facets, ['head', 'edges']);
  assert.ok(typeof r.path === 'string', JSON.stringify(r));
  assert.ok(typeof r.stream_url === 'string' && String(r.stream_url).includes('/rest/'), JSON.stringify(r));
  assert.equal(db.getTrack('b')!.edgeTailMs, 3100);
});

test('whole-file-only plans take their own, wider lane', async () => {
  maxInflight = 0;
  await runAnalysisPass({ plan: plan('edges', ['w1', 'w2', 'w3', 'w4']) });
  // ANALYZE_WHOLE_FILE_CONCURRENCY (3), under the sidecar's own cap (8);
  // ANALYZE_CONCURRENCY is 1.
  assert.equal(maxInflight, 3);
  db.requireDb().prepare(`UPDATE track_facet_status SET version = 0 WHERE facet = 'head' AND track_id IN ('w1','w2')`).run();
  maxInflight = 0;
  await runAnalysisPass({ plan: plan('head,edges', ['w1', 'w2']) });
  assert.equal(maxInflight, 1, 'a window facet keeps the analyze pool width');
});

test('the backfill is off with ANALYZE_WHOLE_FILE=0, and plans when on', async () => {
  assert.equal(config.analyzer.wholeFile, false, 'switched off by the env (on by default: whole-file-default.test.ts)');
  assert.equal(await wholeFileBackfillPlan(), null);
  setWholeFile(true);
  try {
    const p = await wholeFileBackfillPlan();
    assert.ok(p);
    assert.deepEqual(p.facets, ['loudness', 'edges']);
    // a is done; b still needs loudness v2; c needs both.
    assert.deepEqual(
      p.items.filter((i) => ['a', 'b', 'c'].includes(i.id)).map((i) => [i.id, i.facets]),
      [['b', ['loudness']], ['c', ['loudness', 'edges']]],
    );
    const capped = await wholeFileBackfillPlan(1);
    assert.equal(capped?.items.length, 1);
    wholeFileCapable = false;
    await analyzer.refreshCapabilities();
    assert.equal((await wholeFileBackfillPlan())?.items.length ?? 0, 0);
    // An analyzer that predates the facets says nothing: not enough to widen.
    wholeFileCapable = null;
    await analyzer.refreshCapabilities();
    assert.equal((await wholeFileBackfillPlan())?.items.length ?? 0, 0);
  } finally {
    setWholeFile(false);
    wholeFileCapable = true;
    await analyzer.refreshCapabilities();
  }
});

test('a whole-file loudness answer missing a figure is a failure, never a partial row', async () => {
  partialLoudness = true;
  try {
    await runAnalysisPass({ plan: plan('loudness', ['c']) });
  } finally {
    partialLoudness = false;
  }
  const t = db.getTrack('c')!;
  assert.equal(t.loudnessLufs, -9, 'the window figure stays');
  const row = db.requireDb()
    .prepare(`SELECT loudness_version AS v, sample_peak_db AS sp FROM tracks WHERE id = 'c'`)
    .get() as { v: number | null; sp: number | null };
  assert.deepEqual(row, { v: null, sp: null });
  // The row still describes the kept window figure (v1, due), with the
  // failed attempt counted and named.
  const cell = db.loadFacetState(['loudness']).get('c')!.get('loudness')!;
  assert.deepEqual([cell.status, cell.version, cell.attempts], ['ok', 1, 1]);
  const err = db.requireDb().prepare(`SELECT analyze_error AS e FROM tracks WHERE id = 'c'`).get() as { e: string };
  assert.match(err.e, /loudness: incomplete whole-file loudness answer/);
  assert.ok(db.facetNeedsIds('loudness').includes('c'), 'still due: the next run asks again');
});

test('the backfill says whether the analyzer lacks the facets or has not said', async () => {
  // Known to lack them: rebuild. Not said: an old image, or not ready yet.
  assert.match(wholeFileSkipNotice(false), /reports it cannot run it .*rebuild the analyzer/);
  assert.match(wholeFileSkipNotice(null), /has not said whether it can run it/);
  assert.doesNotMatch(wholeFileSkipNotice(null), /reports it cannot/);
  // On by default, so both name the opt-out as well as the rebuild.
  for (const c of [false, null]) assert.match(wholeFileSkipNotice(c), /turn it off.*the Library page’s tagging panel, or ANALYZE_WHOLE_FILE=0/);
  // A capability that turned up after the first probe is read before planning.
  setWholeFile(true);
  wholeFileCapable = null;
  await analyzer.refreshCapabilities();
  assert.equal(analyzer.wholeFileAvailable(), null);
  wholeFileCapable = true; // the pool came up since: the backfill asks again
  try {
    assert.ok(((await wholeFileBackfillPlan())?.items.length ?? 0) > 0);
    assert.equal(analyzer.wholeFileAvailable(), true);
  } finally {
    setWholeFile(false);
  }
});

test('the upgrade re-read: held on an older analyzer, once on a newer one', async () => {
  const run = async () => {
    const before = requests.length;
    const p = await wholeFileBackfillPlan();
    if (p?.items.length) await runAnalysisPass({ plan: p });
    return { n: requests.length - before, held: p?.byFacet[0]?.skipped['no-fine'] ?? 0 };
  };
  const levels = (id: string) => (db.requireDb().prepare('SELECT loudness_version AS v, fine_levels IS NOT NULL AS f FROM tracks WHERE id = ?').get(id));
  setWholeFile(true);
  try {
    await run(); // whatever the tests above left to measure, on the older analyzer
    const total = db.allTrackIdsOrdered().length;
    assert.deepEqual(levels('a'), { v: 2, f: 0 });
    // Every later run on it, and on one that says it cannot: nothing is read.
    for (const cap of [null, false]) {
      fineCapable = cap;
      await analyzer.refreshCapabilities();
      assert.deepEqual(await run(), { n: 0, held: total }, String(cap));
    }
    fineCapable = true;
    await analyzer.refreshCapabilities();
    const reads = requests.length;
    assert.equal((await run()).n, total, 'each track once');
    assert.ok(requests.slice(reads).every(r => (r.facets as string[]).join() === 'loudness'), 'for the loudness alone');
    assert.deepEqual(levels('a'), { v: 3, f: 1 });
    assert.deepEqual(await run(), { n: 0, held: 0 });
  } finally {
    setWholeFile(false);
    fineCapable = null;
    await analyzer.refreshCapabilities();
  }
});
