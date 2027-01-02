// The run log through the real tag-library.ts, against a fake Navidrome, LLM,
// embedding endpoint and analyzer: the banner's steps are the ones the run then
// takes, each once and in that order; a run that fails or is stopped says where
// and why; no address shows more than its host.
//
// Run: npm test -- run-log-cli

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chatCompletion } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-run-log-cli-'));
const controller = fileURLToPath(new URL('../', import.meta.url));
const songs = ['one', 'two', 'three'];
let albumsFail = false;
// Set: the LLM never answers, and this is called when it is asked.
let onAsk: (() => void) | null = null;

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c));
  const raw = Buffer.concat(chunks).toString();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const json = (body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.endsWith('/chat/completions')) {
    if (onAsk) return onAsk();
    const body = JSON.parse(raw);
    const n = [...JSON.stringify(body.messages).matchAll(/\d+\. Title: /g)].length;
    return json(chatCompletion({ message: { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: {
      name: body.tool_choice?.function?.name ?? body.tools?.[0]?.function?.name ?? 'emit',
      arguments: JSON.stringify({ results: Array.from({ length: n }, () => ({ moods: ['calm'], energy: 'low' })) }),
    } }] } }));
  }
  if (url.pathname.endsWith('/embeddings')) {
    const input = ([] as string[]).concat(JSON.parse(raw).input);
    return json({
      object: 'list', model: 'x', usage: { prompt_tokens: 1, total_tokens: 1 },
      data: input.map((_, index) => ({ object: 'embedding', index, embedding: [1, 0, 0, 0, 0, 0, 0, 0] })),
    });
  }
  if (url.pathname.endsWith('/health')) {
    return json({ ok: true, engines: ['analyze'], analyze_audio_capable: true, analyze_text_capable: false });
  }
  if (url.pathname.endsWith('/analyze')) {
    return json({
      ok: true, bpm: 120, key: '8A', intro_ms: 1000, confidence: 0.9, loudness_lufs: -10, peak_db: -1,
      tail_silence_ms: 1500, tail_start_ms: 200_000, outro: { startMs: 190_000, ending: 'fade' },
    });
  }
  const sub: Record<string, unknown> = { status: 'ok', version: '1.16.1', type: 'fixture', serverVersion: '1', openSubsonic: true };
  const endpoint = url.pathname.split('/').at(-1)!.replace(/\.view$/, '');
  const id = (url.searchParams.get('id') ?? '').replace(/^al-/, '');
  const album = (s: string) => ({ id: `al-${s}`, name: `Album ${s}`, artist: `Artist ${s}` });
  if (endpoint === 'getAlbumList2') {
    sub.albumList2 = { album: Number(url.searchParams.get('offset') ?? 0) > 0 ? [] : songs.map(album) };
  } else if (endpoint === 'getAlbum') {
    if (albumsFail) return json({}, 500);
    sub.album = { ...album(id), year: 2026, song: [{
      id, title: id, artist: `Artist ${id}`, album: `Album ${id}`, year: 2026, genre: 'House',
      duration: 240, path: `/m/${id}.flac`, suffix: 'flac', size: 1000,
    }] };
  } else if (endpoint === 'getScanStatus') {
    sub.scanStatus = { scanning: false };
  } else if (endpoint === 'stream') {
    res.writeHead(200, { 'content-type': 'audio/flac' });
    res.end(Buffer.alloc(512, 1));
    return;
  } else if (endpoint !== 'ping') return json({}, 404);
  return json({ 'subsonic-response': sub });
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
// A path, where a reverse proxy could carry a token.
const origin = `http://${host}/s3cret`;

Object.assign(process.env, {
  STATE_DIR: state, NAVIDROME_URL: origin, NAVIDROME_USER: 'fixture', NAVIDROME_PASS: 'fixture', ANALYZE_URL: origin,
});
for (const k of ['LASTFM_API_KEY', 'DISCOGS_TOKEN', 'ANALYZE_AUDIO_EMBEDDING', 'ANALYZE_VOCAL_ACTIVITY', 'RUN_LOG_VERBOSE']) delete process.env[k];
writeFileSync(join(state, 'settings.json'), JSON.stringify({
  llm: { provider: 'openai-compatible', model: 'qwen3', compatibleMode: 'local', baseUrl: `${origin}/v1` },
  embedding: {
    enabled: true, provider: 'openai-compatible', model: 'bge-m3',
    providerBaseUrls: { 'openai-compatible': `${origin}/v1` },
    enrichment: { lastfmTags: false, lyrics: false, originalYear: false },
  },
}));
const db = await import('../src/music/library-db.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  db.close();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await removeTempDir(state);
});

interface Line { kind: string; text: string }
async function run(managed: boolean, flags: string[] = [], stopWhenAsked = false) {
  const env = { ...process.env };
  delete env.SUBWAVE_TAGGER_MANAGED;
  if (managed) env.SUBWAVE_TAGGER_MANAGED = '1';
  const child = spawn(
    process.execPath, ['--import', 'tsx', 'src/music/tag-library.ts', '--max-rounds', '0', '--no-vocal', ...flags],
    { cwd: controller, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 },
  );
  onAsk = stopWhenAsked ? () => { child.kill('SIGTERM'); } : null;
  let out = '';
  child.stdout.on('data', c => { out += c; });
  child.stderr.on('data', c => { out += c; });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const all = out.split('\n');
  const lines: Line[] = managed
    ? all.filter(l => l.startsWith('[event] ')).map(l => JSON.parse(l.slice('[event] '.length)) as Line)
    : all.map(text => ({ kind: '', text }));
  return { code, lines, out, texts: lines.map(l => l.text) };
}

