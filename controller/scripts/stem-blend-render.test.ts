// Stem Blend renders (broadcast/stem-blend.ts), end to end over loopback HTTP:
// one server plays both the analyzer sidecar (/health, /analyze) and Navidrome
// (/rest/stream), so the real download, window extraction, render request and
// reply checks all run.
//
// Pinned here:
// - a cold cache separates exactly the two source windows, on the chosen
//   device, and a pair that stops being next is thrown away;
// - a tempo-matched pair sends its map and lasts as long as its incoming bars,
//   and an analyzer too old for the map falls back;
// - a pair with countable bars is heard wider, and the handover the renderer
//   chose airs in two parts, its cues checked against what was separated;
// - a blend waits for a short analyzer job, never into its render's own time,
//   and never for another render;
// - a fallback names the pair, the cause and both tempos in the booth log;
// - Stem Beats takes a pair too far apart for a Stem Blend, and its clip carries
//   where the singers change over;
// - stem windows are kept for reuse only when the station asks for that.
//
// Run: `npm test -- stem-blend-render`.

import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { beatThisModelSha256, type WholeTrackBeatGrid } from '../src/schemas/beat-grid.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const MAX_BYTES = 4096;
const STEM_BYTES = 1000;
const STEM_NAMES = ['drums', 'bass', 'other', 'vocals'];

interface AnalyzeBody {
  path?: string;
  url?: string;
  facets?: string[];
  complete?: boolean;
  stems_device?: 'cpu';
  stem_beats_window?: { destination: string; side: 'head' | 'tail'; startSample: number; endSample: number; cacheKey?: string };
  stem_beats_audition?: {
    outgoing: { startSample: number; endSample: number }; output: string; timing?: { clipFrames: number };
    incoming_grid?: { bars_sec: number[]; beats_per_bar: number }; answer_within_ms?: number;
    incoming: { startSample: number; endSample: number }; stretch?: [number, number][];
    blend?: { outgoing: { startSample: number; endSample: number }; incoming: { startSample: number; endSample: number } };
    handover?: { outgoingLines: { at: number; beat: number | null }[]; incomingLines: { at: number; beat: number | null }[]; outgoingGoesOn: boolean };
  };
}

const seen = { analyze: [] as AnalyzeBody[] };
let onWorkerStart: (() => void) | null = null;
// Set by a test for an analyzer image older than the tempo match: it ignores
// `stretch` and renders the outgoing window's own length.
let ignoresStretch = false;
async function readJson(req: IncomingMessage): Promise<AnalyzeBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function writeStems(dir: string, window: 'head' | 'tail'): void {
  mkdirSync(dir, { recursive: true });
  for (const s of STEM_NAMES) {
    const f = path.join(dir, `${window}-${s}.flac`);
    writeFileSync(f, Buffer.alloc(STEM_BYTES, 1));
  }
  if (window === 'tail') writeFileSync(path.join(dir, 'tail-meta.json'), JSON.stringify({ duration_s: 200, offset_s: 180 }));
  if (window === 'head') writeFileSync(path.join(dir, 'head-meta.json'), JSON.stringify({ file_size: null, duration_sec: null }));
}

