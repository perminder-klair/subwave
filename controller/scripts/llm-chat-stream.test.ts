// djChat: the streamed answer behind DJ Doc's chat (#2792). The provider is a
// mocked fetch speaking OpenAI's streaming shape; leg selection, failover, the
// generation guard and the on-air priority are the real code.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-chat-stream-'));
process.env.STATE_DIR = stateRoot;

const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { djChat, djText, OnAirBusyError } = await import('../src/llm/sdk.js');
const { visibleText } = await import('../src/llm/internal/strategy/chat.js');
const { isOnAirKind, setOnAirClocksForTest } = await import('../src/llm/internal/core/on-air-priority.js');
const { activeGenerations } = await import('../src/llm/internal/core/generation.js');
const { sharesOneServer } = await import('../src/llm/internal/provider/capabilities.js');
const { resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');
const { recentCalls } = await import('../src/llm/log.js');
const { tool } = await import('ai');
const { z } = await import('zod');

async function configure(t: TestContext, { backup = false, mode = 'local' } = {}) {
  resetFailoverStickyForTest();
  setOnAirClocksForTest({ settleMs: 20, maxWaitMs: 2_000 });
  t.after(() => { resetFailoverStickyForTest(); setOnAirClocksForTest(); });
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
    provider: 'openai-compatible', model: 'primary', baseUrl: 'http://primary.invalid/v1', compatibleMode: mode,
    fallback: backup
      ? { enabled: true, provider: 'openai-compatible', model: 'backup', baseUrl: 'http://backup.invalid/v1', compatibleMode: 'hosted' }
      : { enabled: false },
  } }));
  setCache(null);
  await settings.load();
  recentCalls.length = 0;
}

type Chunk = { text?: string; call?: { name: string; args: unknown }; wait?: Promise<unknown>; fail?: Error };

