import assert from 'node:assert/strict';
import test from 'node:test';
import { debugBody, parseHave, sealSections } from '../src/routes/debug-delta.js';

const snapshot = () => ({
  t: '2026-12-26T21:00:00Z', timezone: 'Europe/London', locale: undefined,
  boundaryHandoff: null, queue: { current: null, djLog: [] as string[] }, llm: { recentCalls: ['a', 'b'] },
});
const haveOf = (tags: Record<string, string>) => parseHave(Object.entries(tags).map(([k, v]) => `${k}.${v}`).join(','));

test('without have the body is the snapshot, exactly as res.json sent it', () => {
  assert.equal(debugBody(sealSections(snapshot()), parseHave(undefined)), JSON.stringify(snapshot()));
});

test('a caller holding everything is sent the tags alone, and then only what moved', () => {
  const first = JSON.parse(debugBody(sealSections(snapshot()), parseHave('')));
  assert.deepEqual(Object.keys(first.tags), ['t', 'timezone', 'boundaryHandoff', 'queue', 'llm']);
  const { tags, ...sections } = first;
  assert.deepEqual(sections, JSON.parse(JSON.stringify(snapshot())));

  assert.deepEqual(JSON.parse(debugBody(sealSections(snapshot()), haveOf(tags))), { tags });

  const moved = snapshot();
  moved.queue.djLog.push('spoke');
  const next = JSON.parse(debugBody(sealSections(moved), haveOf(tags)));
  assert.deepEqual(Object.keys(next), ['queue', 'tags']);
  assert.notEqual(next.tags.queue, tags.queue);
  assert.equal(next.tags.llm, tags.llm);
});

test('a section that went away is not named, and a malformed have only costs the full answer', () => {
  const { tags } = JSON.parse(debugBody(sealSections(snapshot()), parseHave('')));
  const { llm: _llm, ...rest } = snapshot();
  assert.ok(!('llm' in JSON.parse(debugBody(sealSections(rest), haveOf(tags))).tags));
  for (const bad of ['garbage', '.', ',,,', 'llm.', 'llm.wrong']) {
    assert.ok('llm' in JSON.parse(debugBody(sealSections(snapshot()), parseHave(bad))), bad);
  }
  assert.equal(parseHave(['a.b']), null);
});
