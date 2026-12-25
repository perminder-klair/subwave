// A forward tagging run asks the LLM again, after its analysis, about the new
// tracks it could not tell before they were measured (tag-library/reask-policy.ts).
// Through the real tag-library.ts against a fake Navidrome, embedding endpoint,
// analyzer and OpenAI-compatible LLM:
//
// - a new track the first ask could not tell is asked again in the same run with
//   its Sound: part, and tagged; the run says so after the analysis and before
//   the vote over the refreshed vectors, which hears the new tags;
// - a track the analysis added nothing to is not asked again;
// - a still-empty second answer is marked under the new question, and the next
//   run asks nothing;
// - a stopped run asks nothing more, and the next run's mood tagging asks it;
// - a track the seed budget left unasked waits for the next run, though its old
//   mark is stale;
// - with a Hot Mix show the run ends by measuring the tracks it added, and
//   only those (music/beat-grid-run.ts; beat-grid-run.test.ts pins the step).
//
// The fake LLM can tell a track only once its Sound: part is in the prompt. The
// fake embedding places a track by its Sound: words: none sits apart from every
// tagged track ("lonely", so the spread cannot tag it), except the prop-* tracks,
// which sit by the calm ones; "upbeat tempo" by each other. node:test runs these
// in file order on one station.
//
// Run: npm test -- tag-reask-cli

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { chatCompletion } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-tag-reask-'));
const controller = fileURLToPath(new URL('../', import.meta.url));

const DIM = 8;
const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map(x => x / n); };
const axis = (i: number, lean = 0) => unit(Array.from({ length: DIM }, (_, j) => (j === i ? 1 : j === 1 - i ? lean : 0)));
const CALM = axis(0);
const UPBEAT = axis(1);
const THIN = axis(0, 0.1);
const LONELY = axis(3);
const PROBE = 'subwave embedding probe';
const vectorFor = (text: string) => {
  if (text.includes('\nSound:')) return text.includes('slow tempo') ? CALM : text.includes('upbeat tempo') ? UPBEAT : axis(2);
  return text.startsWith('Artist prop-') ? THIN : LONELY;
};

const calm = Array.from({ length: 6 }, (_, i) => `calm-${i}`);
// Every track Navidrome lists; a test adds its own.
const songs = [...calm];
const headOf = (id: string) => (id.startsWith('calm-') ? { bpm: 70, key: '8B' } : { bpm: 124, key: '8A' });

// The analyzer has nothing to say about these (no tempo, no key: no Sound: words).
const unmeasurable = new Set<string>();
// The first of these /analyze answers; the others wait until released (a run
// stopped mid-analysis).
const holdIds = new Set<string>();
let holdPassed: string | null = null;
const waiting = new Map<string, () => void>();

// One entry per LLM call: the tracks it asked, and whether each had a Sound: part.
const calls: Array<Array<{ id: string; sound: boolean }>> = [];
const asked = () => calls.flat();
function answerFor(id: string, sound: boolean) {
  if (id.startsWith('stubborn-') || !sound) return { moods: [], energy: 'medium' };
  return { moods: ['energetic'], energy: 'high' };
}
function parseBatch(prompt: string): Array<{ id: string; sound: boolean }> {
  const lines = prompt.split('\n');
  const out: Array<{ id: string; sound: boolean }> = [];
  lines.forEach((line, i) => {
    const m = /^\d+\. Title: ([^ |]+) \|/.exec(line);
    if (m) out.push({ id: m[1], sound: /^\s+Sound: /.test(lines[i + 1] ?? '') });
  });
  return out;
}

const requestSchema = z.object({ path: z.string().optional(), url: z.string().optional(), embed: z.boolean().optional(), facets: z.array(z.string()).min(1).optional() });
// The tracks a facet (a beat grid) was asked for.
const facetsAsked: string[] = [];
function trackIdOf(r: z.infer<typeof requestSchema>): string {
  if (r.path) return decodeURIComponent(r.path.split('/').pop()!.replace(/\.(audio|flac)$/, ''));
  return new URL(r.url!).searchParams.get('id') ?? '';
}

