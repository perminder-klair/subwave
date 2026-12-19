// The clip verifier wired into the stem renders, log only (#2636 step 1,
// #2640 step 5), controller side:
//  - the worker's `qa` is read key by key: missing, non-object or empty is
//    "not measured" (undefined), a malformed key is dropped alone, never
//    zeroed, and a full reading round-trips snake_case → camelCase;
//  - the booth `mix` line that arms a rendered seam carries the reading as
//    words (absent metrics left out, never printed as 0) and whole in meta,
//    and "QA not measured" when there is none, on a seam that still arms;
//  - the seam read publishes it, leniently re-read from the queue's memory;
//  - the metre sent for the kick readings is the grid's own count, never 4 by
//    default.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-clip-qa-'));
process.env.STATE_DIR = root;
const { clipQaFromWire, parseClipQa, clipQaSchema, seamReadSchema } = await import('../src/schemas/transitions.js');
const { clipQaSummary } = await import('../src/broadcast/clip-qa-log.js');
const { gridBeatsPerBar, verifierGrid } = await import('../src/music/bar-metre.js');
const { buildSeamRead } = await import('../src/broadcast/seam-read.js');
const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');
type Item = Parameters<typeof queue.removeUpcomingItem>[0];

// Every key clip_qa.py writes, as it writes it.
const WIRE = {
  peak_dbfs: -1.23, samples_over_full_scale: 0, loop_duck_db: -3.1, limit_db: 0.0,
  kick_drift_ms: 12.5, kick_drift_median_ms: -4.0, kick_drift_segments: 14, kick_drift_unmatched_segments: 2,
  kick_drift_grid_ms: 6.0, kick_drift_grid_median_ms: 1.0, kick_drift_grid_segments: 16,
  kick_drift_grid_unmatched_segments: 0, vocal_overlap_sec: 0.0, bass_overlap_sec: 1.25,
  level_step_out_db: 0.4, level_step_in_db: -1.6, level_step_db: -1.6,
  energy_dip_db: 2.8, energy_dip_raw_db: 3.1, energy_dip_judged_windows: 40,
  out_vocal_at_blend_start: true, measure_ms: 212.4,
};

test('a full reading round-trips every key, snake_case to camelCase', () => {
  const qa = clipQaFromWire(WIRE);
  assert.ok(qa);
  assert.deepEqual(Object.keys(qa).sort(), Object.keys(clipQaSchema.shape).sort(), 'one key per metric, none missed');
  assert.equal(qa.kickDriftMedianMs, -4.0);
  assert.equal(qa.kickDriftGridUnmatchedSegments, 0);
  assert.equal(qa.vocalOverlapSec, 0, 'a measured zero is kept: zero means measured');
  assert.equal(qa.outVocalAtBlendStart, true);
  assert.deepEqual(parseClipQa(qa), qa, 'the stored form reads back the same');
});

test('missing, non-object or empty qa is not measured', () => {
  for (const missing of [undefined, null, 0, 'qa', true, [], [WIRE], {}, { unknown_key: 1 }]) {
    assert.equal(clipQaFromWire(missing), undefined, JSON.stringify(missing));
    assert.equal(parseClipQa(missing), undefined, JSON.stringify(missing));
  }
});

test('a malformed key is dropped alone, never zeroed', () => {
  const qa = clipQaFromWire({
    ...WIRE,
    peak_dbfs: 'loud',            // not a number
    limit_db: 2.0,                // a limiter never adds gain
    kick_drift_segments: 3.5,     // a count
    bass_overlap_sec: -1,         // a duration
    energy_dip_judged_windows: null,
    out_vocal_at_blend_start: 'yes',
    measure_ms: Number.NaN,
  });
  assert.ok(qa);
  for (const key of ['peakDbfs', 'limitDb', 'kickDriftSegments', 'bassOverlapSec',
    'energyDipJudgedWindows', 'outVocalAtBlendStart', 'measureMs'] as const) {
    assert.equal(key in qa, false, `${key} dropped`);
  }
  assert.equal(qa.kickDriftMedianMs, -4.0, 'the rest survive');
  assert.equal(qa.levelStepDb, -1.6);
});

