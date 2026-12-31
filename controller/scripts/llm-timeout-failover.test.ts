// A call that times out on the primary goes to the backup, and is sent at
// most twice in all (one primary, one backup, never back to the primary). The
// provider boundary is a mocked fetch speaking the OpenAI chat-completions
// shape; everything above it (leg selection, the agent cascade, deadlines,
// sticky windows, holds, records) is the real code.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-timeout-failover-'));
process.env.STATE_DIR = stateRoot;
process.env.ADMIN_USER = 'timeout-test';
process.env.ADMIN_PASS = 'timeout-test';

const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { djAgent, djText } = await import('../src/llm/sdk.js');
const { defineAgent } = await import('../src/llm/agent.js');
const { journaledState } = await import('../src/skills/segment-state-journal.js');
const { withFailover, resetFailoverStickyForTest, failoverRoutingSnapshot } = await import('../src/llm/internal/core/failover.js');
const { withTransientRetry } = await import('../src/llm/internal/core/retry.js');
const { holdsSnapshot, recentCalls } = await import('../src/llm/log.js');
const { tool } = await import('ai');
const { z } = await import('zod');

const schema = z.object({ id: z.string() });
const BUDGET_MS = 1000;

async function configure(t: TestContext, { backup = true, primaryMode = 'hosted' } = {}) {
  resetFailoverStickyForTest();
  t.after(() => resetFailoverStickyForTest());
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
    provider: 'openai-compatible', model: 'primary', baseUrl: 'http://primary.invalid/v1', compatibleMode: primaryMode,
    fallback: backup
      ? { enabled: true, provider: 'openai-compatible', model: 'backup', baseUrl: 'http://backup.invalid/v1', compatibleMode: 'hosted' }
      : { enabled: false },
  } }));
  setCache(null);
  await settings.load();
  // Keep the provider request timeout out of the way: these tests are about
  // the agent deadline.
  settings.get().llm.requestTimeoutMs = 60_000;
  recentCalls.length = 0;
}

function reply(body: any, message: any) {
  return new Response(JSON.stringify({
    id: 'x', object: 'chat.completion', created: 1, model: body.model,
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}
const search = (n: number) => ({ role: 'assistant', content: null, tool_calls: [{ id: `s${n}`, type: 'function', function: { name: 'searchLibrary', arguments: `{"query":"q${n}"}` } }] });
const done = (id: string) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'd1', type: 'function', function: { name: 'done', arguments: JSON.stringify({ id }) } }] });
const toolNames = (body: any): string[] => (body.tools || []).map((t: any) => t.function?.name);
const toolTurns = (body: any) => (body.messages || []).filter((m: any) => m.role === 'tool').length;

// A request that never answers: it ends only when the caller aborts it.
function hang(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason ?? new Error('aborted')));
  });
}

// A healthy leg: discover once, then answer (native object or `done`).
function answers(body: any, id: string) {
  if (toolNames(body).includes('done')) return reply(body, done(id));
  if (toolTurns(body) === 0 && toolNames(body).length) return reply(body, search(1));
  return reply(body, { role: 'assistant', content: JSON.stringify({ id }) });
}

type Leg = 'primary' | 'backup';
function mockProviders(t: TestContext, handlers: Record<Leg, (body: any, init?: RequestInit) => Promise<Response> | Response>) {
  const sent: Leg[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: unknown, init?: RequestInit) => {
    const leg: Leg = String(url).includes('primary.invalid') ? 'primary' : 'backup';
    sent.push(leg);
    return handlers[leg](JSON.parse(String(init?.body)), init);
  }) as typeof fetch);
  return { sent, count: (leg: Leg) => sent.filter((l) => l === leg).length };
}

function searchTool() {
  let n = 0;
  return tool({
    description: 'search the library', inputSchema: z.object({ query: z.string() }),
    execute: async () => [{ id: `track-${++n}`, title: `Track ${n}`, artist: `Artist ${n}` }],
  });
}

