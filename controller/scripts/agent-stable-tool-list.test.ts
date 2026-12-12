// #2483: on local Ollama the done-tool run declares every tool on every step,
// in one order, so consecutive calls share their prompt prefix and a llama.cpp
// runner can reuse its cache. The commit point is enforced on the answer
// instead (strategy/commit-gate-policy.ts): an early `done` is refused with a
// tool error, a discovery call past the budget is refused and handed to the
// done-only recovery, and a model that keeps calling `done` early falls back to
// the pinned gate at its second refusal, within a bounded number of steps. A made-up id is never
// accepted: no `done` counts before a discovery tool has returned.
//
// The end-to-end cases drive djAgent through a mocked Ollama /api/chat, so what
// is pinned is the request body each step actually sends.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-stable-tools-'));
process.env.STATE_DIR = stateRoot;
process.env.ADMIN_USER = 'stable-tools-test';
process.env.ADMIN_PASS = 'stable-tools-test';

const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { djAgent } = await import('../src/llm/internal/strategy/agent.js');
const { declaresStableToolList } = await import('../src/llm/internal/provider/capabilities.js');
const {
  commitGateVerdict, fallsBackToPinned, stableGateMaxSteps, EARLY_DONE_LIMIT, LATE_DISCOVERY_ERROR,
} = await import('../src/llm/internal/strategy/commit-gate-policy.js');
const { flattenToolCalls } = await import('../src/llm/internal/core/pure.js');
const { tool } = await import('ai');
const { z } = await import('zod');

test.after(async () => { await removeTempDir(stateRoot); });

// ── Policy ───────────────────────────────────────────────────────────────────

test('the verdict: done waits for the budget, discovery stops at it', () => {
  assert.equal(commitGateVerdict('done', 0, 1), 'early-done');
  assert.equal(commitGateVerdict('done', 1, 1), 'accept');
  assert.equal(commitGateVerdict('done', 2, 3), 'early-done');
  assert.equal(commitGateVerdict('searchLibrary', 0, 1), 'accept');
  assert.equal(commitGateVerdict('searchLibrary', 1, 1), 'late-discovery');
  // A carried native trail can spend the whole budget: done at once.
  assert.equal(commitGateVerdict('done', 0, 0), 'accept');
  assert.equal(commitGateVerdict('searchLibrary', 0, 0), 'late-discovery');
});

test('early dones are bounded and the cap leaves room for the pinned fallback', () => {
  assert.equal(fallsBackToPinned(0), false);
  assert.equal(fallsBackToPinned(1), false, 'the first refusal keeps the stable list');
  assert.equal(fallsBackToPinned(EARLY_DONE_LIMIT), true);
  for (const budget of [0, 1, 3, 5]) {
    // Discovery budget, the refusals, and exactly ONE commit step.
    assert.equal(stableGateMaxSteps(budget), budget + EARLY_DONE_LIMIT + 1);
  }
});

test('the capability: local Ollama only', () => {
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gemma4:26b', ollamaUrl: 'http://10.0.0.5:11434' }), true);
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gemma4:26b' }), true, 'no ollamaUrl: the env default, local');
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'glm-4.6:cloud' }), false, ':cloud tag');
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gpt-oss:120b-cloud' }), false, '-cloud tag');
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gemma4:26b', ollamaUrl: 'https://ollama.com' }), false, 'ollama.com host');
  // An Ollama leg's server is ollamaUrl: a stale baseUrl from an earlier
  // OpenAI-compatible setup is never read as its host, either way.
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gemma4:26b', baseUrl: 'https://ollama.com' }), true, 'stale baseUrl ignored');
  assert.equal(declaresStableToolList({ provider: 'ollama', model: 'gemma4:26b', ollamaUrl: 'https://ollama.com', baseUrl: 'http://127.0.0.1:8080/v1' }), false, 'ollamaUrl decides');
  // tool_choice providers keep the pinned gate: a named tool_choice 400s on
  // llama.cpp builds before ggml-org/llama.cpp#31564.
  assert.equal(declaresStableToolList({ provider: 'openai-compatible', model: 'qwen3-8b', baseUrl: 'http://127.0.0.1:8080/v1' }), false);
  assert.equal(declaresStableToolList({ provider: 'locca', model: 'qwen3-8b' }), false);
  assert.equal(declaresStableToolList({ provider: 'anthropic', model: 'claude-haiku-4-5' }), false);
  assert.equal(declaresStableToolList({}), false);
});

// ── End to end through a mocked Ollama ──────────────────────────────────────