test('a partial reading keeps exactly what was measured', () => {
  const qa = clipQaFromWire({ peak_dbfs: -2, measure_ms: 3.5 });
  assert.deepEqual(qa, { peakDbfs: -2, measureMs: 3.5 });
});

test('the log words: absent metrics are left out, never printed as 0', () => {
  assert.equal(clipQaSummary(undefined), 'QA not measured');
  assert.equal(clipQaSummary({ measureMs: 4 }), 'QA measured nothing');
  const words = clipQaSummary(clipQaFromWire(WIRE));
  assert.match(words, /^QA kick −4\.0 ms \(B−A median, worst \+12\.5\)/);
  assert.match(words, /2 beats unmatched/);
  assert.match(words, /vocals overlap 0\.0s, bass overlap 1\.3s/);
  assert.match(words, /level step −1\.6 dB/);
  assert.match(words, /peak −1\.2 dBFS/);
  assert.match(words, /loop ducked −3\.1 dB/);
  assert.match(words, /outgoing vocal at the cut/);
  assert.doesNotMatch(words, /limited/, 'a 0 dB limit is no limiting');
  const partial = clipQaSummary({ peakDbfs: -1 });
  assert.equal(partial, 'QA peak −1.0 dBFS');
});

test('the metre is the grid\'s own count', () => {
  const beats = Array.from({ length: 64 }, (_, i) => i * 500);
  // librosa's bars: every 4th beat.
  assert.equal(gridBeatsPerBar(beats, beats.filter((_, i) => i % 4 === 0)), 4);
  // A 3/4 grid.
  assert.equal(gridBeatsPerBar(beats, beats.filter((_, i) => i % 3 === 0)), 3);
  // Bars that disagree (4, 3, 4, 3, …) have no metre: no guess.
  const mixed: number[] = [];
  for (let i = 0, k = 0; i < beats.length; i += k % 2 ? 3 : 4, k++) mixed.push(beats[i]!);
  assert.equal(gridBeatsPerBar(beats, mixed), null);
  // One missed beat in eight bars is still 4/4.
  const missed = beats.filter((_, i) => i !== 9);
  assert.equal(gridBeatsPerBar(missed, beats.filter((_, i) => i % 4 === 0)), 4);
  // Too few bars, or nothing to count.
  assert.equal(gridBeatsPerBar(beats, [0, 2000]), null);
  assert.equal(gridBeatsPerBar([], [0, 2000, 4000, 6000]), null);
  assert.equal(gridBeatsPerBar(null, null), null);
  // A range reads only the bars that start in it.
  const half = [...beats.filter((_, i) => i < 32 && i % 4 === 0), ...beats.filter((_, i) => i >= 32 && (i - 32) % 3 === 0)];
  assert.equal(gridBeatsPerBar(beats, half, 0, 14_000), 4);
  assert.equal(gridBeatsPerBar(beats, half, 16_000, 32_000), 3);
});

test('the verifier grid is the window\'s downbeats, absolute seconds, with the metre', () => {
  const grid = {
    beatsMs: Array.from({ length: 80 }, (_, i) => i * 500),
    downbeatsMs: Array.from({ length: 20 }, (_, i) => i * 2000),
  };
  assert.deepEqual(verifierGrid(grid, 10_000, 18_000), { bars_sec: [10, 12, 14, 16, 18], beats_per_bar: 4 });
  assert.equal(verifierGrid(null, 0, 1000), undefined);
  assert.equal(verifierGrid({ beatsMs: [], downbeatsMs: grid.downbeatsMs }, 0, 18_000), undefined,
    'no metre, no grid: the kick readings stay absent');
});

