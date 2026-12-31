// A tag answer is stored under the model that gave it (#2929). A tagging call
// that is not pinned fails over like any other: a run with one worker (sharing
// off, or a backup that missed the run's start-up probe) and the admin Retag
// route. The answer used to be stamped with the primary's label whatever
// answered, because the LLM layer did not say which leg had, so a track the
// backup could not tell was marked as the primary's own answer and the primary
// never asked about it again, and a track the backup tagged said the primary
// had tagged it.
//
// Pinned here, over real HTTP against two fake OpenAI-compatible servers, the
// primary's refusing every call for credit while it is down (a quota refusal
// fails over at once and then pauses the primary, so the next call goes to the
// backup alone):
//   - after a failover, and on the calls the backup takes alone after it, a
//     "can't tell" is marked under the backup's label and a tag is stamped
//     with it;
//   - with sharing off the run and the schedule's work count both treat that
//     mark as not the primary's, so the primary asks again once it is back;
//   - with sharing on, both hold it back, as they hold a mark the backup left
//     in dual-LLM mode;
//   - the run's per-model tally (the admin tagging panel's, live and at the
//     end) credits each tagged track to the model that answered it;
//   - Retag stores the backup's answer the same way;
//   - a run with no failover stamps and credits the primary, as before.
//
// Run: npm test -- tag-answering-leg

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import express from 'express';
import { chatCompletion } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-tag-answering-leg-'));

// What the fake LLMs answer, by track title, and who was asked.
const answers = new Map<string, { moods: string[]; energy: string }>();
const asked: Array<{ model: string; titles: string[]; refused?: true }> = [];
let primaryDown = false;

function userText(messages: Array<{ role: string; content: unknown }>): string {
  return (messages ?? [])
    .filter(m => m.role === 'user')
    .map(m => typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content) ? m.content.map((p: { text?: string }) => p.text ?? '').join('') : '')
    .join('\n');
}

const app = express();
app.use(express.json());

function llmServer(role: 'primary' | 'backup') {
  return createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (role === 'backup' && url.pathname.startsWith('/library/')) return app(req, res);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/v1/chat/completions') {
      const titles = [...userText(body.messages).matchAll(/^\d+\. Title: (.*?) \| Artist:/gm)].map(m => m[1]);
      if (role === 'primary' && primaryDown) {
        asked.push({ model: body.model, titles, refused: true });
        res.statusCode = 402;
        return res.end(JSON.stringify({ error: { message: 'Insufficient credits', type: 'insufficient_quota' } }));
      }
      asked.push({ model: body.model, titles });
      const results = titles.map(t => answers.get(t) ?? { moods: [], energy: 'medium' });
      return res.end(JSON.stringify(chatCompletion({
        message: { role: 'assistant', content: null, tool_calls: [{ id: 'tag', type: 'function', function: {
          name: body.tool_choice?.function?.name ?? body.tools?.[0]?.function?.name ?? 'emit',
          arguments: JSON.stringify({ results }),
        } }] },
      })));
    }
    if (url.pathname === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: [] }));
    res.end(JSON.stringify({ 'subsonic-response': { status: 'ok' } }));
  });
}