function subsonic(res: ServerResponse, url: URL) {
  const endpoint = (url.pathname.split('/').at(-1) ?? '').replace(/\.view$/, '');
  const sub: Record<string, unknown> = { status: 'ok', version: '1.16.1', type: 'navidrome', serverVersion: '0.58.0', openSubsonic: true };
  const song = (id: string) => ({
    id, title: id, artist: `Artist ${id}`, album: `Album ${id}`, year: 2026, genre: 'House', duration: 240,
    albumId: `al-${id}`, path: `/music/${id}.flac`, suffix: 'flac', size: 100_000, bitRate: 900,
  });
  switch (endpoint) {
    case 'ping': break;
    case 'getScanStatus': sub.scanStatus = { scanning: false }; break;
    case 'getAlbumList2':
      sub.albumList2 = {
        album: Number(url.searchParams.get('offset') ?? 0) > 0
          ? []
          : songs.map(id => ({ id: `al-${id}`, name: `Album ${id}`, artist: `Artist ${id}` })),
      };
      break;
    case 'getAlbum': {
      const id = (url.searchParams.get('id') ?? '').replace(/^al-/, '');
      sub.album = { id: `al-${id}`, name: `Album ${id}`, artist: `Artist ${id}`, year: 2026, song: [song(id)] };
      break;
    }
    case 'stream':
      res.setHeader('content-type', 'audio/flac');
      res.end(Buffer.alloc(1024, 1));
      return;
    default:
      res.statusCode = 404;
      res.end('{}');
      return;
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ 'subsonic-response': sub }));
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const json = (body: unknown) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/v1/chat/completions') {
    const body = JSON.parse(raw);
    const user = (body.messages ?? []).filter((m: { role: string }) => m.role === 'user').map((m: { content: unknown }) =>
      typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    const batch = parseBatch(user);
    calls.push(batch);
    return json(chatCompletion({
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'tag', type: 'function', function: {
        name: body.tool_choice?.function?.name ?? body.tools?.[0]?.function?.name ?? 'emit',
        arguments: JSON.stringify({ results: batch.map(b => answerFor(b.id, b.sound)) }),
      } }] },
    }));
  }
  if (url.pathname.startsWith('/v1/embeddings')) {
    const inputs = z.array(z.string()).parse(JSON.parse(raw).input);
    return json({
      object: 'list', model: 'fixture',
      data: inputs.map((text, index) => ({ object: 'embedding', index, embedding: text === PROBE ? LONELY : vectorFor(text) })),
      usage: { prompt_tokens: 1, total_tokens: 1 },
    });
  }
  if (url.pathname === '/health') {
    return json({ ok: true, engines: ['analyze'], analyze_audio_capable: true, analyze_text_capable: false });
  }
  if (url.pathname === '/analyze') {
    const payload = JSON.parse(raw);
    if (payload.compare_librosa_tempos || payload.score_librosa_pulse) {
      return json({ ok: false, error: 'BPM comparison unsupported' });
    }
    const r = requestSchema.parse(payload);
    const id = trackIdOf(r);
    if (r.facets) {
      facetsAsked.push(id);
      return json({ ok: true, facets: { [r.facets[0]]: { status: 'failed', reason: 'fixture' } } });
    }
    if (holdIds.has(id)) {
      if (holdPassed == null) holdPassed = id;
      else await new Promise<void>(resolve => waiting.set(id, resolve));
    }
    const head = unmeasurable.has(id) ? { bpm: null, key: null } : headOf(id);
    return json({
      ok: true, bpm: head.bpm, key: head.key, intro_ms: 1000, confidence: 0.9,
      loudness_lufs: -10, peak_db: -1, tail_silence_ms: 1500, tail_start_ms: 200_000,
      outro: { startMs: 190_000, ending: 'fade' },
    });
  }
  if (url.pathname === '/auth/login') return json({ token: 'tok' });
  if (url.pathname === '/api/song') return json([]);
  subsonic(res, url);
});
await new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