// The handover a test has the renderer choose, off what it was sent; unset, it
// answers with the plain blend, as it does for a pair whose singing is unclear.
type Audition = NonNullable<AnalyzeBody['stem_beats_audition']>;
let chooseHandover: ((sent: Audition) => { clipSec: number; handover: Record<string, unknown> }) | null = null;
// What the renderer answers as `handover_sec`.
let handoverSec: unknown;
// Why the renderer made the plain blend, when it was asked for a handover.
let noHandover: unknown;
const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  req.on('error', () => {});
  res.on('error', () => {});
  const url = new URL(req.url || '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true, engines: ['analyze'], analyze_facets_capable: true, analyze_vocal_capable: true,
    }));
    return;
  }
  if (url.pathname.startsWith('/rest/stream')) {
    const body = Buffer.alloc(2048, 0x5a);
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(body.length) });
    res.end(body);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/analyze') {
    const body = await readJson(req);
    seen.analyze.push(body);
    onWorkerStart?.();
    if (body.stem_beats_window) {
      const { destination, side, ...window } = body.stem_beats_window;
      writeStems(destination, side);
      writeFileSync(path.join(destination, 'original-edge.flac'), Buffer.alloc(STEM_BYTES, 1));
      res.end(JSON.stringify({ ok: true, facets: {
        stem_beats_window: { status: 'ok', data: {
          stem_beats_window: { ...window, side, sampleRate: 44100, model: 'htdemucs' },
        } },
      } }));
      return;
    }
    if (body.stem_beats_audition) {
      const { outgoing, incoming, output, stretch, timing } = body.stem_beats_audition;
      const { blend, handover } = body.stem_beats_audition;
      const chosen = handover && chooseHandover?.(body.stem_beats_audition);
      const plain = blend ?? { outgoing, incoming };
      const span = stretch && !ignoresStretch ? plain.incoming : outgoing;
      writeFileSync(output, Buffer.alloc(100));
      for (const part of ['lead.wav', 'entry.wav']) writeFileSync(path.join(path.dirname(output), part), Buffer.alloc(100));
      res.end(JSON.stringify({ ok: true, facets: {
        stem_beats_audition: { status: 'ok', data: {
          stem_beats_audition: {
            path: output, clip_sec: chosen?.clipSec ?? (timing?.clipFrames ?? span.endSample - span.startSample) / 44100, ...(chosen ? { handover: chosen.handover } : stretch || timing ? { kick_shift_ms: -18.04, vocal_swap_sec: 7.48, bass_swap_sec: 8 } : {}),
            ...(timing ? { handover_sec: handoverSec } : {}),
            ...(handover && !chosen ? { no_handover: noHandover } : {}),
            // The clip verifier's reading, with one malformed key (#2636).
            qa: { peak_dbfs: -1.5, kick_drift_median_ms: 2.5, limit_db: 'none' },
          },
        } },
      } }));
      return;
    }
  }
  res.writeHead(404).end();
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address === 'object');
const base = `http://127.0.0.1:${address.port}`;

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-stem-blend-render-'));
process.env.STATE_DIR = stateRoot;
process.env.ANALYZE_URL = base;
process.env.ANALYZE_MAX_BYTES = String(MAX_BYTES);
process.env.NAVIDROME_URL = base;
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
delete process.env.ANALYZE_QUIET_ONLY;

const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const stemCache = await import('../src/music/stem-cache.js');
const analyzer = await import('../src/music/analyzer.js');
const stemBlend = await import('../src/broadcast/stem-blend.js');
const stemBeats = await import('../src/broadcast/stem-beats.js');
const { stemOutgoingLeadSec } = await import('../src/broadcast/queue/pure.js');

await settings.load();
await settings.update({
  personas: settings.get().personas.map(p => ({ ...p, djMode: true })),
  transitions: { pairDrain: true },
});
await db.open({ embeddingDim: 768, adoptStoredDim: true });

after(async () => {
  analyzer.shutdown();
  db.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await removeTempDir(stateRoot);
});

const BARS = [0, 2000, 4000, 6000, 8000, 10_000, 12_000, 14_000];
function addTrack(id: string, grids: { head?: boolean; tail?: boolean } = { head: true, tail: true }): void {
  db.upsertTrackMeta(id, { title: `Song ${id}`, artist: 'A', album: 'B', duration: 200 });
  db.upsertTrackAnalysis(id, {
    bpm: 120,
    bars: grids.head ? BARS : null,
    outro: grids.tail
      ? { startMs: 180_000, ending: 'fade', lufs: -14, bpm: 120, beats: null, bars: BARS.map(b => 180_000 + b) }
      : null,
  });
}