const pick = (extra: Record<string, unknown> = {}) => djAgent({
  system: 'Pick the next track.',
  messages: [{ role: 'user', content: 'Pick the next track.' }],
  schema, tools: { searchLibrary: searchTool() }, maxSteps: 2, kind: 'djAgentPick',
  timeoutMs: BUDGET_MS, ...extra,
} as never) as Promise<any>;

test('a primary that never answers hands the pick to the backup at half the budget, sending once, and marks nothing down', async (t) => {
  await configure(t);
  let primaryHealthy = false;
  const p = mockProviders(t, {
    primary: (b, init) => (primaryHealthy ? answers(b, 'primary') : hang(init)),
    backup: (b) => answers(b, 'track-1'),
  });
  const started = Date.now();
  const out = await pick();
  const elapsed = Date.now() - started;
  assert.equal(out.object.id, 'track-1');
  assert.equal(p.count('primary'), 1, 'one send to the primary, no done-tool resend');
  assert.ok(elapsed >= BUDGET_MS * 0.5 - 50 && elapsed < BUDGET_MS, `the backup took over at the first-answer budget (${elapsed}ms)`);
  const failover = recentCalls.find((r: any) => !r.ok);
  assert.match(String(failover?.via), /failover→openai-compatible:backup/);
  assert.equal(failoverRoutingSnapshot()?.reason, 'primary generation timed out');
  // Half a budget of silence is not proof of a dead host (a cold model
  // loading, a long first thought): no 'hung' window, so the next call tries
  // the primary again.
  assert.equal(failoverRoutingSnapshot()?.retryPrimaryAt, undefined, 'a first-answer cut marks nothing down');
  primaryHealthy = true;
  assert.equal(await djText({ prompt: 'link' }), '{"id":"primary"}');
  assert.equal(p.count('primary'), 2, 'the next call tried the primary');
});

test('both legs hang: exactly two sends, then the deadline reaches the caller', async (t) => {
  await configure(t);
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (_b, init) => hang(init) });
  const started = Date.now();
  await assert.rejects(pick(), { name: 'AgentDeadlineError' });
  // Each leg's native run is cut at its share and never resent: half a budget
  // each, the backup's counted from its own fresh start.
  assert.ok(Date.now() - started >= BUDGET_MS - 50, 'the backup ran on its own clock');
  assert.deepEqual(p.sent, ['primary', 'backup'], 'one primary, one backup, never back to the primary');
  assert.equal(failoverRoutingSnapshot()?.lastOk, false);
  assert.equal(failoverRoutingSnapshot()?.retryPrimaryAt, undefined, 'both down: the next call tries the primary');
});

test('a primary that answered, then ran out of time, fails the call over with a fresh budget and stays primary', async (t) => {
  await configure(t);
  let primarySends = 0;
  let primaryHealthy = false;
  const p = mockProviders(t, {
    // The first step answers (a discovery call); every later request hangs.
    primary: (b, init) => (primaryHealthy ? answers(b, 'primary')
      : ++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: (b) => answers(b, 'track-2'),
  });
  const started = Date.now();
  const out = await pick();
  assert.equal(out.object.id, 'track-2', 'a slow reply did not cost the pick');
  assert.ok(Date.now() - started >= BUDGET_MS, 'the answering primary kept its whole budget');
  assert.equal(failoverRoutingSnapshot()?.retryPrimaryAt, undefined, 'slow, not down: no sticky window');
  primaryHealthy = true;
  const before = p.count('primary');
  assert.equal(await djText({ prompt: 'link' }), '{"id":"primary"}');
  assert.equal(p.count('primary'), before + 1, 'the next call tries the primary');
});

test('on the done-tool plan, a silent primary is cut at the first-answer share', async (t) => {
  await configure(t, { primaryMode: 'local' });
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (b) => answers(b, 'track-5') });
  const started = Date.now();
  const out = await pick();
  const elapsed = Date.now() - started;
  assert.equal(out.object.id, 'track-5');
  assert.equal(p.count('primary'), 1);
  assert.ok(elapsed >= BUDGET_MS * 0.5 - 50 && elapsed < BUDGET_MS, `cut at the first-answer share (${elapsed}ms)`);
});