type Call = { call: string; args: Record<string, unknown> };
type Reply = Call | { calls: Call[] } | { text: string };
// A scripted model: `script(names, callIndex, body)` chooses each reply from the
// tool names the request declared. Every request body is kept.
function ollamaModel(bodies: any[], script: (names: string[], i: number, body: any) => Reply) {
  return (async (url: unknown, init?: RequestInit) => {
    assert.match(String(url), /\/api\/chat$/);
    const body = JSON.parse(String(init?.body));
    const names: string[] = (body.tools || []).map((t: any) => t.function?.name);
    const reply = script(names, bodies.length, body);
    bodies.push(body);
    const calls = 'calls' in reply ? reply.calls : 'call' in reply ? [reply] : [];
    const message = calls.length
      ? { role: 'assistant', content: '', tool_calls: calls.map((c) => ({ function: { name: c.call, arguments: c.args } })) }
      : { role: 'assistant', content: (reply as { text: string }).text };
    return new Response(JSON.stringify({
      model: body.model, created_at: new Date().toISOString(), message,
      done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const toolNames = (b: any): string[] => (b.tools || []).map((t: any) => t.function?.name);
// The whole tool block as the server receives it, for byte-identity checks.
const toolBlock = (b: any): string => JSON.stringify(b.tools || []);

async function useLeg(llm: Record<string, unknown>) {
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: { ...llm, fallback: { enabled: false } } }));
  setCache(null);
  await settings.load();
}

const OLLAMA_LOCAL = { provider: 'ollama', model: 'gemma4:26b', ollamaUrl: 'http://127.0.0.1:11434' };

function pickTools(executed: string[]) {
  return {
    searchLibrary: tool({
      description: 'Search the library.',
      inputSchema: z.object({ q: z.string() }),
      execute: async ({ q }) => { executed.push(`searchLibrary:${q}`); return { tracks: [{ id: 'real-1', title: 'Found' }] }; },
    }),
    tracksLikeThis: tool({
      description: 'Tracks like a seed.',
      inputSchema: z.object({ id: z.string() }),
      execute: async ({ id }) => { executed.push(`tracksLikeThis:${id}`); return { tracks: [] }; },
    }),
  };
}

function pick(executed: string[], extra: Record<string, unknown> = {}) {
  return djAgent({
    system: 'You are a DJ. Pick a track.',
    messages: [{ role: 'user', content: 'pick the next track' }],
    schema: z.object({ id: z.string() }),
    tools: pickTools(executed),
    timeoutMs: 30_000,
    ...extra,
  } as never) as Promise<{ object: { id: string }; steps: number }>;
}

// Search on any step that offers it, `done` once a real result is in hand (a
// refusal is a tool message too, so look for the result itself).
const compliant = (names: string[], _i: number, body: any): Reply => {
  const searched = (body.messages || []).some((m: any) => m.role === 'tool' && String(m.content).includes('real-1'));
  if (!searched && names.includes('searchLibrary')) return { call: 'searchLibrary', args: { q: 'night drive' } };
  return { call: 'done', args: { id: 'real-1' } };
};

test('a compliant run declares the same tools, in the same order, on every step and every pick', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, compliant));
  const executed: string[] = [];
  const first = await pick(executed);
  const second = await pick(executed);
  assert.equal(first.object.id, 'real-1');
  assert.equal(second.object.id, 'real-1');
  assert.equal(bodies.length, 4, 'two calls a pick: one search, one done');
  assert.deepEqual(toolNames(bodies[0]), ['searchLibrary', 'tracksLikeThis', 'done'], 'discovery first, done last');
  for (const b of bodies) assert.equal(toolBlock(b), toolBlock(bodies[0]), 'the tool block never changes');
  // The point of #2483: the commit step extends the discovery step's prompt.
  assert.deepEqual(bodies[1].messages.slice(0, bodies[0].messages.length), bodies[0].messages);
  assert.deepEqual(executed, ['searchLibrary:night drive', 'searchLibrary:night drive']);
});

test('an early done is refused with a tool error, and the run answers from a real search', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Commits a made-up id before searching, then behaves.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, (names, i, body) =>
    (i === 0 ? { call: 'done', args: { id: 'made-up' } } : compliant(names, i, body))));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1', 'the made-up id was never accepted');
  assert.equal(bodies.length, 3, 'one extra round trip for the refusal');
  for (const b of bodies) assert.equal(toolBlock(b), toolBlock(bodies[0]), 'the refusal kept the tool list stable');
  const refusal = JSON.stringify(bodies[1].messages.at(-1));
  assert.match(refusal, /Not yet: call one of the other tools first/, 'the model is told to search first');
  assert.deepEqual(executed, ['searchLibrary:night drive']);
});

test('a model that keeps calling done early falls back to the pinned gate at its second refusal', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Calls `done` with a made-up id whenever it can see `done`; searches only
  // when it has no choice.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, (names) =>
    (names.includes('done') && !(names.length === 1)
      ? { call: 'done', args: { id: 'made-up' } }
      : names.includes('done') ? { call: 'done', args: { id: 'real-1' } } : { call: 'searchLibrary', args: { q: 'x' } })));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1');
  assert.deepEqual(bodies.map(toolNames), [
    ['searchLibrary', 'tracksLikeThis', 'done'], // stable: early done refused
    ['searchLibrary', 'tracksLikeThis', 'done'], // stable again: refused a second time
    ['searchLibrary', 'tracksLikeThis'], // limit reached: pinned discovery
    ['done'], // pinned commit
  ]);
  assert.ok(bodies.length <= stableGateMaxSteps(1), 'never past the cap');
  assert.deepEqual(executed, ['searchLibrary:x']);
});

