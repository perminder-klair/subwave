// A fake WebRouter command line stands in for the real one: it records its
// argv and environment and answers by the query. The live search capture is
// kept outside the patch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import * as settings from '../src/settings.js';
import { setCache } from '../src/settings/store.js';
import { searchReady, searchWeb } from '../src/skills/web-search.js';
import {
  buildWebRouterArgs, parseWebRouterResponse, webrouterEnv, webrouterFailure, webrouterSearch,
} from '../src/skills/webrouter-search.js';
import { searchProviderEntry } from '../src/schemas/settings.js';
import { extractLyricTrackHints } from '../src/llm/internal/tools/picker/tools/identify-requested-track.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'webrouter-test-'));
const record = join(dir, 'last-call.json');
const fake = join(dir, 'webrouter');
writeFileSync(fake, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const argv = process.argv.slice(2);
writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv, env: process.env }));
const query = argv[argv.indexOf('--') + 1] || '';
if (query === 'fails') {
  process.stderr.write(JSON.stringify({ error: { type: 'AllProvidersFailedError', message: 'no backend could serve the request: rate limit' } }));
  process.exit(1);
}
if (query === 'deadline') {
  process.stderr.write(JSON.stringify({ error: { type: 'DeadlineExceededError', message: 'had not answered' } }));
  process.exit(1);
}
if (query === 'garbage') { process.stdout.write('not json'); process.exit(0); }
if (query === 'empty') { process.stdout.write(JSON.stringify({ provider: 'nimble', results: [], cost_usd: 0 })); process.exit(0); }
process.stdout.write(JSON.stringify({
  provider: 'nimble', cost_usd: 0, answer: null,
  results: [
    { title: 'Radiohead announce tour', url: 'https://example.org/a', description: 'The band  will tour &amp; play\\nnew songs.', content: 'ignored when a description exists' },
    { title: 'Second', url: 'https://example.org/b', description: '', content: 'Falls back to content.' },
  ],
}));
`);
chmodSync(fake, 0o755);
const lastCall = (): { argv: string[]; env: Record<string, string> } => JSON.parse(readFileSync(record, 'utf8'));

const originalBin = config.search.webrouterBin;
const originalSearch = structuredClone(settings.get().search);
config.search.webrouterBin = fake;
test.after(async () => {
  config.search.webrouterBin = originalBin;
  await settings.update({ search: originalSearch });
  await removeTempDir(dir);
});

test('catalogue: WebRouter is a keyless choice that takes no key', () => {
  const entry = searchProviderEntry('webrouter');
  assert.equal(entry?.group, 'keyless');
  assert.equal(entry?.key, 'none');
  assert.match(entry?.label ?? '', /^WebRouter /);
});

test('args: five results, web only, the recency window, and the query after --', () => {
  assert.deepEqual(buildWebRouterArgs('Radiohead musician latest news', 'week'),
    ['search', '-n', '5', '--no-data-apis', '--timeout', '25', '--recency', 'week', '--', 'Radiohead musician latest news']);
  // No recency asked, none sent; a query that starts with a dash stays a query.
  assert.deepEqual(buildWebRouterArgs('-n 50 lyrics').slice(-2), ['--', '-n 50 lyrics']);
  assert.ok(!buildWebRouterArgs('x').includes('--recency'));
});

test('parse: description first, content as fallback, cleanup, 300-char cap, five at most', () => {
  const out = parseWebRouterResponse({
    answer: null,
    results: [
      { title: 'A', description: 'Rock &amp; roll <b>never</b>\n dies.', content: 'not this' },
      { title: 'B', description: '', content: 'From content.' },
      { title: 'C', description: 'x'.repeat(900) },
      { title: '', description: 'no title' },
      { title: 'D' },
      null, 4,
    ],
  });
  assert.deepEqual(out.results.slice(0, 2), [
    { title: 'A', content: 'Rock & roll never dies.' },
    { title: 'B', content: 'From content.' },
  ]);
  assert.equal(out.results[2].content.length, 300);
  assert.equal(out.results.length, 3);
  assert.equal(out.answer, '');
  assert.equal(parseWebRouterResponse({ answer: 'Short  answer', results: [] }).answer, 'Short answer');
  assert.deepEqual(parseWebRouterResponse(null), { answer: '', results: [] });
  assert.deepEqual(parseWebRouterResponse({ results: 'nope' }), { answer: '', results: [] });
  const many = { results: Array.from({ length: 9 }, (_, i) => ({ title: `T${i}`, description: 'd' })) };
  assert.equal(parseWebRouterResponse(many).results.length, 5);
});

test('parse: http(s) links are passed on; any other link is dropped and the row kept', () => {
  const links = [
    ' https://www.azlyrics.com/lyrics/drake/hotlinebling.html ', 'http://example.org/b',
    'javascript:alert(1)', '/relative/path', 'ftp://files.example.com/a.txt', 'https://', 'not a url', 42,
  ];
  const out = parseWebRouterResponse({ results: links.map((url, i) => ({ title: `T${i}`, url, description: 'd' })) });
  assert.deepEqual(out.results.map((r) => r.url), ['https://www.azlyrics.com/lyrics/drake/hotlinebling.html', 'http://example.org/b', undefined, undefined, undefined]);
  assert.equal(out.results.length, 5, 'a row without a usable link is still a result');
  assert.ok(out.results.slice(2).every((r) => !('url' in r)));
});

test('lyric requests: a WebRouter hit on a trusted lyric host outranks one without a link', () => {
  const web = parseWebRouterResponse({ results: [
    { title: 'Someone Else - Other Song Lyrics', url: 'javascript:void(0)', description: 'Other Song lyrics.' },
    {
      title: 'Drake - Hotline Bling Lyrics | AZLyrics.com',
      url: 'https://www.azlyrics.com/lyrics/drake/hotlinebling.html',
      description: '"Hotline Bling" lyrics. You used to call me on my cell phone.',
    },
  ] });
  assert.deepEqual(extractLyricTrackHints(web).slice(0, 2), [
    { title: 'Hotline Bling', artist: 'Drake' },
    { title: 'Other Song', artist: 'Someone Else' },
  ]);
});

test('failure messages: WebRouter errors keep their type, a deadline reads as a timeout', () => {
  assert.equal(webrouterFailure(JSON.stringify({ error: { type: 'DeadlineExceededError', message: 'x' } }), '').message, 'WebRouter timed out');
  assert.equal(webrouterFailure(JSON.stringify({ error: { type: 'BudgetExceededError', message: "Nothing fits the call's budget: nimble: no time left" } }), '').message,
    'WebRouter timed out', 'out of time before the next backend starts');
  assert.match(webrouterFailure(JSON.stringify({ error: { type: 'BudgetExceededError', message: 'tavily: over max_cost' } }), '').message,
    /^WebRouter BudgetExceededError: tavily: over max_cost$/);
  assert.match(webrouterFailure(JSON.stringify({ error: { type: 'AllProvidersFailedError', message: 'rate limit' } }), '').message,
    /^WebRouter AllProvidersFailedError: rate limit$/);
  assert.match(webrouterFailure('Traceback …', 'Command failed').message, /^WebRouter Command failed$/);
});

test('no API key reaches WebRouter: the child gets PATH and nothing else', async () => {
  const names = ['SEARCH_API_KEY', 'TAVILY_API_KEY', 'EXA_API_KEY', 'NIMBLE_API_KEY', 'YDC_API_KEY',
    'PARALLEL_API_KEY', 'KEENABLE_API_KEY', 'BRAVE_API_KEY', 'TAVILY_PROJECT', 'HTTPS_PROXY'];
  const saved = Object.fromEntries(names.map(n => [n, process.env[n]]));
  for (const n of names) process.env[n] = `fake-${n.toLowerCase()}`;
  try {
    assert.deepEqual(Object.keys(webrouterEnv()), ['PATH']);
    await webrouterSearch('Radiohead musician latest news', 'week');
    const { argv, env } = lastCall();
    for (const n of names) assert.equal(env[n], undefined, `${n} must not reach the child`);
    assert.ok(!JSON.stringify(env).includes('fake-'), 'no fake key value anywhere in the child env');
    assert.deepEqual(argv.slice(-2), ['--', 'Radiohead musician latest news']);
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n];
    }
  }
});

test('search: results map onto the shared shape; failures, deadlines and bad output throw', async () => {
  const out = await webrouterSearch('Radiohead musician latest news');
  assert.deepEqual(out, {
    answer: '',
    results: [
      { title: 'Radiohead announce tour', content: 'The band will tour & play new songs.', url: 'https://example.org/a' },
      { title: 'Second', content: 'Falls back to content.', url: 'https://example.org/b' },
    ],
  });
  assert.deepEqual(await webrouterSearch('empty'), { answer: '', results: [] });
  await assert.rejects(webrouterSearch('fails'), /^Error: WebRouter AllProvidersFailedError: .*rate limit/);
  await assert.rejects(webrouterSearch('deadline'), /WebRouter timed out/);
  await assert.rejects(webrouterSearch('garbage'), SyntaxError);
});

test('searchWeb dispatches to WebRouter with the recency window and types its failures', async () => {
  await settings.update({ search: { provider: 'webrouter', apiKey: 'tvly-do-not-send' } });
  const out = await searchWeb('webrouter dispatch regression', { recency: 'week' });
  assert.equal(out.results.length, 2);
  const { argv, env } = lastCall();
  assert.deepEqual(argv.slice(argv.indexOf('--recency'), argv.indexOf('--recency') + 2), ['--recency', 'week']);
  assert.ok(!JSON.stringify(env).includes('tvly-do-not-send'), 'the shared key slot is never sent');

  await assert.rejects(searchWeb('fails'), (err: Error & { provider?: string; reason?: string }) => {
    assert.equal(err.provider, 'webrouter');
    assert.equal(err.reason, 'rate-limit');
    return true;
  });
  await assert.rejects(searchWeb('deadline'), (err: Error & { reason?: string }) => err.reason === 'timeout');
  await assert.rejects(searchWeb('garbage'), (err: Error & { reason?: string }) => err.reason === 'malformed');
});

test('ready only when the command line is installed; selection survives cold load', async () => {
  await settings.update({ search: { provider: 'webrouter' } });
  setCache(null);
  await settings.load();
  assert.equal(settings.get().search.provider, 'webrouter');
  assert.equal(searchReady(), true);
  config.search.webrouterBin = join(dir, 'missing-webrouter');
  try {
    assert.equal(searchReady(), false);
    await assert.rejects(webrouterSearch('x'), /not installed at .*missing-webrouter/);
  } finally {
    config.search.webrouterBin = fake;
  }
});