// The done-tool plan (a local OpenAI-compatible leg) has no native cut, so
// only the first-answer watch ends an unanswered run early, and a leg that
// answered inside it keeps the rest of its budget.
test('on the done-tool plan, a primary that answered in time keeps its whole budget', async (t) => {
  await configure(t, { primaryMode: 'local' });
  let primarySends = 0;
  const p = mockProviders(t, {
    primary: (b, init) => (++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: (b) => answers(b, 'track-4'),
  });
  const started = Date.now();
  const out = await pick();
  assert.equal(out.object.id, 'track-4');
  assert.ok(Date.now() - started >= BUDGET_MS - 50, `not cut at the first-answer share (${Date.now() - started}ms)`);
  assert.deepEqual(p.sent.slice(0, 3), ['primary', 'primary', 'backup'], 'the answering primary ran on, then the backup took the call');
});

test('without a backup, a hung native call keeps its done-tool rescue and the whole budget', async (t) => {
  await configure(t, { backup: false });
  let sends = 0;
  mockProviders(t, {
    primary: (b, init) => (++sends === 1 ? hang(init) : answers(b, 'track-3')),
    backup: () => { throw new Error('no backup configured'); },
  });
  const out = await pick();
  assert.equal(out.object.id, 'track-3');
});

// A backup that takes the call alone (the primary marked down, here by a
// refused connection) is that call's only leg: no pair, so nothing to cap at
// two sends, and its hung native run keeps the done-tool rescue a single-leg
// station has.
test('a backup that takes the call alone keeps its done-tool rescue', async (t) => {
  await configure(t);
  const refused = () => Promise.reject(Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }),
  }));
  let phase = 1;
  let backupSends = 0;
  const p = mockProviders(t, {
    primary: () => refused(),
    backup: (b, init) => {
      backupSends++;
      // The second call's first request (its native run) hangs.
      if (phase === 2 && backupSends === 1) return hang(init);
      return answers(b, 'track-9');
    },
  });
  const first = await pick();
  assert.equal(first.object.id, 'track-9');
  assert.equal(typeof failoverRoutingSnapshot()?.retryPrimaryAt, 'number', 'the primary is marked down');
  phase = 2;
  backupSends = 0;
  const primaryBefore = p.count('primary');
  const out = await pick();
  assert.equal(out.object.id, 'track-9', 'the done-tool rescue answered on the backup');
  assert.equal(p.count('primary'), primaryBefore, 'the marked-down primary was not tried');
  assert.ok(backupSends >= 2, 'the backup was sent the rescue after its native run hung');
});

test('a pinned primary call that times out never switches legs', async (t) => {
  await configure(t);
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (b) => answers(b, 'never') });
  await assert.rejects(withFailover('pinned-timeout', () => ({}), (leg) => withTransientRetry('pinned-timeout', () => djAgentOnLeg(leg)), 'primary'), { name: 'AgentDeadlineError' });
  assert.equal(p.count('backup'), 0);
  assert.equal(failoverRoutingSnapshot(), null);
});

// A minimal deadline-bound attempt on one leg, for the pinned case (djAgent
// itself is never pinned).
async function djAgentOnLeg(leg: any) {
  const { withDeadline } = await import('../src/llm/internal/core/retry.js');
  const { generateText } = await import('ai');
  await withDeadline(200, 'pinned run', (signal) => generateText({ model: leg.model, prompt: 'x', abortSignal: signal }));
  return { value: 'unexpected', via: 'test' };
}

