// Context.dev's request and response, pinned without a network call. The dispatch,
// key and probe cases are in web-search-key-fit.test.ts and
// settings-secret-probes.test.ts.
//
// Run: `npm test -- web-search-context`.

import assert from 'node:assert/strict';
import test from 'node:test';

const { buildContextRequest, parseContextResponse } = await import('../src/skills/web-search.js');

const passages = (...rows: unknown[]) => parseContextResponse({ results: rows }).results.map((r) => r.content);

test('a highlight loses its page-title header and keeps the passage', () => {
  // The documented shape: "[page title > section] passage".
  assert.deepEqual(parseContextResponse({ results: [{
    url: 'https://example.com/news',
    title: 'Fixture Band announce 2027 world tour | Example Music News',
    description: 'unused',
    highlights: ['[Fixture Band announce 2027 world tour | Example Music News > Tour dates] The band will play Leeds in May.'],
  }] }).results, [{
    title: 'Fixture Band announce 2027 world tour | Example Music News',
    content: 'The band will play Leeds in May.',
    url: 'https://example.com/news',
  }]);
});

test('brackets in the title or the passage survive', () => {
  assert.deepEqual(passages(
    { title: 'Song [Live] review', highlights: ['[Song [Live] review > Verdict] A fine [sic] take.'] },
    { title: 'Plain', highlights: ['No header here [at all].'] },
    { title: 'Unclosed', highlights: ['[never closed'] },
  ), ['A fine [sic] take.', 'No header here [at all].', '[never closed']);
});

test('a header with nothing after it falls to the next highlight, then the description', () => {
  assert.deepEqual(passages(
    { title: 'A', highlights: ['[A > Top]', '[A > News] Second passage.'] },
    { title: 'B', highlights: ['[B]'], description: 'From the description.' },
  ), ['Second passage.', 'From the description.']);
});

test('keeps five rows, caps each at 300 characters and drops a url that is not http', () => {
  const { results } = parseContextResponse({ results: [
    { title: 'T0', description: 'x'.repeat(400), url: 'javascript:alert(1)' },
    ...Array.from({ length: 9 }, (_, i) => ({ title: `T${i + 1}`, description: 'd' })),
  ] });
  assert.equal(results.length, 5);
  assert.equal(results[0].content.length, 300);
  assert.equal('url' in results[0], false);
});

test('any other shape is no results', () => {
  for (const data of [null, 'x', {}, { results: 'x' }, { results: [null, 1, {}] }]) {
    assert.deepEqual(parseContextResponse(data), { answer: '', results: [] });
  }
});

test('a search asks for ten with highlights, the key test for one without', () => {
  const body = (probe?: boolean) => JSON.parse(String(buildContextRequest({ query: 'q', apiKey: ' ctxt_secret_a ', probe }).init.body));
  assert.deepEqual(body(), { query: 'q', limit: 10, index: { id: 'web', highlights: { maxCharacters: 600 } } });
  assert.deepEqual(body(true), { query: 'q', limit: 1, index: { id: 'web' } });
  const { url, init } = buildContextRequest({ query: 'q', apiKey: ' ctxt_secret_a ' });
  assert.equal(url, 'https://api.context.dev/v1/search');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ctxt_secret_a');
  assert.equal(init.redirect, 'error');
});