test('a run that only ever calls done early never accepts its id', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Ignores the pinned list too: always `done` with a made-up id.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, () => ({ call: 'done', args: { id: 'made-up' } })));
  const executed: string[] = [];
  try {
    await pick(executed);
  } catch {
    // Falling through to the caller's pool fallback is fine too.
  }
  // Two refusals on the stable list, then the pinned gate's discovery step,
  // where it calls the `done` it was not offered. That call never executes, and
  // it ends the main run exactly as hasToolCall('done') did on the pinned gate.
  assert.deepEqual(bodies.slice(0, 3).map(toolNames), [
    ['searchLibrary', 'tracksLikeThis', 'done'],
    ['searchLibrary', 'tracksLikeThis', 'done'],
    ['searchLibrary', 'tracksLikeThis'],
  ]);
  // So the next call is the pre-existing done-only recovery, exactly as for a
  // pinned-gate model that never searched: the main run took no refused id.
  assert.deepEqual(toolNames(bodies[3]), ['done']);
  assert.ok(3 < stableGateMaxSteps(1), 'stopped before the cap');
  assert.deepEqual(executed, []);
});

test('a discovery call past the budget is refused and handed to done-only recovery', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Searches whenever it can; answers only when `done` is all there is.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, (names) =>
    (names.includes('searchLibrary') ? { call: 'searchLibrary', args: { q: `q${bodies.length}` } } : { call: 'done', args: { id: 'real-1' } })));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1');
  assert.deepEqual(executed, ['searchLibrary:q0'], 'the late search never ran');
  assert.equal(bodies.length, 3);
  assert.equal(toolBlock(bodies[1]), toolBlock(bodies[0]), 'the commit step kept the stable list');
  assert.deepEqual(toolNames(bodies[2]), ['done'], 'the existing done-only recovery');
  const recoveryTrail = JSON.stringify(bodies[2].messages);
  assert.ok(recoveryTrail.includes(LATE_DISCOVERY_ERROR.slice(0, 30)), 'recovery sees the refusal');
  assert.ok(recoveryTrail.includes('real-1'), 'and the real results');
});

test('a schema-invalid done ends the run and hands it to done-only recovery, as on the pinned gate', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Searches, then commits an answer whose input fails the schema; behaves
  // once `done` is all it is offered.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, (names, i, body) => {
    if (names.length === 1) return { call: 'done', args: { id: 'real-1' } };
    return i === 1 ? { call: 'done', args: { track: 42 } } : compliant(names, i, body);
  }));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1');
  assert.equal(bodies.length, 3, 'search, the invalid done, then recovery: no second commit step in the main run');
  assert.equal(toolBlock(bodies[1]), toolBlock(bodies[0]));
  assert.deepEqual(toolNames(bodies[2]), ['done'], 'the existing done-only recovery');
  assert.deepEqual(executed, ['searchLibrary:night drive']);
});

test('a step that searches and calls done together: early, the done is refused; at the commit step, the search is', async (t) => {
  await useLeg(OLLAMA_LOCAL);
  const bodies: any[] = [];
  // Every reply pairs a search with a `done`: a made-up id first, a real one
  // once the search has returned.
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, (_names, i) => ({
    calls: [
      { call: 'searchLibrary', args: { q: `q${i}` } },
      { call: 'done', args: { id: i === 0 ? 'made-up' : 'real-1' } },
    ],
  })));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1', 'the refused made-up id never wins over the accepted one');
  assert.equal(bodies.length, 2, 'no recovery: the commit step carried an accepted done');
  assert.equal(toolBlock(bodies[1]), toolBlock(bodies[0]));
  assert.deepEqual(executed, ['searchLibrary:q0'], 'the search beside the accepted done never ran');
  const step0 = JSON.stringify(bodies[1].messages);
  assert.match(step0, /Not yet: call one of the other tools first/, 'the early done was refused');
});

test('the /debug trail pairs each call with its own result, by id', () => {
  const trail = flattenToolCalls({
    steps: [{
      toolCalls: [
        { toolName: 'done', toolCallId: 'd', input: { id: 'real-1' } },
        { toolName: 'searchLibrary', toolCallId: 's', input: { q: 'late' } },
      ],
      // The refused late search has no entry here; `done`'s result does.
      toolResults: [{ toolCallId: 'd', output: 'Answer received.' }],
    }],
  });
  assert.deepEqual(trail, [{ name: 'searchLibrary', args: { q: 'late' }, result: null, round: 1 }]);
  // Shapes without ids keep the positional pairing.
  assert.deepEqual(flattenToolCalls({ steps: [{ toolCalls: [{ toolName: 'a' }], toolResults: [{ output: 1 }] }] }),
    [{ name: 'a', args: null, result: 1, round: 1 }]);
});

test('an Ollama cloud model keeps the pinned gate', async (t) => {
  await useLeg({ ...OLLAMA_LOCAL, model: 'gemma4:31b-cloud' });
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', ollamaModel(bodies, compliant));
  const executed: string[] = [];
  const out = await pick(executed);
  assert.equal(out.object.id, 'real-1');
  assert.deepEqual(bodies.map(toolNames), [['searchLibrary', 'tracksLikeThis'], ['done']]);
});