test('a backup rerun builds its own tools and starts from the state the primary found', async (t) => {
  await configure(t);
  let primarySends = 0;
  mockProviders(t, {
    primary: (b, init) => (++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: (b) => answers(b, 'track-1'),
  });
  const state = { lastLookup: null as string | null, burned: new Set<string>() };
  const seenAtCall: Array<{ lookup: string | null; burned: number }> = [];
  let builds = 0;
  const agent = defineAgent<{ state: typeof state }, { seen: Map<string, unknown>; build: number }>({
    kind: 'djAgentSegment',
    schema,
    maxSteps: 2,
    timeoutMs: BUDGET_MS,
    buildSystem: () => 'Pick.',
    legToolState: (args) => {
      const leg = journaledState(args.state);
      return { args: { ...args, state: leg.view }, undo: leg.undo };
    },
    buildTools: ({ state: s }) => {
      const build = ++builds;
      const seen = new Map<string, unknown>();
      return {
        extras: { seen, build },
        tools: {
          searchLibrary: tool({
            description: 'search', inputSchema: z.object({ query: z.string() }),
            execute: async () => {
              seenAtCall.push({ lookup: s.lastLookup, burned: s.burned.size });
              s.lastLookup = 'searched';
              s.burned.add(`item-${build}`);
              seen.set(`track-${build}`, { id: `track-${build}` });
              return [{ id: 'track-1' }];
            },
          }),
        },
      };
    },
  });
  const run = await agent.run({ state, messages: [{ role: 'user', content: 'Pick.' }] });
  assert.equal(run.object.id, 'track-1');
  assert.equal(builds, 2, 'one tool build per leg');
  assert.equal(run.extras.build, 2, 'the answering leg\'s extras come back');
  assert.deepEqual([...run.extras.seen.keys()], ['track-2'], 'the backup never sees the primary\'s seen map');
  assert.deepEqual(seenAtCall, [{ lookup: null, burned: 0 }, { lookup: null, burned: 0 }], 'the backup\'s tools start from the pre-run state');
});

// A timeout is not a hold verdict (hold.ts): two timed-out calls on each leg
// pause neither, so the next call still tries the primary first.
test('timeouts on both legs pause neither leg', async (t) => {
  await configure(t);
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (_b, init) => hang(init) });
  await assert.rejects(pick(), { name: 'AgentDeadlineError' });
  await assert.rejects(pick(), { name: 'AgentDeadlineError' });
  assert.deepEqual(p.sent, ['primary', 'backup', 'primary', 'backup'], 'each call: one primary, one backup');
  assert.deepEqual(holdsSnapshot(), [], 'two timed-out calls per leg pause neither');
});

test('a held backup is not sent the timed-out call, and the primary is not cut short for it', async (t) => {
  await configure(t);
  const refusal = () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: () => refusal() });
  // The backup refuses a call of its own (pinned), which holds it at once.
  await assert.rejects(withFailover('backup-refuses', () => ({}), async (leg) => {
    const { generateText } = await import('ai');
    await generateText({ model: leg.model, prompt: 'x', maxRetries: 0 });
    return { value: 'unexpected', via: 'test' };
  }, 'fallback'));
  assert.equal(holdsSnapshot()[0]?.kind, 'refused');
  const before = p.count('backup');
  const started = Date.now();
  await assert.rejects(pick(), { name: 'AgentDeadlineError' });
  assert.ok(Date.now() - started >= BUDGET_MS - 50, 'with the backup held, the primary keeps its whole budget');
  assert.equal(p.count('backup'), before, 'the held backup got no request');
});