process.env.STATE_DIR = state;
process.env.ANALYZE_URL = origin;
process.env.NAVIDROME_URL = origin;
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
delete process.env.ANALYZE_AUDIO_EMBEDDING;
delete process.env.ANALYZE_VOCAL_ACTIVITY;
delete process.env.LASTFM_API_KEY;

const preload = join(state, 'network.mjs');
writeFileSync(preload, `
const request = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== ${JSON.stringify(origin)}) return Promise.reject(new Error('external network disabled'));
  return request(input, init);
};
`);

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const { soundWords, trackAcoustics } = await import('../src/music/embeddings.js');
const { tagInputFor, untaggableKey, tagPromptStamp, rememberedUntaggable } = await import('../src/music/tag-library/tag-input.js');
const { tagModelLabel } = await import('../src/music/tag-library/tag-model-label.js');

await settings.load();
await db.open({ embeddingDim: DIM, adoptStoredDim: true });

before(async () => {
  await settings.update({
    llm: { provider: 'openai-compatible', model: 'fixture', compatibleMode: 'local', baseUrl: `${origin}/v1` },
    embedding: {
      enabled: true, provider: 'openai-compatible', model: 'fixture',
      providerBaseUrls: { 'openai-compatible': `${origin}/v1` },
      audioFusionWeight: 0,
      enrichment: { lastfmTags: false, lyrics: false, originalYear: false },
    },
  } as never);
  // The station before the runs: measured, tagged by the LLM and embedded.
  for (const id of calm) {
    addTrack(id);
    db.upsertTrackAnalysis(id, { bpm: 70, musicalKey: '8B', source: 'full' });
    db.upsertTrackTags(id, { moods: ['calm'], energy: 'low', source: 'llm', confidence: 0.9, promptHash: 'seeded', model: 'seeded' });
    db.upsertTrackVector(id, CALM, 2026, soundWords(trackAcoustics(db.getTrack(id)!)));
  }
});
after(async () => {
  for (const release of waiting.values()) release();
  db.close();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await removeTempDir(state);
});

function addTrack(id: string) {
  db.upsertTrackMeta(id, { title: id, artist: `Artist ${id}`, album: `Album ${id}`, year: 2026, genres: ['House'], duration: 240 });
}
const FLAGS = ['--skip-enrich', '--seeds', '20', '--max-rounds', '0', '--no-vocal'];
function spawnRun(flags = FLAGS): { child: ChildProcess; out: () => string; exit: Promise<number | null> } {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', preload, 'src/music/tag-library.ts', ...flags],
    { cwd: controller, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 },
  );
  let out = '';
  child.stdout!.on('data', chunk => { out += chunk; });
  child.stderr!.on('data', chunk => { out += chunk; });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { child, out: () => out, exit };
}
async function tagRun(flags = FLAGS): Promise<string> {
  const run = spawnRun(flags);
  const code = await run.exit;
  assert.equal(code, 0, run.out());
  return run.out();
}
const row = (id: string) => db.getTrack(id)!;
const markOf = (id: string) =>
  (db.requireDb().prepare('SELECT untaggable_key AS k FROM tracks WHERE id = ?').get(id) as { k: string | null }).k;
const keyNow = (id: string) => untaggableKey(tagInputFor(row(id)), tagPromptStamp(), tagModelLabel());
const REASK = /^\[tag\] asking the LLM again about (\d+) new tracks it could not tell, now measured$/m;