const STEPS = [
  'Read the music library',
  'Fetch track details',
  'Build similarity vectors with bge-m3',
  'Tag moods with qwen3',
  'Spread moods to similar tracks',
  'Check energies against the audio',
  'Analyse the audio',
  'Ask the LLM again about the tracks it could not tell, now measured',
  'Refresh the similarity vectors of the analysed tracks',
];
const numbered = STEPS.map((s, i) => `[${i + 1}/9] ${s}`);

// How each step ended, in the order the lines came.
function endings(texts: string[]): Array<{ mark: string; step: string }> {
  return texts.flatMap(t => {
    const m = /^([✔⚠✖▷]) (\[\d+\/\d+\] .+?) — /.exec(t);
    return m ? [{ mark: m[1], step: m[2] }] : [];
  });
}

test('a stopped run from a shell prints plain lines and says where it stopped', async () => {
  const { code, out, texts } = await run(false, [], true);
  assert.equal(code, 143, out);
  assert.ok(!out.includes('[event]'), 'no sentinel in a terminal');
  assert.ok(texts.some(t => t.startsWith('⚠ [4/9] Tag moods with qwen3 — stopped before the end')), out);
  assert.ok(texts.includes('⚠ The run was stopped (SIGTERM). What it finished is kept, and the next run takes up the rest.'), out);
  assert.ok(texts.some(t => t.startsWith('■ Stopped after ')), out);
  assert.ok(texts.includes('      ▷ [5] Spread moods to similar tracks · not reached'), out);
});

test('a run says its banner, each step once in the banner order, and its summary', async () => {
  const { code, out, texts } = await run(true);
  assert.equal(code, 0, out);
  assert.equal(texts[0], '━━ Tagging run · 9 steps');
  assert.deepEqual(texts.slice(1, 10), STEPS.map((s, i) => `    ${i + 1}. ${s}`));
  assert.equal(texts[10], `    Machines : music server at ${host} · LLM qwen3 at ${host} · embeddings bge-m3 at ${host} · analyzer at ${host}`);
  assert.deepEqual(endings(texts).map(e => e.step), numbered, out);
  const started = texts.filter(t => t.startsWith('▶ ')).map(t => t.slice(2));
  assert.deepEqual(started, numbered.filter(n => started.includes(n)), 'started once each, in order');
  for (const i of [0, 3, 6]) assert.ok(started.includes(numbered[i]), numbered[i]);

  // The analysis keeps its own lines, inside its step.
  const at = (start: string) => texts.findIndex(t => t.startsWith(start));
  assert.ok(at('▶ [7/9]') < at('Audio analysed') && at('Audio analysed') < at('✔ [7/9]'), out);

  const end = at('■ Finished in ');
  assert.match(texts[end], / — \d tracks? tagged by the LLM \(\d LLM calls?\)$/);
  assert.equal(texts[end + 1], '    Step times :');
  assert.deepEqual(texts.slice(end + 2, end + 11).map(t => /\[\d\] (.*) · /.exec(t)?.[1]), STEPS);
  assert.match(texts[end + 11], /^ {4}Library {4}: 3 tracks tagged \(/);
  assert.ok(!texts.some(t => t.includes('s3cret')), 'an address is its host alone');
  assert.ok(!texts.some(t => /facet|propagat|relabel|re-vote|knn|seed budget/i.test(t)
    && !t.startsWith('Audio-derived energy')), 'no internal name outside the analysis\'s own lines');
});

test('a run with nothing to do skips the steps by name, in the same order', async () => {
  const { code, out, texts } = await run(true);
  assert.equal(code, 0, out);
  const ends = endings(texts);
  assert.deepEqual(ends.map(e => e.step), numbered, out);
  assert.equal(ends.map(e => e.mark).join(''), '✔▷▷▷▷▷✔▷▷', out);
});

test('a re-scan announces the passes it redoes', async () => {
  const { code, out, texts } = await run(true, ['--rescan', '--reseed', '--upgrade', '--re-analyze', '--re-enrich']);
  assert.equal(code, 0, out);
  assert.equal(texts[0], '━━ Re-scan run · 5 steps');
  const banner = texts.slice(1, 6).map(t => t.replace(/^ +\d+\. /, ''));
  assert.deepEqual(endings(texts).map(e => e.step), banner.map((s, i) => `[${i + 1}/5] ${s}`), out);
});

test('a library that cannot be read fails the run, its cause the last error', async () => {
  albumsFail = true;
  const { code, lines, out, texts } = await run(true);
  albumsFail = false;
  assert.equal(code, 1, out);
  const cause = lines.filter(l => l.kind === 'error').at(-1)!.text;
  assert.ok(cause.startsWith(`✖ The library could not be read from the music server at ${host} `), cause);
  assert.ok(texts.some(t => t.startsWith('■ Stopped after ')), out);
  assert.doesNotMatch(out, /\n\s+at .*tag-library/, 'a known cause needs no stack trace');
});