// The segment director's own state (skills/segment-state-journal.ts): only
// what the primary leg wrote is undone before the backup reruns, Sets and
// Maps included, and nothing it writes after that lands.
test('a leg\'s journaled view undoes only that leg\'s writes', () => {
  const state: Record<string, unknown> = { lastSearchedArtist: null, burned: new Set(['a']), seen: new Map([['k', new Set(['x'])]]) };
  const leg = journaledState(state);
  const view = leg.view as typeof state;
  view.lastSearchedArtist = 'Artist';
  (view.burned as Set<string>).add('b');
  ((view.seen as Map<string, Set<string>>).get('k') as Set<string>).add('y');
  (view.seen as Map<string, Set<string>>).set('new-kind', new Set(['z']));
  view.addedByTool = true;
  assert.ok(view.seen instanceof Map && view.burned instanceof Set, 'the view keeps the shapes the tools check');
  assert.equal((state.burned as Set<string>).has('b'), true, 'a write lands on the shared state at once');
  leg.undo();
  assert.equal(state.lastSearchedArtist, null);
  assert.deepEqual([...(state.burned as Set<string>)], ['a']);
  assert.deepEqual([...((state.seen as Map<string, Set<string>>).get('k') as Set<string>)], ['x']);
  assert.ok(!(state.seen as Map<string, unknown>).has('new-kind'), 'a Map entry the leg added is dropped');
  assert.ok(!('addedByTool' in state), 'a key the leg added is dropped');
});

test('another segment\'s writes during the primary run survive its undo', () => {
  const state: Record<string, unknown> = { lastAnySegment: 1, lastSearchedArtist: null, seenHeadlines: new Set<string>(), feedSeen: new Map<string, Set<string>>() };
  const leg = journaledState(state);
  const view = leg.view as typeof state;
  view.lastSearchedArtist = 'Primary lookup';
  (view.seenHeadlines as Set<string>).add('primary-read');
  // A cron skill fire airs meanwhile and writes the shared state directly.
  state.lastAnySegment = 2;
  (state.seenHeadlines as Set<string>).add('aired-headline');
  (state.feedSeen as Map<string, Set<string>>).set('news', new Set(['aired-item']));
  leg.undo();
  assert.equal(state.lastAnySegment, 2, 'the aired segment\'s time stands');
  assert.equal(state.lastSearchedArtist, null, 'the primary\'s lookup is undone');
  assert.deepEqual([...(state.seenHeadlines as Set<string>)], ['aired-headline'], 'only the primary\'s read is unburned');
  assert.deepEqual([...((state.feedSeen as Map<string, Set<string>>).get('news') as Set<string>)], ['aired-item']);
});

test('a key the primary wrote and another writer then changed keeps the later value', () => {
  const state: Record<string, unknown> = { lastSearchedArtist: null };
  const leg = journaledState(state);
  (leg.view as typeof state).lastSearchedArtist = 'Primary lookup';
  state.lastSearchedArtist = 'Aired lookup';
  leg.undo();
  assert.equal(state.lastSearchedArtist, 'Aired lookup');
});

test('a primary tool call still running after the undo writes nothing', () => {
  const state: Record<string, unknown> = { lastSearchedArtist: null, burned: new Set<string>(), feedSeen: new Map<string, Set<string>>([['news', new Set<string>()]]) };
  const leg = journaledState(state);
  const view = leg.view as typeof state;
  // Handles a late tool took before the backup started.
  const burned = view.burned as Set<string>;
  const feed = view.feedSeen as Map<string, Set<string>>;
  const newsSeen = feed.get('news') as Set<string>;
  leg.undo();
  view.lastSearchedArtist = 'Late lookup';
  burned.add('late');
  newsSeen.add('late-item');
  feed.set('weather', new Set(['late']));
  delete view.feedSeen;
  assert.equal(state.lastSearchedArtist, null);
  assert.equal((state.burned as Set<string>).size, 0);
  assert.equal(((state.feedSeen as Map<string, Set<string>>).get('news') as Set<string>).size, 0);
  assert.ok(!(state.feedSeen as Map<string, unknown>).has('weather'));
  assert.ok('feedSeen' in state);
});