test('a new track the model could not tell is asked again once measured, and tagged; the vote after it hears the new tag', async () => {
  const fresh = ['mute-0', 'mute-1'];
  // Held back from the LLM by an earlier answer, so the spread tags it (by the
  // calm tracks), then the vote over its refreshed vector moves it.
  addTrack('prop-0');
  db.markTrackUntaggable('prop-0', keyNow('prop-0'));
  songs.push(...fresh, 'prop-0');
  calls.length = 0;

  const out = await tagRun();
  // First ask without Sound:, then one call with it, for the two mute tracks only.
  assert.equal(calls.length, 2, JSON.stringify(calls));
  assert.deepEqual(calls[0].map(c => c.id).sort(), fresh);
  assert.ok(calls[0].every(c => !c.sound), 'the first ask is blind');
  assert.deepEqual(calls[1].map(c => c.id).sort(), fresh);
  assert.ok(calls[1].every(c => c.sound), 'the second ask carries the Sound: part');
  for (const id of fresh) {
    const t = row(id);
    assert.deepEqual(t.moods, ['energetic'], id);
    assert.equal(t.source, 'llm', `${id}: the LLM's tag stands through the vote`);
    assert.equal(markOf(id), null);
    assert.equal(db.requireDb().prepare('SELECT tagged_measured AS m FROM tracks WHERE id = ?').get(id)!.m, 1);
  }

  // The run's output: the second ask comes after the analysis, before the
  // re-embed of the analysed tracks.
  const ask = REASK.exec(out);
  assert.ok(ask, out);
  assert.equal(ask![1], '2', out);
  const analysed = out.indexOf('Audio analysed — 3 tracks');
  assert.ok(analysed > 0 && analysed < ask!.index, 'after the analysis');
  const done = '[tag] Mood tagging after analysis done — 2/2\n';
  assert.ok(out.includes(done), out);
  assert.ok(out.indexOf(done) < out.lastIndexOf('[tag] Building similarity vectors'), 'before the re-embed');
  assert.match(out, /Done in \d+s — 2 tracks tagged \(2 LLM calls\)/, out);

  // The spread tagged prop-0 calm over its first vector; the vote over the
  // vector it keeps sits it by the tracks the second ask just tagged.
  assert.equal(row('prop-0').source, 'propagated');
  assert.deepEqual(row('prop-0').moods, ['energetic'], out);
  assert.match(out, /^\[tag\] re-voted 1\/1 propagated tracks over their analysed vectors$/m, out);
  assert.ok(out.indexOf(done) < out.indexOf('[tag] re-voted'), 'asked before the vote');
});

test('a track the analysis added nothing to is not asked again; a still-empty answer is marked and the next run asks nothing', async () => {
  unmeasurable.add('nosound-0');
  songs.push('stubborn-0', 'nosound-0');
  calls.length = 0;

  const out = await tagRun();
  assert.equal(calls.length, 2, JSON.stringify(calls));
  assert.deepEqual(calls[0].map(c => c.id).sort(), ['nosound-0', 'stubborn-0']);
  assert.deepEqual(calls[1], [{ id: 'stubborn-0', sound: true }], 'only the measured one, with its Sound: part');
  assert.equal(REASK.exec(out)?.[1], '1', out);
  assert.ok(out.includes('[tag] Mood tagging after analysis done — 0/1 (1 still untaggable)\n'), out);
  // The first ask's line must not promise what the second ask then breaks.
  assert.match(out, /not re-asked until the vocabulary, the model, their metadata or their measured sound changes\)/, out);

  // Both stay untagged, each marked under the question it was last asked.
  for (const id of ['stubborn-0', 'nosound-0']) {
    assert.equal(db.hasTags(id), false, id);
    assert.equal(markOf(id), keyNow(id), `${id}: marked under what a run asks now`);
  }
  const heldBack = rememberedUntaggable(tagPromptStamp(), [tagModelLabel()]);
  assert.ok(heldBack.has('stubborn-0') && heldBack.has('nosound-0'));

  // The next run: nothing new, nothing to ask, at either step.
  calls.length = 0;
  const next = await tagRun();
  assert.deepEqual(asked(), [], 'no LLM call');
  assert.doesNotMatch(next, REASK, next);
  assert.doesNotMatch(next, /Mood tagging after analysis/, next);
  assert.match(next, /held back from the LLM/);
});