function sse(chunks: Chunk[], init?: RequestInit): Response {
  const enc = new TextEncoder();
  const frame = (delta: unknown, finish: string | null = null) => enc.encode(`data: ${JSON.stringify({
    id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`);
  return new Response(new ReadableStream({
    async start(out) {
      init?.signal?.addEventListener('abort', () => { try { out.error(init.signal!.reason); } catch { /* closed */ } });
      try {
        let finish = 'stop';
        for (const c of chunks) {
          if (c.wait) await c.wait;
          if (c.fail) { out.error(c.fail); return; }
          if (c.text) out.enqueue(frame({ role: 'assistant', content: c.text }));
          if (c.call) {
            finish = 'tool_calls';
            out.enqueue(frame({ role: 'assistant', tool_calls: [{ index: 0, id: 't1', type: 'function', function: { name: c.call.name, arguments: JSON.stringify(c.call.args) } }] }));
          }
        }
        out.enqueue(frame({}, finish));
        out.enqueue(enc.encode(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 40, completion_tokens: 2, total_tokens: 42 } })}\n\n`));
        out.enqueue(enc.encode('data: [DONE]\n\n'));
        out.close();
      } catch { /* the caller went away */ }
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const plain = (text: string) => new Response(JSON.stringify({
  id: 'x', object: 'chat.completion', created: 1, model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
}), { status: 200, headers: { 'content-type': 'application/json' } });

function mockProvider(t: TestContext, handler: (leg: 'primary' | 'backup', body: any, init?: RequestInit) => Response | Promise<Response>) {
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return handler(String(url).includes('primary.invalid') ? 'primary' : 'backup', body, init);
  }) as typeof fetch);
  return bodies;
}

function recorder() {
  const log: string[] = [];
  let shown: Record<number, string> = {};
  return {
    log,
    text: () => Object.values(shown).filter(Boolean).join(' | '),
    events: {
      onText: (step: number, text: string) => { shown[step] = text; },
      onReset: (step: number) => { log.push(`reset ${step}`); shown = Object.fromEntries(Object.entries(shown).filter(([k]) => Number(k) < step)); },
      onWaiting: (on: boolean) => { log.push(on ? 'waiting' : 'clear'); },
    },
  };
}

let toolRuns = 0;
const tools = {
  queue_now: tool({ description: 'the queue', inputSchema: z.object({}), execute: async () => { toolRuns += 1; return { upcoming: ['Teardrop'] }; } }),
};
const ask = (events: object, extra: object = {}) => djChat({
  system: 'You are DJ Doc.', messages: [{ role: 'user', content: 'What is next?' }], tools, maxSteps: 4, kind: 'doctor:chat', events, ...extra,
});
const deferred = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };

test('an answer streams, with its reasoning held back', async (t) => {
  await configure(t);
  const bodies = mockProvider(t, (_l, _b, init) => sse([{ text: '<think>hmm' }, { text: ' ok</think>Tear' }, { text: 'drop is next.' }], init));
  const seen: string[] = [];
  const out = await ask({ onText: (_s: number, text: string) => seen.push(text) });
  assert.equal(out.text, 'Teardrop is next.');
  assert.ok(seen.every((s) => !/think|hmm/.test(s)), seen.join(' / '));
  assert.ok(seen.includes('Tear'), 'text shows before the answer is finished');
  assert.equal(activeGenerations().length, 0, 'the finished stream leaves no request behind');
  assert.equal(recentCalls[0].kind, 'doctor:chat');
  // A streamed call reports no usage unless it is asked to, and the daily token
  // cap counts what is reported.
  assert.equal(bodies[0].stream_options?.include_usage, true);
  assert.equal(recentCalls[0].usage.total, 42);
});

test('a tool runs once, its result reaches the next step, and the call is recorded', async (t) => {
  await configure(t);
  toolRuns = 0;
  const bodies = mockProvider(t, (_l, body, init) => (body.messages.some((m: any) => m.role === 'tool')
    ? sse([{ text: 'Teardrop is next.' }], init)
    : sse([{ text: 'Let me look.' }, { call: { name: 'queue_now', args: {} } }], init)));
  const r = recorder();
  const out = await ask(r.events);
  assert.equal(toolRuns, 1);
  assert.equal(r.text(), 'Let me look. | Teardrop is next.');
  assert.match(JSON.stringify(bodies[1].messages), /Teardrop/);
  assert.deepEqual(out.toolCalls.map((c) => c.name), ['queue_now']);
});

test('the last step has no tools and carries the findings as text', async (t) => {
  await configure(t);
  const bodies = mockProvider(t, (_l, body, init) => (body.tools?.length
    ? sse([{ call: { name: 'queue_now', args: {} } }], init)
    : sse([{ text: 'Teardrop, I think.' }], init)));
  const out = await ask({}, { maxSteps: 3 });
  assert.equal(out.text, 'Teardrop, I think.');
  assert.equal(bodies.length, 3);
  const last = bodies.at(-1);
  assert.equal(last.tools, undefined);
  assert.ok(!last.messages.some((m: any) => m.role === 'tool'));
  assert.match(JSON.stringify(last.messages), /Teardrop/);
});

test('a primary that breaks mid-answer takes its words back and the backup answers', async (t) => {
  await configure(t, { backup: true });
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  mockProvider(t, (leg, _b, init) => (leg === 'backup'
    ? sse([{ text: 'From the backup.' }], init)
    : sse([{ text: 'Half of ' }, { wait: new Promise((r) => setTimeout(r, 30)), fail: down }], init)));
  const r = recorder();
  let half = false;
  const out = await ask({ ...r.events, onText: (step: number, text: string) => { half ||= text.startsWith('Half'); r.events.onText(step, text); } });
  assert.ok(half, 'the primary had started to answer');
  assert.equal(out.text, 'From the backup.');
  assert.equal(r.text(), 'From the backup.');
  assert.deepEqual(r.log, ['reset 0']);
});

test('an on-air call that starts mid-answer cuts the step, which is written again after it', async (t) => {
  await configure(t);
  const onAir = deferred();
  const started = deferred();
  let chats = 0;
  mockProvider(t, async (_l, body, init) => {
    if (!body.stream) { started.go(); await onAir.p; return plain('Coming up, Massive Attack.'); }
    chats += 1;
    return chats === 1
      ? sse([{ text: 'Half an ans' }, { wait: new Promise(() => {}) }], init)
      : sse([{ text: 'The whole answer.' }], init);
  });
  const r = recorder();
  let link: Promise<string> | undefined;
  const chat = ask({ ...r.events, onText: (step: number, text: string) => {
    r.events.onText(step, text);
    link ??= djText({ system: 's', prompt: 'p', kind: 'generateLink' });
  } });
  await started.p;
  await new Promise((res) => setTimeout(res, 60));
  assert.equal(chats, 1, 'nothing is sent while the DJ has the model');
  assert.deepEqual(r.log, ['reset 0', 'waiting']);
  onAir.go();
  assert.equal(await link, 'Coming up, Massive Attack.');
  assert.equal((await chat).text, 'The whole answer.');
  assert.equal(r.text(), 'The whole answer.');
  assert.deepEqual(r.log, ['reset 0', 'waiting', 'clear']);
});

test('a hosted provider answers both at once, and tagging never holds the chat up', async (t) => {
  await configure(t, { mode: 'hosted' });
  const release = deferred();
  mockProvider(t, async (_l, body, init) => {
    if (!body.stream) { await release.p; return plain('x'); }
    return sse([{ text: 'Straight away.' }], init);
  });
  const link = djText({ system: 's', prompt: 'p', kind: 'generateLink' });
  assert.equal((await ask({})).text, 'Straight away.');
  release.go();
  await link;
  assert.equal(isOnAirKind('djAgentPick'), true);
  assert.equal(isOnAirKind('generateSegment'), true);
  assert.equal(isOnAirKind('tag-library-batch'), false);
  assert.equal(isOnAirKind('doctor:review'), false);
  assert.equal(sharesOneServer({ provider: 'ollama', model: 'qwen3:14b', ollamaUrl: 'http://box:11434' }), true);
  assert.equal(sharesOneServer({ provider: 'ollama', model: 'kimi:cloud', ollamaUrl: 'http://box:11434' }), false);
  assert.equal(sharesOneServer({ provider: 'anthropic', model: 'x' }), false);
});

test('a DJ that never lets go ends the chat with its own error', async (t) => {
  await configure(t);
  setOnAirClocksForTest({ settleMs: 5, maxWaitMs: 40 });
  const release = deferred();
  mockProvider(t, async (_l, body, init) => {
    if (!body.stream) { await release.p; return plain('x'); }
    return sse([{ text: 'no' }], init);
  });
  const link = djText({ system: 's', prompt: 'p', kind: 'generateLink' });
  await assert.rejects(ask({}), (err) => err instanceof OnAirBusyError);
  release.go();
  await link;
});

test('stopping an answer ends the request', async (t) => {
  await configure(t);
  mockProvider(t, (_l, _b, init) => sse([{ text: 'Going on' }, { wait: new Promise(() => {}) }], init));
  const stop = new AbortController();
  await assert.rejects(ask({ onText: () => stop.abort() }, { signal: stop.signal }), /cancelled/);
  assert.equal(activeGenerations().length, 0);
});

test('text that may be the start of a tag waits for the rest of it', () => {
  assert.equal(visibleText('Fine. <thi'), 'Fine.');
  assert.equal(visibleText('Fine. <think>secret'), 'Fine.');
  assert.equal(visibleText('3 < 4 is true'), '3 < 4 is true');
});