function seamRead(stemBlend: Item['stemBlend']) {
  const item: Item = { track: { id: 'out', title: 'Out', artist: 'A', duration: 200 }, sent: false, stemBlend };
  return seamReadSchema.parse(buildSeamRead({
    nowMs: 1_000_000, current: null, currentStartedAtMs: null, currentSeamLabel: undefined,
    upcoming: [item], timing: [{ durationSec: 200, airsInSec: 10 }], currentDurationSec: null,
    crossfadeSec: 5, enabledEffects: [], markers: {},
  })).upcoming[0]!;
}

test('the seam read publishes the reading, leniently re-read', () => {
  const qa = clipQaFromWire(WIRE)!;
  const base = { clipPath: '/t/x.wav', outCueSec: 100, inCueSec: 10, kind: 'stem-blend' as const };
  assert.deepEqual(seamRead({ ...base, qa }).clipQa, qa);
  assert.equal(seamRead({ ...base }).clipQa, undefined, 'not measured: absent');
  assert.equal(seamRead(undefined).clipQa, undefined, 'no clip: absent');
  // A saved queue carrying a mangled reading still reads, without the bad key.
  const mangled = { ...qa, peakDbfs: 'x' } as unknown as typeof qa;
  const read = seamRead({ ...base, qa: mangled }).clipQa;
  assert.ok(read && !('peakDbfs' in read) && read.kickDriftMedianMs === -4.0);
});

async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'drain reached the expected phase');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

for (const measured of [true, false]) {
  test(`the armed mix line carries the reading (${measured ? 'measured' : 'not measured'})`, async () => {
    rmSync(config.liquidsoap.queueFile, { force: true });
    await settings.load();
    queue.current = null;
    const outgoing: Item = { track: { id: 'qa-out', title: 'Outgoing', artist: 'A', duration: 300 }, sent: false };
    const incoming: Item = { track: { id: 'qa-in', title: 'Incoming', artist: 'B', duration: 300 }, sent: false };
    queue.upcoming = [outgoing, incoming];
    const clipPath = join(root, `armed-${measured}.wav`);
    writeFileSync(clipPath, 'test render');
    const qa = measured ? clipQaFromWire(WIRE) : undefined;
    const render = queue._renderBlend;
    queue._renderBlend = async () => ({ clipPath, outCueSec: 280, inCueSec: 20, clipSec: 30, ...(qa ? { qa } : {}) });
    let draining: Promise<void> | undefined;
    const poll = setInterval(() => {
      if (existsSync(config.liquidsoap.queueFile)) {
        readFileSync(config.liquidsoap.queueFile, 'utf8');
        rmSync(config.liquidsoap.queueFile, { force: true });
      }
    }, 10);
    try {
      draining = queue.drainToLiquidsoap(true);
      await waitUntil(() => !!outgoing.stemBlend);
      const line = queue.djLog.find(e => e.kind === 'mix' && /Stem Blend armed: Outgoing ✕ Incoming/.test(e.message));
      assert.ok(line, 'the seam armed');
      if (measured) {
        assert.match(line.message, / · QA kick −4\.0 ms/);
        assert.deepEqual(line.meta.clipQa, qa);
        assert.deepEqual(outgoing.stemBlend?.qa, qa, 'the seam keeps it for the seam read');
      } else {
        assert.match(line.message, / · QA not measured$/);
        assert.equal(line.meta.clipQa, null);
        assert.equal(outgoing.stemBlend?.qa, undefined);
      }
      assert.equal(incoming.stemCueInSec, 20, 'the seam is armed exactly as without a reading');
    } finally {
      clearInterval(poll);
      queue._renderBlend = async () => null;
      queue.upcoming = [];
      rmSync(config.liquidsoap.queueFile, { force: true });
      await draining?.catch(() => {});
      queue._renderBlend = render;
    }
  });
}