test('a cold-cache Regular Stem Blend renders its exact source windows and discards a swapped pair', async () => {
  await settings.update({
    audio: { wholeTrackBeatGrids: true, beatGridPickTimeDevice: 'cpu' },
    transitions: { stemMixes: true },
  });
  const putGrid = db.requireDb().prepare(
    'INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)',
  );
  const out = { id: 'regular-out', gainDb: 0, replayGain: null };
  const inn = { id: 'regular-in', gainDb: 0, replayGain: null };
  const source = { complete: true as const, sha256: 'a'.repeat(64), bytes: 2048 };
  for (const { id } of [out, inn]) {
    addTrack(id);
    const grid: WholeTrackBeatGrid = {
      version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
      modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200_000,
      beatsMs: Array.from({ length: 400 }, (_, i) => i * 500),
      downbeatsMs: Array.from({ length: 100 }, (_, i) => i * 2000),
      source,
    };
    putGrid.run(id, 'current', JSON.stringify(grid));
  }
  const start = seen.analyze.length;
  const clip = await stemBlend.maybeRenderBlend(out, inn, 300);
  assert.ok(clip);
  assert.deepEqual([clip.outCueSec, clip.inCueSec, clip.clipSec], [164.3, 15.7, 16]);
  const [tail, head, render] = seen.analyze.slice(start);
  assert.equal(tail.stems_device, 'cpu');
  assert.equal(head.stems_device, 'cpu');
  // Wider than the blend, so the renderer can hear where the singers are:
  // thirteen bars before the planned end and four after it, and thirteen of the
  // incoming song. The planned windows ride inside them.
  assert.deepEqual(tail.stem_beats_window, {
    destination: tail.stem_beats_window?.destination, side: 'tail',
    source, startSample: Math.round(153.95 * 44100), endSample: 188 * 44100,
  });
  assert.deepEqual(head.stem_beats_window, {
    destination: head.stem_beats_window?.destination, side: 'head',
    source, startSample: 0, endSample: 26 * 44100,
  });
  assert.ok(render.stem_beats_audition);
  assert.deepEqual(render.stem_beats_audition.blend, {
    outgoing: { startSample: 164 * 44100, endSample: 180 * 44100 }, incoming: { startSample: 0, endSample: 16 * 44100 },
  });
  // The clip verifier's inputs (#2636): the incoming window's downbeats,
  // absolute, with the whole grid's own metre, and the request's own limit.
  assert.deepEqual(render.stem_beats_audition.incoming_grid,
    { bars_sec: [0, 2, 4, 6, 8, 10, 12, 14, 16], beats_per_bar: 4 });
  const within = render.stem_beats_audition.answer_within_ms;
  assert.ok(typeof within === 'number' && within > 0 && within <= 120_000, `answer_within_ms ${within}`);
  // Its reading comes back key by key: the malformed limit is dropped alone.
  assert.deepEqual(clip.qa, { peakDbfs: -1.5, kickDriftMedianMs: 2.5 });
  assert.equal(existsSync(clip.clipPath), true);
  assert.ok(clip.preview);
  assert.equal(existsSync(path.join(clip.preview.directory, '.stem-beats-preview.json')), true);

  await settings.update({ audio: { beatGridPickTimeDevice: 'gpu', analyzeQuietOnly: true } });
  try {
    const before = seen.analyze.length;
    assert.equal(await stemBlend.maybeRenderBlend(out, inn, 300), null);
    assert.equal(seen.analyze.length, before, 'quiet-only skips automatic GPU extraction');
  } finally {
    await settings.update({ audio: { analyzeQuietOnly: false } });
  }

  let adjacent = true;
  let requests = 0;
  const gpuStart = seen.analyze.length;
  onWorkerStart = () => { if (++requests === 3) adjacent = false; };
  try {
    assert.equal(await stemBlend.maybeRenderBlend(out, inn, 300, { pairStillAdjacent: () => adjacent }), null);
    assert.equal(requests, 3);
    assert.equal(seen.analyze[gpuStart]?.stems_device, undefined, 'GPU uses the analyzer preference');
    assert.deepEqual(readdirSync(path.dirname(clip.clipPath)), [path.basename(clip.clipPath)]);
  } finally {
    onWorkerStart = null;
  }
});