// Who gets the first-answer watch and the resend bar: only a call whose
// backup can take over, and only the primary is cut early.
test('the attempt scope: watch on an unpinned primary with a usable backup, bar on either leg of such a call, neither on a backup alone', async (t) => {
  await configure(t);
  const { firstAnswerWatch, timedOutResendBarred } = await import('../src/llm/internal/core/retry-policy.js');
  const seen: Record<string, { watch: boolean; barred: boolean }> = {};
  const probe = (name: string) => async () => {
    seen[name] = { watch: firstAnswerWatch() != null, barred: timedOutResendBarred() };
    return { value: name, via: 'test' };
  };
  await withFailover('scope', () => ({}), (leg) => probe(`unpinned:${leg.label}`)());
  await withFailover('scope', () => ({}), (leg) => (leg.label.endsWith(':primary') ? Promise.reject(Object.assign(new Error('Internal Server Error'), { statusCode: 500 })) : probe('backup leg')()));
  // The 500 marked the primary down: the next call goes to the backup alone.
  await withFailover('scope', () => ({}), (leg) => probe(`alone:${leg.label}`)());
  resetFailoverStickyForTest();
  await withFailover('scope', () => ({}), probe('pinned primary'), 'primary');
  await withFailover('scope', () => ({}), probe('pinned fallback'), 'fallback');
  assert.deepEqual(seen, {
    'unpinned:openai-compatible:primary': { watch: true, barred: true },
    'backup leg': { watch: false, barred: true },
    'alone:openai-compatible:backup': { watch: false, barred: false },
    'pinned primary': { watch: false, barred: false },
    'pinned fallback': { watch: false, barred: false },
  });
});

// --- A caller with a ceiling of its own (a listener request) ---------------
// djAgent's `timeLeftMs` caps every leg's budget, and the failover is sent
// only when it leaves the backup the floor (failover-policy.ts). The floor is
// lowered to a sub-second clock here; the default is pinned below.
const { setMinBackupBudgetForTest, backupWorthSending, MIN_BACKUP_BUDGET_MS } = await import('../src/llm/internal/core/failover-policy.js');
const { legBudgetMs } = await import('../src/llm/internal/strategy/agent.js');
const FLOOR_MS = 200;
const ceiling = (ms: number) => { const at = Date.now() + ms; return () => at - Date.now(); };
function lowFloor(t: TestContext) {
  setMinBackupBudgetForTest(FLOOR_MS);
  t.after(() => setMinBackupBudgetForTest());
}

test('capped: a primary that answered, then ran out, gives the backup only the time left, never a fresh budget', async (t) => {
  await configure(t);
  lowFloor(t);
  let primarySends = 0;
  const p = mockProviders(t, {
    primary: (b, init) => (++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: (_b, init) => hang(init),
  });
  const started = Date.now();
  // The primary's whole budget, then 500 ms left: the hung backup's native
  // run is cut at half of those 500 (1250 ms), not of a fresh budget (1500).
  await assert.rejects(pick({ timeLeftMs: ceiling(BUDGET_MS + 500) }), { name: 'AgentDeadlineError' });
  const elapsed = Date.now() - started;
  assert.equal(p.count('backup'), 1, 'the backup was sent the call');
  assert.ok(elapsed >= BUDGET_MS + 250 - 50 && elapsed < BUDGET_MS + 450, `the backup ran on the time left (${elapsed}ms)`);
});

test('capped: a slow backup answers inside the time left', async (t) => {
  await configure(t);
  lowFloor(t);
  let primarySends = 0;
  mockProviders(t, {
    primary: (b, init) => (++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: async (b) => { await new Promise((resolve) => setTimeout(resolve, 150)); return answers(b, 'track-7'); },
  });
  const out = await pick({ timeLeftMs: ceiling(BUDGET_MS + 700) });
  assert.equal(out.object.id, 'track-7');
});

test('capped: a silent primary is still cut at its share, and the backup gets at most the time left', async (t) => {
  await configure(t);
  lowFloor(t);
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (_b, init) => hang(init) });
  const started = Date.now();
  // Cut at 500 ms; 600 ms left for the backup, not its own 1000, so its hung
  // native run ends at 800 ms, not 1000.
  await assert.rejects(pick({ timeLeftMs: ceiling(BUDGET_MS + 100) }), { name: 'AgentDeadlineError' });
  const elapsed = Date.now() - started;
  assert.deepEqual(p.sent, ['primary', 'backup']);
  assert.ok(elapsed >= 800 - 50 && elapsed < 950, `the backup ran on the time left (${elapsed}ms)`);
});

