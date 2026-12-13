// The request agent's web searches never carry listener-written text in their
// objective (#2553). Keenable logs objectives, and every query
// identifyRequestedTrack makes is built from the listener's own words (or a
// guess read from web text), so each search sends the one fixed
// REQUEST_SEARCH_OBJECTIVE. This drives the real tool against Keenable through
// all three of its budgeted searches (two lyric fragments, then the
// title-and-artist follow-up) and reads every body sent.
// Run: `npm test -- request-search-objective`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-request-objective-'));
process.env.STATE_DIR = stateDir;
process.env.NAVIDROME_URL = 'http://navidrome.fixture';
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASSWORD = 'fixture';
delete process.env.SEARCH_API_KEY;

const settings = await import('../src/settings.js');
const identifyModule = await import('../src/llm/internal/tools/picker/tools/identify-requested-track.js');
const identifyTool = identifyModule.default;
const { REQUEST_SEARCH_OBJECTIVE } = identifyModule;

await settings.load();
after(async () => removeTempDir(stateDir));

test('identifyRequestedTrack sends only the fixed objective, never the listener text', async () => {
  const originalLlm = structuredClone(settings.get().llm);
  const originalSearch = structuredClone(settings.get().search);
  const realFetch = globalThis.fetch;
  const keenableBodies: any[] = [];
  // Distinctive listener words, so any leak into an objective is visible.
  const reference = 'quillmoth lanterns over zephyrine harbour';

  try {
    await settings.update({
      llm: { provider: 'openai-compatible', model: 'fixture-model', compatibleMode: 'local', baseUrl: 'http://llm.objective.fixture/v1', fallback: { enabled: false } },
      search: { provider: 'keenable', apiKey: '' },
    } as never);

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.origin === 'https://api.keenable.ai') {
        keenableBodies.push(JSON.parse(String(init?.body || '{}')));
        // Lyric text with no credit, so every budgeted search is spent.
        return Response.json({ results: [{ title: 'Lyric mirror', url: 'https://lyrics.example', snippet: `${reference} lyrics page` }] });
      }
      if (url.origin === 'http://llm.objective.fixture') {
        const body = JSON.parse(String(init?.body || '{}'));
        const toolName = body?.tools?.[0]?.function?.name || 'emit';
        return Response.json({
          id: 'objective', object: 'chat.completion', created: 1, model: 'fixture-model',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_objective', type: 'function', function: {
              name: toolName,
              arguments: JSON.stringify({ title: 'Harbour Lights Fixture', artist: 'Fixture Singer', keyword: 'Harbour' }),
            } }] },
            finish_reason: 'tool_calls',
          }],
          usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    const built: any = identifyTool.build({ collect: (songs: any[]) => songs } as any);
    const result = await built.execute({ reference }, {} as any);
    assert.deepEqual(result, { error: 'could not verify a specific song from the available search evidence' });

    assert.equal(keenableBodies.length, 3, 'two lyric fragments, then the title-and-artist follow-up');
    // The listener's words (and the guess) do reach the queries: that is
    // retrieval. They never reach the objective.
    assert.match(keenableBodies[0].query, /quillmoth/);
    assert.match(keenableBodies[2].query, /Harbour Lights Fixture/);
    for (const body of keenableBodies) {
      assert.equal(body.objective, REQUEST_SEARCH_OBJECTIVE);
      for (const word of [...reference.split(' '), 'Harbour Lights Fixture', 'Fixture Singer']) {
        if (word.length < 4) continue;
        assert.doesNotMatch(body.objective, new RegExp(word, 'i'), `objective must not carry "${word}"`);
      }
    }
  } finally {
    globalThis.fetch = realFetch;
    await settings.update({ llm: originalLlm, search: originalSearch } as never);
  }
});