test('a run stopped during the analysis asks nothing more; the next run asks the measured track', async () => {
  songs.push('stop-0', 'stop-1');
  holdIds.add('stop-0');
  holdIds.add('stop-1');
  calls.length = 0;

  const run = spawnRun();
  // Wait until the analysis has stored one track's reading while the other hangs.
  const deadline = Date.now() + 90_000;
  while (!(holdPassed != null && db.getTrack(holdPassed)?.bpm != null && waiting.size === 1)) {
    assert.ok(Date.now() < deadline, `the analysis never measured one and waited on the other\n${run.out()}`);
    await new Promise(r => setTimeout(r, 100));
  }
  const measured = holdPassed as string;
  const hanging = [...waiting.keys()][0];
  const firstAsk = calls.length;
  const firstKey = markOf(measured);
  assert.ok(firstKey, 'the first ask could not tell');
  run.child.kill('SIGTERM');
  const code = await run.exit;
  assert.notEqual(code, 0, 'stopped, not finished');
  holdIds.clear();
  waiting.get(hanging)!();
  waiting.delete(hanging);

  assert.equal(calls.length, firstAsk, 'no second ask after the stop');
  assert.doesNotMatch(run.out(), REASK);
  assert.equal(markOf(measured), firstKey, 'its mark is the first question');
  // The question has changed, so the next run's mood tagging asks it.
  assert.ok(!rememberedUntaggable(tagPromptStamp(), [tagModelLabel()]).has(measured));

  // It does, with the Sound: part. The other is held back at the start (nothing
  // measured yet), then measured by this run and asked after its analysis.
  calls.length = 0;
  const next = await tagRun();
  assert.deepEqual(calls, [[{ id: measured, sound: true }], [{ id: hanging, sound: true }]], next);
  assert.equal(REASK.exec(next)?.[1], '1', next);
  for (const id of [measured, hanging]) assert.deepEqual(row(id).moods, ['energetic'], id);
});

test('a track the seed budget left unasked waits for the next run, though its old mark is stale', async () => {
  const old = ['old-0', 'old-1', 'old-2'];
  for (const id of old) {
    addTrack(id);
    db.markTrackUntaggable(id, 'marked under an older model');
  }
  songs.push(...old);
  calls.length = 0;

  const out = await tagRun(['--skip-enrich', '--seeds', '1', '--max-rounds', '0', '--no-vocal']);
  assert.equal(calls[0]?.length, 1, out);
  const seeded = calls[0][0].id;
  assert.ok(old.includes(seeded), seeded);
  // The analysis measured all three; only the one this run asked is asked again.
  assert.deepEqual(calls, [[{ id: seeded, sound: false }], [{ id: seeded, sound: true }]], out);
  assert.equal(REASK.exec(out)?.[1], '1', out);
  const waiting = old.filter(id => id !== seeded);
  for (const id of waiting) {
    assert.ok(row(id).bpm != null, `${id} was measured`);
    assert.equal(db.hasTags(id), false, id);
    assert.equal(markOf(id), 'marked under an older model', `${id}: not asked`);
  }

  calls.length = 0;
  await tagRun();
  assert.deepEqual(asked().map(c => c.id).sort(), waiting, 'the next run asks them');
});

test('with a Hot Mix show the run ends by measuring the track it added, never the older ones', async () => {
  songs.push('zz-new');
  const without = await tagRun();
  assert.doesNotMatch(without, /Hot Mix/);
  assert.deepEqual(facetsAsked, []);

  await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
  await settings.update({ shows: [{ id: 's_mix', name: 'Mix', personaId: settings.get().personas[0].id, hotMix: { enabled: true } }] } as never);
  songs.push('zz-newer');
  const out = await tagRun();
  assert.match(out, /\d+ older tracks have no beat grid.*“Prepare beat grids” on the Library page/, out);
  assert.match(out, /bar structure\): 1 new track\./, out);
  assert.deepEqual([...new Set(facetsAsked)], ['zz-newer'], out);
  assert.ok(out.indexOf('Hot Mix measuring') > out.indexOf('Audio analysed'), out);
});