test('a Stem Blend waits for a short analyzer job, and gives up where waiting would cost the render', async () => {
  const slot = await import('../src/music/analyzer-job-slot.js');
  const out = { id: 'regular-out', gainDb: 0, replayGain: null };
  const inn = { id: 'regular-in', gainDb: 0, replayGain: null };
  const said: string[] = [];
  const log = (line: string) => said.push(line);
  const held = (job: Parameters<typeof slot.claimAnalyzerJob>[0]) => assert.equal(slot.claimAnalyzerJob(job), true);

  // A background cue fit, let go while the blend waits.
  held('beat-grid');
  const before = seen.analyze.length;
  setTimeout(() => {
    assert.equal(seen.analyze.length, before, 'nothing is asked of a busy analyzer');
    slot.releaseAnalyzerJob('beat-grid');
  }, 250);
  const clip = await stemBlend.maybeRenderBlend(out, inn, 300, { log });
  assert.ok(clip, said.join('\n'));
  assert.match(said[0]!, /^Regular Stem Blend: waited 0\.\ds for the analyzer$/);
  assert.equal(slot.anyAnalyzerJobActive(), false);

  // The job waited for measured one of the two again: the plan is read anew.
  held('pick-time-grid');
  setTimeout(() => {
    db.requireDb().prepare("UPDATE whole_track_beat_grids SET revision = 'newer' WHERE track_id = 'regular-in'").run();
    slot.releaseAnalyzerJob('pick-time-grid');
  }, 150);
  assert.ok(await stemBlend.maybeRenderBlend(out, inn, 300, { log }), 'a newer grid is used, not refused as changed');

  // 80 s before air leaves 30 s of render time: no room to wait.
  held('beat-grid');
  try {
    said.length = 0;
    const asked = Date.now();
    assert.equal(await stemBlend.maybeRenderBlend(out, inn, 80, { log }), null);
    assert.ok(Date.now() - asked < 100);
    assert.deepEqual(said, ['Regular Stem Blend fallback: the analyzer slot is busy']);

    // The pair comes apart during the wait.
    said.length = 0;
    let adjacent = true;
    setTimeout(() => { adjacent = false; }, 120);
    assert.equal(await stemBlend.maybeRenderBlend(out, inn, 300, { log, pairStillAdjacent: () => adjacent }), null);
    assert.deepEqual(said, ['Regular Stem Blend fallback: the pair changed while waiting for the analyzer']);

    // The wait ends at its limit, and leaves the other job its slot.
    const until = Date.now() + 150;
    assert.equal(await slot.claimAnalyzerJobBy('pick-time-stems', until, () => true), false);
    assert.ok(Date.now() >= until && slot.analyzerJobActive('beat-grid'));
  } finally {
    slot.releaseAnalyzerJob('beat-grid');
  }

  // Another render takes minutes: it is never waited for.
  held('pick-time-stems');
  try {
    assert.equal(await slot.claimAnalyzerJobBy('pick-time-stems', Date.now() + 60_000, () => true), false);
  } finally {
    slot.releaseAnalyzerJob('pick-time-stems');
  }
});

test('a tempo-matched Stem Blend sends its map and lasts as long as its incoming bars; an older analyzer falls back', async () => {
  await settings.update({
    audio: { wholeTrackBeatGrids: true, beatGridPickTimeDevice: 'cpu' },
    transitions: { stemMixes: true },
  });
  const putGrid = db.requireDb().prepare(
    'INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)',
  );
  const out = { id: 'matched-out', gainDb: 0, replayGain: null };
  const inn = { id: 'matched-in', gainDb: 0, replayGain: null };
  // 125 BPM into 122.4: 480 ms and 490 ms beats.
  for (const [{ id }, beatMs] of [[out, 480], [inn, 490]] as const) {
    addTrack(id);
    const grid: WholeTrackBeatGrid = {
      version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
      modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200_000,
      beatsMs: Array.from({ length: 400 }, (_, i) => i * beatMs),
      downbeatsMs: Array.from({ length: 100 }, (_, i) => i * 4 * beatMs),
      source: { complete: true, sha256: 'a'.repeat(64), bytes: 2048 },
    };
    putGrid.run(id, 'current', JSON.stringify(grid));
  }
  try {
    const said: string[] = [];
    const clip = await stemBlend.maybeRenderBlend(out, inn, 300, { log: line => said.push(line) });
    assert.ok(clip);
    assert.match(said.join('\n'), /ready \(\S+, tempo matched, kicks moved −18\.0 ms, singers swap at 7\.5s, bass swaps at 8\.0s, plain blend: the renderer gave no reason\)/);
    assert.equal(clip.regular?.vocalSwapSec, 7.48);
    assert.equal(clip.regular?.bassSwapSec, 8);
    assert.equal(clip.clipSec, 15.68);
    assert.equal(clip.inCueSec, 15.38);
    const sent = seen.analyze.at(-1)!.stem_beats_audition!;
    assert.deepEqual(sent.stretch?.at(-1), [15.36 * 44100, 15.68 * 44100].map(Math.round));
    assert.deepEqual(clip.regular?.stretch?.at(-1), [15.36, 15.68].map(at => Math.round(at * 44100) / 44100));
    assert.equal(sent.incoming_grid?.bars_sec.length, 9);

    ignoresStretch = true;
    const lines: string[] = [];
    assert.equal(await stemBlend.maybeRenderBlend(out, inn, 300, { log: line => lines.push(line) }), null);
    assert.match(lines.join('\n'), /fallback: the analyzer returned an invalid regular blend/);
  } finally {
    ignoresStretch = false;
  }
});