test('capped: too little time left sends no backup, and the call fails to the caller at once', async (t) => {
  await configure(t);
  lowFloor(t);
  let primarySends = 0;
  const p = mockProviders(t, {
    primary: (b, init) => (++primarySends === 1 ? reply(b, search(1)) : hang(init)),
    backup: (b) => answers(b, 'never'),
  });
  const started = Date.now();
  await assert.rejects(pick({ timeLeftMs: ceiling(BUDGET_MS + FLOOR_MS - 100) }), { name: 'AgentDeadlineError' });
  assert.ok(Date.now() - started < BUDGET_MS + FLOOR_MS - 50, 'no wait for the rest of the ceiling');
  assert.equal(p.count('backup'), 0, 'the backup got no request');
  assert.equal(failoverRoutingSnapshot(), null, 'nothing routed to the backup');
  const failure = recentCalls.find((r: any) => !r.ok);
  assert.doesNotMatch(String(failure?.via), /failover/, 'recorded as a plain primary failure');
});

// The request agent is a defineAgent instance: its run() hands the cap on.
test('capped: defineAgent passes the caller\'s time left to djAgent', async (t) => {
  await configure(t);
  lowFloor(t);
  const p = mockProviders(t, { primary: (_b, init) => hang(init), backup: (b) => answers(b, 'never') });
  const agent = defineAgent<Record<string, unknown>>({
    kind: 'djAgentRequest', schema, maxSteps: 2, timeoutMs: BUDGET_MS,
    buildSystem: () => 'Pick.',
    buildTools: () => ({ tools: { searchLibrary: searchTool() } }),
  });
  const started = Date.now();
  // 300 ms left: the primary is capped to it, and nothing is left for a backup.
  await assert.rejects(agent.run({ messages: [{ role: 'user', content: 'Pick.' }], timeLeftMs: ceiling(300) }), { name: 'AgentDeadlineError' });
  assert.ok(Date.now() - started < 400, 'the leg ran on the caller\'s time left');
  assert.equal(p.count('backup'), 0);
});

// A caller's cap only bounds a two-leg call: with no backup to take the call,
// or a held one, the primary keeps its whole budget as before.
test('capped: a call no backup can take keeps its whole budget', async (t) => {
  await configure(t, { backup: false });
  lowFloor(t);
  mockProviders(t, { primary: (_b, init) => hang(init), backup: () => { throw new Error('no backup configured'); } });
  const started = Date.now();
  await assert.rejects(pick({ timeLeftMs: ceiling(300) }), { name: 'AgentDeadlineError' });
  assert.ok(Date.now() - started >= BUDGET_MS - 50, `the single leg ran its whole budget (${Date.now() - started}ms)`);
});

test('uncapped calls keep the fresh backup budget; the floor is 8 s', () => {
  assert.equal(legBudgetMs(45_000), 45_000);
  assert.equal(legBudgetMs(0), undefined, 'no deadline stays no deadline');
  assert.equal(legBudgetMs(45_000, () => 20_000), 20_000);
  assert.equal(legBudgetMs(45_000, () => 60_000), 45_000);
  assert.equal(legBudgetMs(undefined, () => 20_000), 20_000);
  assert.equal(legBudgetMs(45_000, () => -5), 0);
  assert.equal(MIN_BACKUP_BUDGET_MS, 8_000);
  assert.equal(backupWorthSending(undefined), true);
  assert.equal(backupWorthSending(MIN_BACKUP_BUDGET_MS), true);
  assert.equal(backupWorthSending(MIN_BACKUP_BUDGET_MS - 1), false);
});