async function listen(server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
// Two hosts: a refusal of the primary's key pauses its host, never the backup's.
const primaryServer = llmServer('primary');
const backupServer = llmServer('backup');
const primaryBase = await listen(primaryServer);
const base = await listen(backupServer);

process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = base;
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
process.env.ADMIN_USER = 'test';
process.env.ADMIN_PASS = 'test';
delete process.env.LASTFM_API_KEY;

const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const settings = await import('../src/settings.js');
const { tagInputFor, untaggableKey, rememberedUntaggable, tagPromptStamp, tagModelLabels } =
  await import('../src/music/tag-library/tag-input.js');
const { tagModelLabel } = await import('../src/music/tag-library/tag-model-label.js');
const { llmTagInBatches, resolveTagConsumers } = await import('../src/music/tag-library/tag.js');
const { PROGRESS_PREFIX } = await import('../src/music/tagger-progress.js');
const { untaggedWorkCount } = await import('../src/broadcast/tag-schedule.js');
const { resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');
const { router: maintenanceRoutes } = await import('../src/routes/library/maintenance.js');
app.use(maintenanceRoutes);
await settings.load();
await library.load();

const PRIMARY = 'openai-compatible:big';
const BACKUP = 'openai-compatible:small';

async function configure({ share, primaryUp }: { share: boolean; primaryUp: boolean }) {
  primaryDown = !primaryUp;
  await settings.update({
    llm: {
      provider: 'openai-compatible', model: 'big', compatibleMode: 'local', baseUrl: `${primaryBase}/v1`,
      fallback: {
        enabled: true, shareTagging: share,
        provider: 'openai-compatible', model: 'small', compatibleMode: 'local', baseUrl: `${base}/v1`,
      },
    },
    embedding: { enabled: false, enrichment: { lastfmTags: false, lyrics: false, originalYear: false } },
  });
  // No hold carried over from the scenario before: a primary that is back has
  // had its pause lifted, as its hourly probe would.
  resetFailoverStickyForTest();
  assert.equal(tagModelLabel(), PRIMARY);
}

after(async () => {
  resetFailoverStickyForTest();
  db.close();
  for (const server of [primaryServer, backupServer]) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  await removeTempDir(root);
});

let mood = '';
beforeEach(() => {
  db.requireDb().exec('DELETE FROM tracks;');
  asked.length = 0;
  mood = settings.moodVocab()[0];
  answers.clear();
  answers.set('[silence]', { moods: [], energy: 'medium' });
  answers.set('Freak on a Leash', { moods: [mood], energy: 'high' });
  db.upsertTrackMeta('silent', { title: '[silence]', artist: '[no artist]', album: 'Follow the Leader', genres: ['Nu Metal'] });
  db.upsertTrackMeta('song', { title: 'Freak on a Leash', artist: 'Korn', album: 'Follow the Leader', genres: ['Nu Metal'] });
  answers.set('Lullaby', { moods: [mood], energy: 'low' });
  db.upsertTrackMeta('calm', { title: 'Lullaby', artist: 'The Cure', album: 'Disintegration', genres: ['Rock'] });
});

const stored = (id: string) => db.requireDb()
  .prepare('SELECT moods, source, model, untaggable_key FROM tracks WHERE id = ?')
  .get(id) as Record<string, string | null>;
const markUnder = (id: string, label: string) =>
  untaggableKey(tagInputFor(db.getTrack(id)!), tagPromptStamp(), label);

// One run's mood tagging: the workers it asked with, the per-model tally it
// returns (what the run's last progress line, and the panel, show), and the
// tally its last live progress line carried.
async function bulkRun(ids: string[]) {
  const consumers = await resolveTagConsumers();
  const log = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => { lines.push(args.join(' ')); };
  let byLeg: Record<string, number>;
  try {
    // One track a batch: the first calls fail over, and once the refusals have
    // paused the primary the next goes to the backup alone.
    ({ byLeg } = await llmTagInBatches(ids, 1, tagPromptStamp(), 'llm', consumers, { phase: 'seed' }));
  } finally {
    console.log = log;
  }
  const progress = lines.filter(l => l.startsWith(PROGRESS_PREFIX)).map(l => JSON.parse(l.slice(PROGRESS_PREFIX.length)));
  return { consumers, byLeg, liveLegs: progress.at(-1)?.llm?.legs };
}

async function retag(id: string, title: string, artist: string) {
  const response = await fetch(`${base}/library/retag`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from('test:test').toString('base64')}` },
    body: JSON.stringify({ id, title, artist, album: 'Follow the Leader', genre: 'Nu Metal' }),
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text);
}

test('sharing off: a failed-over run stores the backup\'s answers under its label, and the primary asks again', async () => {
  await configure({ share: false, primaryUp: false });
  const { consumers, byLeg, liveLegs } = await bulkRun(['silent', 'song', 'calm']);
  assert.deepEqual(consumers.map(c => [c.pin, c.label]), [[undefined, PRIMARY]], 'one unpinned worker');
  // Every answer is the backup's: the primary refused until it was paused,
  // and was not asked after that.
  assert.ok(asked.some(a => a.model === 'big' && a.refused), 'the primary was asked first');
  assert.deepEqual(asked.filter(a => !a.refused).map(a => a.model), ['small', 'small', 'small']);
  assert.deepEqual(asked.slice(-2).map(a => a.model), ['small', 'small'], 'the third track went to the backup alone');

  assert.equal(stored('song').model, BACKUP, 'the tag names the model that gave it');
  assert.equal(stored('calm').model, BACKUP);
  // The panel's tally says so too: two tagged, both by the backup.
  assert.deepEqual(byLeg, { [BACKUP]: 2 });
  assert.deepEqual(liveLegs, { [BACKUP]: 2 });
  assert.equal(stored('silent').untaggable_key, markUnder('silent', BACKUP), 'marked as the backup\'s answer');
  // Not the primary's answer: the next run asks it, and the schedule counts it.
  assert.ok(!rememberedUntaggable(tagPromptStamp(), consumers.map(c => c.label)).has('silent'));
  assert.deepEqual(tagModelLabels(), [PRIMARY]);
  assert.equal(await untaggedWorkCount(), 1);
  const before = asked.length;

  // The primary is back, and asks about the track itself.
  await configure({ share: false, primaryUp: true });
  const { consumers: again } = await bulkRun(db.untaggedIds().filter(id =>
    !rememberedUntaggable(tagPromptStamp(), tagModelLabels()).has(id)));
  assert.deepEqual(asked.slice(before), [{ model: 'big', titles: ['[silence]'] }]);
  assert.equal(stored('silent').untaggable_key, markUnder('silent', PRIMARY));
  assert.ok(rememberedUntaggable(tagPromptStamp(), again.map(c => c.label)).has('silent'));
  assert.equal(await untaggedWorkCount(), 0, 'the primary\'s own can\'t-tell is held');
});

test('a run with no failover stamps and credits the primary, as before', async () => {
  await configure({ share: false, primaryUp: true });
  const { byLeg, liveLegs } = await bulkRun(['silent', 'song', 'calm']);
  assert.deepEqual(asked.map(a => a.model), ['big', 'big', 'big']);
  assert.deepEqual(byLeg, { [PRIMARY]: 2 });
  assert.deepEqual(liveLegs, { [PRIMARY]: 2 });
  assert.equal(stored('song').model, PRIMARY);
  assert.equal(stored('calm').model, PRIMARY);
  assert.equal(stored('silent').untaggable_key, markUnder('silent', PRIMARY));
  assert.equal(await untaggedWorkCount(), 0);
});

test('Retag after a failover stores the backup\'s answer under its label', async () => {
  await configure({ share: false, primaryUp: false });
  const body = await retag('silent', '[silence]', '[no artist]');
  assert.equal(body.untaggable, true);
  assert.equal(stored('silent').untaggable_key, markUnder('silent', BACKUP));
  assert.ok(!rememberedUntaggable(tagPromptStamp(), tagModelLabels()).has('silent'), 'the primary asks again');

  const tagged = await retag('song', 'Freak on a Leash', 'Korn');
  assert.deepEqual(tagged.moods, [mood]);
  assert.equal(stored('song').model, BACKUP);
  assert.deepEqual(asked.filter(a => !a.refused).map(a => a.model), ['small', 'small'], 'only the backup answered');
});

test('sharing on: a mark the backup left after a failover is held by the run and the count alike', async () => {
  await configure({ share: true, primaryUp: false });
  await retag('silent', '[silence]', '[no artist]');
  assert.equal(stored('silent').untaggable_key, markUnder('silent', BACKUP));

  // The backup answers the run's probe, so the run is dual-LLM and asks as both.
  const consumers = await resolveTagConsumers();
  assert.deepEqual(consumers.map(c => c.label), [PRIMARY, BACKUP]);
  assert.deepEqual(tagModelLabels(), consumers.map(c => c.label));
  assert.ok(rememberedUntaggable(tagPromptStamp(), consumers.map(c => c.label)).has('silent'));
  assert.equal(await untaggedWorkCount(), 2, 'only the two untried tracks are work');
});