test('a Stem Blend hears more of both songs and airs the handover the renderer chose, in two parts', async () => {
  const out = { id: 'matched-out', gainDb: 0, replayGain: null };
  const inn = { id: 'matched-in', gainDb: 0, replayGain: null };
  const render = async (remainingSec = 300) => {
    const said: string[] = [];
    const clip = await stemBlend.maybeRenderBlend(out, inn, remainingSec, { log: line => said.push(line) });
    return { clip, said: said.join('\n'), sent: seen.analyze.at(-1)!.stem_beats_audition! };
  };
  // Four bars of the last line, four without a voice, one of the next song.
  const lastLine = 4 * 1.96, arrives = 8 * 1.96, clipSec = 9 * 1.96;
  const answer = (sent: Audition): Record<string, unknown> => ({
    outgoing_start_sample: sent.handover!.outgoingLines[2].at, incoming_end_sample: sent.handover!.incomingLines[3].at,
    beats: 16, line_ends_sec: lastLine, voice_in_sec: arrives - .49, arrives_sec: arrives, outgoing_rate: 480 / 490,
    outgoing_from: [[0, 100], [lastLine, 107.68]], incoming_from: [[lastLine, 4], [arrives, 4]],
  });
  try {
    chooseHandover = sent => ({ clipSec, handover: answer(sent) });
    const { clip, said, sent } = await render();
    assert.ok(clip);
    // The plain blend sits inside what was separated, and its map still fits it.
    assert.ok(sent.outgoing.startSample < sent.blend!.outgoing.startSample && sent.outgoing.endSample >= sent.blend!.outgoing.endSample);
    assert.ok(sent.incoming.startSample === sent.blend!.incoming.startSample && sent.incoming.endSample > sent.blend!.incoming.endSample);
    assert.equal(sent.stretch!.at(-1)![1], sent.blend!.incoming.endSample - sent.blend!.incoming.startSample);
    assert.match(said, /next singer 16 beats after the last line at 15\.7s/);
    assert.equal(clip.clipSec, clipSec);
    assert.ok(Math.abs(clip.outCueSec - (sent.handover!.outgoingLines[2].at / 44100 + 0.3)) < 1e-3);
    assert.ok(Math.abs(clip.inCueSec - (sent.handover!.incomingLines[3].at / 44100 - 0.3)) < 1e-3);
    assert.ok(clip.leadPath && clip.entryPath && existsSync(clip.leadPath) && existsSync(clip.entryPath));
    assert.equal(stemOutgoingLeadSec({ stemBlend: { ...clip, kind: 'stem-blend' } }), lastLine);
    assert.equal(clip.regular?.stretch, undefined);

    // Singing that is not clear: the plain blend, whole, off the same windows.
    chooseHandover = null;
    noHandover = 'no clear singer near the end of the outgoing song';
    const unclear = await render();
    const plain = unclear.clip;
    assert.match(unclear.said, /ready \(.*plain blend: no clear singer near the end of the outgoing song/);
    assert.equal(plain?.clipSec, 15.68);
    assert.equal(plain?.leadPath, undefined);
    assert.equal(stemOutgoingLeadSec({ stemBlend: { ...plain!, kind: 'stem-blend' } }), 0);

    // An answer reaching past what was separated is not aired.
    for (const wrong of [{ outgoing_start_sample: 0 }, { incoming_end_sample: 1e9 }, { arrives_sec: clipSec + 1 }, { beats: 'x' }]) {
      chooseHandover = sent => ({ clipSec, handover: { ...answer(sent), ...wrong } });
      const refused = await render();
      assert.equal(refused.clip, null, JSON.stringify(wrong));
      assert.match(refused.said, /fallback: the analyzer returned an invalid regular blend/);
    }

    // Too little time to hear more: the plain blend, from its own windows.
    const hurried = await render(72);
    assert.equal(hurried.clip?.clipSec, 15.68);
    assert.equal(hurried.sent.handover, undefined);
    assert.match(hurried.said, /plain blend: too little time to listen for the singers/);

    // An older analyzer says nothing, and the log says that.
    chooseHandover = null;
    noHandover = undefined;
    assert.match((await render()).said, /plain blend: the renderer gave no reason/);
  } finally {
    chooseHandover = null;
    noHandover = undefined;
  }
});

test('a Stem Blend that falls back names the pair, the cause and both tempos in the booth log', async () => {
  const putGrid = db.requireDb().prepare(
    'INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)',
  );
  for (const [id, beatMs] of [['slow-song', 600], ['fast-song', 480], ['no-grid-song', 0]] as const) {
    addTrack(id);
    if (!beatMs) continue;
    const grid: WholeTrackBeatGrid = {
      version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
      modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200_000,
      beatsMs: Array.from({ length: 330 }, (_, i) => i * beatMs),
      downbeatsMs: Array.from({ length: 82 }, (_, i) => i * 4 * beatMs),
      source: { complete: true, sha256: 'a'.repeat(64), bytes: 2048 },
    };
    putGrid.run(id, 'current', JSON.stringify(grid));
  }
  const song = (id: string, title: string) => ({ id, title, gainDb: 0, replayGain: null });
  const said: string[] = [];
  const log = (line: string) => said.push(line);
  assert.equal(await stemBlend.maybeRenderBlend(song('slow-song', 'Slow'), song('fast-song', 'Fast'), 300, { log }), null);
  assert.equal(await stemBlend.maybeRenderBlend(song('slow-song', 'Slow'), song('no-grid-song', 'New'), 300, { log }), null);
  assert.equal(said.length, 2);
  assert.match(said[0], /fallback: "Slow" → "Fast": the tempos are too far apart \(100\.0 into 125\.0 BPM, 25\.0% apart, at most 6% allowed\) · overall 100\.0 into 125\.0 BPM/);
  assert.match(said[1], /fallback: "Slow" → "New": the incoming track has no usable beat grid$/);
});

test('both New Style paths use temporary windows when off and publish reusable keys when on', async () => {
  const { withVerifiedStemWindows } = await import('../src/music/stem-beats-extraction.js');
  const source = { complete: true as const, sha256: 'a'.repeat(64), bytes: 2048 };
  const ids = ['cache-out', 'cache-in'];
  const putGrid = db.requireDb().prepare(
    'INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)',
  );
  const grid: WholeTrackBeatGrid = {
    version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
    modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200_000,
    beatsMs: Array.from({ length: 400 }, (_, i) => i * 500),
    downbeatsMs: Array.from({ length: 100 }, (_, i) => i * 2000), source,
  };
  for (const id of ids) {
    addTrack(id);
    putGrid.run(id, 'current', JSON.stringify(grid));
  }
  const plan = {
    outgoing: { trackId: ids[0], revision: 'current', source, startSample: 100, endSample: 44100 },
    incoming: { trackId: ids[1], revision: 'current', source, startSample: 0, endSample: 44100 },
  };
  await settings.update({ audio: { wholeTrackBeatGrids: true }, transitions: { stemMixes: true, cacheNewStyleStems: false } });
  const run = async (feature: 'stem-beats' | 'stem-blend') => {
    const start = seen.analyze.length;
    await withVerifiedStemWindows(plan, Date.now() + 10_000, () => true, async () => {}, {
      retainOnSuccess: true, cacheFeature: feature,
    });
    return seen.analyze.slice(start).map(request => request.stem_beats_window?.cacheKey);
  };
  assert.deepEqual(await run('stem-beats'), [undefined, undefined]);
  assert.deepEqual(await run('stem-blend'), [undefined, undefined]);
  await settings.update({ transitions: { cacheNewStyleStems: true } });
  const entries = () => readdirSync(stemCache.stemsRoot()).filter(name => stemCache.PICK_WINDOW_DIR.test(name));
  const waitForEntries = async (count: number) => {
    for (let i = 0; i < 250 && entries().length < count; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(entries().length, count);
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  const beats = await run('stem-beats');
  await waitForEntries(2);
  const blend = await run('stem-blend');
  await waitForEntries(4);
  assert.ok(beats.every(key => typeof key === 'string'));
  assert.ok(blend.every(key => typeof key === 'string'));
  assert.notDeepEqual(beats, blend);
  assert.deepEqual(await run('stem-beats'), beats);
  assert.deepEqual(await run('stem-blend'), blend);
  // Simulate preview directories left on disk by a previous controller process.
  const previews = path.join(stemCache.stemsRoot(), 'stembeats', 'pick-time');
  const expired = path.join(previews, '.pick-expired');
  const live = path.join(previews, '.pick-live');
  const incomplete = path.join(previews, '.pick-incomplete');
  for (const directory of [expired, live, incomplete]) mkdirSync(directory);
  writeFileSync(path.join(expired, '.stem-beats-preview.json'), JSON.stringify({ expiresAt: Date.now() - 1000 }));
  writeFileSync(path.join(live, '.stem-beats-preview.json'), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
  await run('stem-beats');
  assert.equal(existsSync(expired), false);
  assert.equal(existsSync(incomplete), false);
  assert.equal(existsSync(live), true);
});

test('a pair too far apart for a Stem Blend renders as Stem Beats, with its singer swap', async () => {
  await settings.update({
    audio: { wholeTrackBeatGrids: true, beatGridPickTimeDevice: 'cpu' },
    transitions: { stemMixes: true },
  });
  const sql = db.requireDb();
  const source = { complete: true as const, sha256: 'c'.repeat(64), bytes: 2048 };
  const cue = { strength: 1, timingSource: 'fitted-grid', timingValidated: true };
  // 120 into 129 BPM: 7% apart, past Stem Blend's 6%.
  const add = (id: string, bpm: number, cues: object) => {
    addTrack(id);
    const beatMs = 60_000 / bpm;
    const grid: WholeTrackBeatGrid = {
      version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
      modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200_000,
      beatsMs: Array.from({ length: Math.floor(200_000 / beatMs) }, (_, i) => Math.round(i * beatMs)),
      downbeatsMs: Array.from({ length: Math.floor(50_000 / beatMs) }, (_, i) => Math.round(i * 4 * beatMs)),
      source,
    };
    sql.prepare('INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)').run(id, 'current', JSON.stringify(grid));
    sql.prepare('INSERT INTO stem_beats_cues (track_id, grid_revision, cues_json) VALUES (?, ?, ?)')
      .run(id, 'current', JSON.stringify({ cuePolicy: 3, incoming: [], outgoing: [], ...cues }));
    return { id, title: id, gainDb: 0, replayGain: null };
  };
  const out = add('beats-out', 120, { outgoing: [{ ...cue, sourceSeconds: 160, phraseEndSeconds: 190, bpm: 120, reason: 'ending' }] });
  const inn = add('beats-in', 129, { incoming: [{ ...cue, sourceSeconds: 24, bpm: 129, reason: 'opening' }] });
  assert.equal(stemBlend.stemBlendSuits(out, inn), false);
  const booth: string[] = [];
  const render = () => stemBeats.maybeRenderStemBeats(out, inn, 300, (_kind, message) => booth.push(message));
  const clip = await render();
  assert.ok(clip, booth.join('\n'));
  assert.equal(clip.beatsPlayback.vocalSwapSec, 7.48);
  assert.match(booth.at(-1)!, /Stem Beats render ready: .*singers swap at 7\.5s/);
  assert.equal(clip.beatsPlayback.handoverSec, undefined, 'an older analyzer names no handover');
  assert.doesNotMatch(booth.at(-1)!, /hands over early/);
  // A handover the renderer moved is published beside the plan, which stays as it was made.
  const { timing } = clip.beatsPlayback;
  const planned = timing.handoverFrame / timing.sampleRate;
  handoverSec = planned - 4;
  const early = await render();
  assert.equal(early?.beatsPlayback.handoverSec, planned - 4);
  assert.deepEqual(early?.beatsPlayback.timing, timing);
  assert.match(booth.at(-1)!, /hands over early at [\d.]+s, planned [\d.]+s/);
  // One outside the overlap is not believed.
  for (const wrong of [planned + 1, timing.incomingEntryFrame / timing.sampleRate, 'x']) {
    handoverSec = wrong;
    assert.equal((await render())?.beatsPlayback.handoverSec, undefined, String(wrong));
  }
});
