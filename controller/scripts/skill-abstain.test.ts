// Pins skills/abstain-policy.ts and the surfaces that consume it — the forced
// segment schema/prompt, the autonomous pool-mode director (skills/_agent.ts),
// and the web-search built-in's own relevance filter (issues #1412/#1446).
//
// The bug: a forced skill run (Run-now button, per-skill cron, programme
// feature beat) was told "you must produce a line, silence is not an option",
// while web-search's SKILL.md told the same model "use only what the search
// returned; if it surfaced nothing solid, say nothing". A search for "Cue
// musician latest news" came back with an empty answer and three sources about
// other things, so the two instructions could not both be obeyed — and the
// model resolved it by re-airing a hallucinated story from earlier in the hour.
//
// The three halves pinned here:
//   1. requiresGrounding — WHICH skills may stand down. Everything with a data
//      tool, except the ones that write their own material (curiosity), and
//      overridable by the skill author or the operator.
//   2. forcedSchema/forcedSystem — the abstention field and the changed mandate
//      appear ONLY for a grounded run, so an ungrounded operator trigger can
//      still never answer with silence.
//   3. web-search's filter — the reporter's exact result set yields
//      `available: false` rather than three off-topic sources.
//
// Run: `npm test -- skill-abstain`.

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// _agent.ts pulls in settings/queue, which derive paths from STATE_DIR at
// module scope — same preamble as skill-cron-gates.test.ts.
const STATE_DIR = createTempDir(join(tmpdir(), 'skill-abstain-'));
process.env.STATE_DIR = STATE_DIR;
const DRY_WELL_ATTEMPTS = join(STATE_DIR, 'dry-well-attempts.txt');

// Two skills on disk for the end-to-end run below: one whose data tool reports
// nothing usable, and one that reports nothing usable but declares it writes its
// own material anyway. Written BEFORE the imports so loadSkills() sees them.
function writeSkill(slug: string, tool: string, extra = '') {
  const dir = join(STATE_DIR, 'skills', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${slug}\n${extra}---\nSay something about ${slug}.\n`);
  writeFileSync(join(dir, 'tool.mjs'), tool);
}
writeSkill('dry-well', `import { appendFileSync } from 'node:fs';
export default async () => {
  appendFileSync(${JSON.stringify(DRY_WELL_ATTEMPTS)}, 'attempt\\n');
  return { available: false };
};
`);
writeSkill('own-material', 'export const requiresData = false;\nexport default async () => ({ available: false });\n');
// For the failover runs, which swap in their own tool.
for (const slug of ['leg-automatic', 'leg-automatic-late', 'leg-forced', 'leg-forced-late']) {
  writeSkill(slug, 'export default async () => ({ available: false });\n');
}
// Non-grounded skills for the failover names/weather probes: their line airs on
// the backup's own answer, so the per-leg collectors are what is under test.
for (const slug of ['leg-automatic-names', 'leg-forced-names', 'leg-automatic-nofail', 'leg-forced-nofail']) {
  writeSkill(slug, 'export const requiresData = false;\nexport default async () => ({ available: false });\n');
}
// A weather skill that may write from the reading in its prompt when its tool
// is not called (skills/abstain-policy.ts factsInPrompt).
writeSkill('weather', 'export default async () => ({ available: false });\n', 'context: weather, clock\ncooldown: 0s\n');

const { requiresGrounding, unusableDataReason, standDownReason, groundingWatch, declaredBool, repairLegacySkillData, mentionsArtist } =
  await import('../src/skills/abstain-policy.js');
const { agenticTick, forcedSchema, forcedSystem, runCapability, chooseCapability } = await import('../src/skills/_agent.js');
const { runCohostedCapability } = await import('../src/skills/cohosted.js');
const { loadSkills, loadedCapabilities } = await import('../src/skills/loader.js');
const { buildSegmentTools } = await import('../src/llm/segment-tools.js');
const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const webSearch = (await import('../src/skills/builtins/web-search/tool.mjs')).default;
const nowPlayingDig = (await import('../src/skills/builtins/now-playing-dig/tool.mjs')).default;

const dataCap = (over = {}) => ({ kind: 'web-search', toolFn: () => ({}), ...over });

// --- 1. which skills may stand down ----------------------------------------

test('a skill that speaks from fetched data is grounded by default', () => {
  assert.equal(requiresGrounding(dataCap()), true);
  assert.equal(requiresGrounding(dataCap({ kind: 'news' })), true);
  assert.equal(requiresGrounding(dataCap({ kind: 'some-operator-skill' })), true);
});

test('a skill with no data tool is never grounded', () => {
  // Nothing was fetched, so nothing can be missing: it writes from the moment
  // and its brief, which is all it ever had. An operator trigger on one of
  // these must still always produce a line.
  assert.equal(requiresGrounding({ kind: 'web-search' }), false);
  assert.equal(requiresGrounding(null), false);
  assert.equal(requiresGrounding(undefined), false);
});

test('curiosity is exempt — its available:false is a hand-off, not a silence', () => {
  // skills/curiosity.ts treats "no external item" as the cue to write its own
  // factoid. Standing it down would mute a skill working exactly as designed.
  assert.equal(requiresGrounding(dataCap({ kind: 'curiosity' })), false);
});

test('a skill author can declare the answer for a copy of a built-in', () => {
  // The kind default is keyed on the shipped name, so a RENAMED copy of
  // curiosity would otherwise become grounded. tool.mjs travels with the copy.
  assert.equal(requiresGrounding(dataCap({ kind: 'my-curiosity', requiresData: false }), ), false);
  assert.equal(requiresGrounding(dataCap({ kind: 'curiosity', requiresData: true })), true);
});

test('the operator frontmatter line outranks the skill author', () => {
  const cap = dataCap({ kind: 'my-skill', requiresData: false, config: { requiresData: 'true' } });
  assert.equal(requiresGrounding(cap), true);
  // Frontmatter values arrive as strings — both directions must parse.
  assert.equal(requiresGrounding(dataCap({ config: { requiresData: 'false' } })), false);
});

test('an unrecognised declaration falls through to the default, not to false', () => {
  // The dangerous direction: reading "maybe" as an opt-out would silently
  // restore the bug for that skill.
  assert.equal(declaredBool('perhaps'), undefined);
  assert.equal(declaredBool(''), undefined);
  assert.equal(declaredBool(undefined), undefined);
  assert.equal(requiresGrounding(dataCap({ config: { requiresData: 'perhaps' } })), true);
});

// --- 2. what counts as unusable --------------------------------------------

test('a fetch error and an explicit available:false are both unusable', () => {
  assert.match(String(unusableDataReason({ error: 'Brave HTTP 429' })), /429/);
  assert.equal(typeof unusableDataReason({ available: false }), 'string');
});

test('a persisted legacy news tool empty response is unavailable', () => {
  const data = repairLegacySkillData({ kind: 'news' }, { headlines: [] });
  assert.equal(typeof unusableDataReason(data), 'string');
  assert.deepEqual(data, { headlines: [], available: false });
});

test('an older now-playing dig with only unrelated snippets is unavailable', () => {
  const data = repairLegacySkillData({ kind: 'now-playing-dig' }, {
    artist: 'Modest Mouse', title: 'Missed the Boat', answer: '',
    sources: ['BING magazine: the web missed the boat on production credits'],
  });
  assert.deepEqual(data, {
    artist: 'Modest Mouse', title: 'Missed the Boat', answer: '',
    sources: ['BING magazine: the web missed the boat on production credits'], available: false,
  });
});

test('an older artist web-search with only unrelated snippets is unavailable', () => {
  const data = repairLegacySkillData({ kind: 'web-search' }, {
    artist: 'Cue', answer: '', sources: ['Queueing etiquette: the latest advice'],
  });
  assert.deepEqual(data, {
    artist: 'Cue', answer: '', sources: ['Queueing etiquette: the latest advice'], available: false,
  });
});

test('legacy repair matches the artist as a whole word, like the shipped tool', () => {
  assert.equal(mentionsArtist('Below the surface: a review', 'Low'), false, 'a substring is not a mention');
  assert.equal(mentionsArtist('Low: Double Negative review', 'Low'), true);
  const data = repairLegacySkillData({ kind: 'now-playing-dig' }, {
    artist: 'Low', title: 'Lazy', answer: '', sources: ['Below average: why lazy reviews miss the point'],
  });
  assert.equal(data.available, false);
  const kept = { artist: 'Low', answer: '', sources: ['Low: the slowcore band from Duluth'] };
  assert.equal(repairLegacySkillData({ kind: 'now-playing-dig' }, kept), kept);
  assert.equal(repairLegacySkillData({ kind: 'news' }, { headlines: [], available: true }).available, true,
    'a tool that gives its own verdict is believed');
});

test('the segment wrapper preserves usable custom queries unrelated to the artist', async () => {
  const sources = ['Sway: a ballroom standard recorded by many artists'];
  const tools = buildSegmentTools({}, {}, [{
    kind: 'web-search', toolName: 'search', toolInputs: { query: 'what to search for' },
    toolFn: async (_ctx, _state, _services, _config, input) => webSearch({}, {}, {
      nowPlaying: () => ({ artist: 'Cue' }),
      searchWeb: async () => ({ answer: '', results: [{ title: 'Sway', content: 'a ballroom standard recorded by many artists' }] }),
    }, {}, input),
  }]);
  const data = await tools.search.execute({ query: 'history of Sway' });
  assert.deepEqual(data.sources, sources);
  assert.equal(data.query, 'history of Sway');
  assert.equal(unusableDataReason(data), null);
});

test('now-playing dig drops unrelated generic-title results before Direct can see them', async () => {
  const data = await nowPlayingDig({}, {}, {
    nowPlaying: () => ({ artist: 'Modest Mouse', title: 'Missed the Boat' }),
    searchWeb: async () => ({ answer: '', results: [
      { title: 'BING magazine', content: 'the web missed the boat on production credits' },
    ] }),
  });
  assert.deepEqual(data, { available: false });
});

test('real data — and no data at all — are not stand-down reasons', () => {
  const data: Record<string, unknown> = { answer: 'a real answer', sources: [] };
  assert.equal(unusableDataReason(data), null);
  assert.equal(unusableDataReason({ available: true }), null);
  // null is what fetchSegmentData returns for a capability with no tool.
  assert.equal(unusableDataReason(null), null);
  assert.equal(unusableDataReason(undefined), null);
});

test('standDownReason only fires for a grounded skill', () => {
  const empty = { available: false };
  assert.equal(typeof standDownReason(dataCap(), empty), 'string');
  assert.equal(standDownReason(dataCap({ kind: 'curiosity' }), empty), null);
  const data: Record<string, unknown> = { answer: 'something real' };
  assert.equal(standDownReason(dataCap(), data), null);
});

test('weather may be written from the reading in the prompt, and only then', () => {
  const weather = dataCap({ kind: 'weather', contextFields: ['clock', 'weather'] });
  const reading = { weather: { condition: 'rain' } };
  assert.equal(groundingWatch(reading).standDown(weather), null);
  assert.equal(typeof groundingWatch({ weather: null }).standDown(weather), 'string');
  assert.equal(typeof groundingWatch({ weather: { condition: 'unknown' } }).standDown(weather), 'string');
  assert.equal(typeof groundingWatch(reading).standDown(dataCap()), 'string', 'no other skill has its facts there');
  // Without `weather` on its context line the prompt never held the reading.
  for (const contextFields of [undefined, ['clock', 'show']]) {
    assert.equal(typeof groundingWatch(reading).standDown(dataCap({ kind: 'weather', contextFields })), 'string');
  }
  assert.equal(groundingWatch(reading).standDown(dataCap({ kind: 'weather', contextFields: 'all' })), null);
  // The tool saying it has nothing outranks the reading.
  const refused = groundingWatch(reading);
  refused.onResult('weather', { available: false });
  assert.equal(typeof refused.standDown(weather), 'string');
  // For its own failover leg only: the next one starts over (#2895).
  refused.reset();
  assert.equal(refused.standDown(weather), null);
});

// --- 3. the schema and the prompt ------------------------------------------

test('the abstention field is absent, not false, on an ungrounded run', () => {
  // An operator asking for a weather segment must not be handed a silence
  // token — that would be a new way for an explicit action to produce nothing.
  // Asserted through a parse rather than off the schema's shape: modelTolerant
  // wraps the object in a preprocess, and a run's real exposure to the field is
  // what survives parsing anyway.
  const ungrounded = forcedSchema().parse({ air: false, text: 'a line', sfx: null });
  assert.equal('air' in ungrounded, false);
  const grounded = forcedSchema({ mayAbstain: true })
    .parse({ reason: 'r', air: false, text: '', sfx: null });
  assert.ok('air' in grounded);
  assert.equal(grounded.air, false);
});

test('the mandate flips with mayAbstain', () => {
  const cap = { kind: 'web-search', desc: 'brief' };
  const mandatory = forcedSystem({ name: 'DJ' }, cap, []);
  const grounded = forcedSystem({ name: 'DJ' }, cap, [], { mayAbstain: true });
  assert.match(mandatory, /silence is not an option/);
  assert.doesNotMatch(grounded, /silence is not an option/);
  // The recycling ban is load-bearing: the model's own earlier lines are in its
  // window, so "don't invent" alone leaves reaching backwards looking legal.
  assert.match(grounded, /what you said earlier/i);
  assert.match(grounded, /"air" to false/);
});

// --- 4. web-search's own filter (the reported result set) -------------------

const servicesFor = (result) => ({
  searchReady: () => true,
  nowPlaying: () => ({ artist: 'Cue', title: 'Sway' }),
  searchWeb: async () => result,
});

test('sources that never name the artist are reported as nothing to say', async () => {
  const data = await webSearch({}, {}, servicesFor({
    answer: '',
    results: [
      { title: 'AP Music', content: 'General music industry roundup for the week.' },
      { title: 'Best albums of the month', content: 'A list of records by other people.' },
    ],
  }), {}, {});
  assert.deepEqual(data, { available: false });
});

test('a name-match the filter cannot judge still reaches the model — and stops there', async () => {
  // "The New Cue" is a music newsletter, not the artist Cue, and no
  // deterministic filter can tell those apart. So the filter drops what it CAN
  // judge (the AP roundup) and this one survives — which is exactly why the
  // second half of the fix exists: the run is grounded, so the model that sees
  // one thin off-topic source can set air:false instead of writing a story.
  const data = await webSearch({}, {}, servicesFor({
    answer: '',
    results: [
      { title: 'The New Cue', content: 'A music newsletter interviewing other artists.' },
      { title: 'AP Music', content: 'General music industry roundup for the week.' },
    ],
  }), {}, {});
  assert.equal(data.sources.length, 1);
  assert.match(data.sources[0], /The New Cue/);
  assert.equal(requiresGrounding(dataCap()), true);
});

test('a source that actually names the artist survives', async () => {
  const data = await webSearch({}, {}, servicesFor({
    answer: '',
    results: [
      { title: 'AP Music', content: 'Unrelated industry roundup.' },
      { title: 'Cue announces spring tour', content: 'Cue will play eight dates in March.' },
    ],
  }), {}, {});
  assert.equal(data.available, undefined);
  assert.equal(data.sources.length, 1);
  assert.match(data.sources[0], /spring tour/);
});

test('the filter is word-boundary, not substring', async () => {
  // "cued", "rescue" and friends are not the artist. This is the half that
  // makes the filter worth having for short names.
  const data = await webSearch({}, {}, servicesFor({
    answer: '',
    results: [{ title: 'Rescue crews respond', content: 'A queue formed; someone cued the tape.' }],
  }), {}, {});
  assert.deepEqual(data, { available: false });
});

// --- 5. the forced run itself, end to end ----------------------------------

test('a forced run on empty data stands down without ever calling the model', async () => {
  // The whole point: no LLM is configured in this test, and none is reached.
  // A model call here would throw (or worse, on a real station, invent) — the
  // stand-down happens on the fetched data, before generation. Pool mode is
  // the path with no tool loop, so this pins the branch that decides in code.
  const settings = await import('../src/settings.js');
  const { loadSkills } = await import('../src/skills/loader.js');
  await settings.load();
  await settings.update({ llm: { pickerAgent: false } });
  await loadSkills();

  const run = await runCapability('dry-well', { time: {}, clock: {} });
  assert.equal(run.aired, false);
  assert.equal(run.text, null);
  assert.match(String(run.reason), /nothing fresh/);
});

test('pool mode skips generation and backs off when grounded data is unavailable', async () => {
  const settings = await import('../src/settings.js');
  await settings.update({
    llm: { pickerAgent: false, provider: 'openai', apiKey: '', agentTimeoutMs: 5_000 },
    skills: { enabled: { 'dry-well': true } },
    personas: settings.get().personas.map((p: { id: string }, i: number) =>
      (i === 0 ? { ...p, frequency: 'aggressive', djMode: false } : p)),
  });

  const attempts = () => existsSync(DRY_WELL_ATTEMPTS)
    ? readFileSync(DRY_WELL_ATTEMPTS, 'utf8').trim().split('\n').filter(Boolean).length
    : 0;
  const before = attempts();
  queue.djLog = [];

  await agenticTick({ time: {}, clock: {} });

  assert.equal(attempts(), before + 1, 'the first tick fetches the selected skill once');
  assert.ok(
    queue.djLog.some(e => e.kind === 'scheduler'
      && e.message.includes('[segment] dry-well → unavailable → skipped before LLM')),
    'the booth log exposes the pre-LLM skip and selected skill',
  );
  assert.ok(
    !queue.djLog.some(e => e.kind === 'error' && e.message.startsWith('Segment agent failed:')),
    'unavailable source data never reaches the LLM failure path',
  );

  await agenticTick({ time: {}, clock: {} });
  assert.equal(attempts(), before + 1, 'the unavailable skill is backed off on the next scheduler tick');
});

test("a skill's own requiresData export survives the loader", async () => {
  // The other direction, and the wiring the exemption rides on: a
  // curiosity-style skill declares `requiresData = false` in its tool.mjs, and
  // that has to reach the policy through loadSkills() — otherwise the exemption
  // works only for the kinds hard-coded in abstain-policy.ts. Asserted on the
  // loaded capability rather than by running it, so no model is involved.
  const { loadedCapabilities } = await import('../src/skills/loader.js');
  const caps = loadedCapabilities();
  const dry = caps.find(c => c.kind === 'dry-well');
  const own = caps.find(c => c.kind === 'own-material');
  assert.ok(dry && own, 'both fixture skills loaded');
  assert.equal(requiresGrounding(dry), true);
  assert.equal(requiresGrounding(own), false);
});

// --- 6. a failover: a line is judged on its own leg --------------------------

// The primary calls the skill's tool, then never answers again, so its deadline
// hands the run to the backup, whose own search finds nothing and which writes
// the line anyway (#2895). Only the provider is faked, as a fetch speaking the
// chat-completions shape: the legs, the deadline, the agent loop and the
// runners are the real code.
const LEG_BUDGET_MS = 1000;
const FOUND = { answer: 'It samples "The Roof Is on Fire".' };
const EMPTY = { available: false };
const LINE = 'It is built on a sample from "The Great Gig in the Sky".';
const HOST = { id: 'p_host', name: 'Host' };
const GUEST = { id: 'p_guest', name: 'Guest' };

type Tool = (ctx: unknown, state: any) => Promise<unknown>;
type LegRun = { answer: (kind: string) => unknown; aired: (kind: string, toolFn: Tool, segmentState?: object, ctx?: unknown) => Promise<boolean> };

let spoken: string[] = [];
const swapTool = (kind: string, toolFn: Tool) => {
  loadedCapabilities().find((cap) => cap.kind === kind).toolFn = toolFn;
};
const RUNS: Record<string, LegRun> = {
  automatic: {
    answer: (kind) => ({ reason: 'tests', air: true, segment: { kind, text: LINE, sfx: null } }),
    aired: async (kind, toolFn, _state, ctx = { time: {}, clock: {} }) => {
      swapTool(kind, toolFn);
      await agenticTick(ctx);
      return spoken.length > 0;
    },
  },
  forced: {
    answer: () => ({ reason: 'tests', air: true, text: LINE, sfx: null }),
    aired: async (kind, toolFn, _state, ctx = { time: {}, clock: {} }) => {
      swapTool(kind, toolFn);
      return (await runCapability(kind, ctx)).aired;
    },
  },
  'co-hosted': {
    answer: () => ({ reason: 'tests', air: true, lines: [{ speaker: HOST.id, text: LINE }, { speaker: GUEST.id, text: LINE }] }),
    aired: async (kind, toolFn, segmentState = {}) => (await runCohostedCapability({
      capability: { kind, desc: 'Dig.', toolName: `skill_${kind}`, toolDesc: 'Dig.', toolFn, config: {} },
      host: HOST, guests: [GUEST], context: {}, situation: 'Now.', segmentState,
    })).aired,
  },
};

// Points the station at a primary that answers once, with a tool call, and a
// backup that calls the tool, then writes `answer`. Returns the backup's requests.
async function failingOver(
  t: TestContext,
  kind: string,
  answer: unknown,
  beforeAnswer = async () => {},
  { backupTool = true, failover = true }: { backupTool?: boolean; failover?: boolean } = {},
) {
  const leg = (name: string) => ({ provider: 'openai-compatible', model: name, baseUrl: `http://${name}.invalid/v1`, compatibleMode: 'hosted' });
  await settings.load();
  await settings.update({
    personas: [{ ...settings.get().personas[0], frequency: 'aggressive', djMode: false, skills: [kind] }],
    skills: { enabled: { [kind]: true } },
    tts: { enabled: true }, sfx: { enabled: false },
    llm: { ...leg('primary'), segmentRuntime: 'agent', fallback: { enabled: true, ...leg('backup') } },
  } as never);
  settings.get().llm.agentTimeoutMs = LEG_BUDGET_MS;
  await loadSkills();

  spoken = [];
  queue.senderBusy = true;
  t.mock.method(queue as any, '_speak', async (text: string) => { spoken.push(text); return 'clip.wav'; });
  t.mock.method(queue as any, '_airVoice', async () => ({ voiceId: 'v', clipMs: 1000, aired: Promise.resolve(null) }));

  const sent: Record<string, any[]> = { primary: [], backup: [] };
  t.mock.method(globalThis, 'fetch', (async (url: unknown, init: RequestInit) => {
    const name = String(url).includes('primary.invalid') ? 'primary' : 'backup';
    const body = JSON.parse(String(init.body));
    sent[name].push(body);
    let message: Record<string, unknown>;
    if (sent[name].length === 1 && (name === 'primary' || backupTool)) {
      message = { content: null, tool_calls: [{ id: `${name}-1`, type: 'function', function: { name: body.tools[0].function.name, arguments: '{}' } }] };
    } else if (name === 'primary') {
      if (failover) {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      }
      await beforeAnswer();
      message = { content: JSON.stringify(answer) };
    } else {
      await beforeAnswer();
      message = { content: JSON.stringify(answer) };
    }
    return Response.json({
      id: 'x', object: 'chat.completion', created: 1, model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }) as typeof fetch);
  return sent.backup;
}

for (const [name, { answer, aired }] of Object.entries(RUNS)) {
  test(`${name}: a backup that found nothing airs nothing, whatever the primary found`, async (t) => {
    const kind = `leg-${name}`;
    await failingOver(t, kind, answer(kind));
    let calls = 0;
    assert.equal(await aired(kind, async () => (++calls === 1 ? FOUND : EMPTY)), false);
    assert.equal(calls, 2, 'each leg searched once');
  });

  test(`${name}: a primary search that ends during the backup's run does not count for it`, async (t) => {
    const kind = `leg-${name}-late`;
    let finishPrimary = (_data: unknown) => {};
    const late = new Promise((resolve) => { finishPrimary = resolve; });
    await failingOver(t, kind, answer(kind), async () => {
      finishPrimary(FOUND);
      await new Promise((resolve) => setImmediate(resolve));
    });
    let calls = 0;
    assert.equal(await aired(kind, async () => (++calls === 1 ? late : EMPTY)), false);
    assert.equal(calls, 2, 'each leg searched once');
  });
}

test('a co-hosted backup starts from the state the primary started from', async (t) => {
  // A feed skill burns the items it reads, so on the state a failed primary
  // left behind the backup would find nothing fresh.
  const { answer, aired } = RUNS['co-hosted'];
  const backup = await failingOver(t, 'leg-state', answer('leg-state'));
  const segmentState: { burned?: boolean } = {};
  assert.equal(await aired('leg-state', async (_ctx, state) => {
    if (state.burned) return EMPTY;
    state.burned = true;
    return FOUND;
  }, segmentState), true);
  assert.match(JSON.stringify(backup.at(-1).messages), /The Roof Is on Fire/, 'the backup found it for itself');
  assert.equal(segmentState.burned, true, 'what the answering leg read stays burned');
});

// --- 7. a failover: the line's names and weather reading are its own leg's ----

// The primary's search returns a foreign-script name, then never answers; the
// backup writes the line without calling the tool (#2920). Its names must hold
// the brief only, never what the primary's tool found.
const NAME_FOUND = { ...FOUND, name: 'Ζeta' };

for (const [mode, kind] of [['automatic', 'leg-automatic-names'], ['forced', 'leg-forced-names']] as const) {
  test(`${mode}: a backup's names hold the brief and its own results only`, async (t) => {
    const { answer, aired } = RUNS[mode];
    await failingOver(t, kind, answer(kind), async () => {}, { backupTool: false });
    const announced: unknown[][] = [];
    t.mock.method(queue, 'announce', async (text: string, _kind: string, opts: any = {}) => {
      spoken.push(text);
      announced.push(opts.names || []);
      return { accepted: true, deferred: false, completed: Promise.resolve(true) };
    });
    assert.equal(await aired(kind, async () => NAME_FOUND), true);
    const names = JSON.stringify(announced.at(-1));
    assert.match(names, /The current moment/, 'the brief both models got stays');
    assert.doesNotMatch(names, /Roof Is on Fire|Ζeta/, "the primary's fetch is not the backup's names");
  });

  test(`${mode}: a run with no failover still carries its own results as names`, async (t) => {
    const nofail = `leg-${mode}-nofail`;
    await failingOver(t, nofail, RUNS[mode].answer(nofail), async () => {}, { failover: false });
    const announced: unknown[][] = [];
    t.mock.method(queue, 'announce', async (text: string, _kind: string, opts: any = {}) => {
      spoken.push(text);
      announced.push(opts.names || []);
      return { accepted: true, deferred: false, completed: Promise.resolve(true) };
    });
    assert.equal(await RUNS[mode].aired(nofail, async () => NAME_FOUND), true);
    assert.match(JSON.stringify(announced.at(-1)), /Roof Is on Fire/, 'its own search names the line');
  });
}

// The primary's weather tool returned a stormy reading, then timed out; the
// backup writes from the prompt's reading (clear). What aired must record the
// station's reading, never the primary's stormy one (#2920).
const weatherCtx = (condition: string) => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  clock: {}, weather: { condition, temp: 17, tempUnit: 'C', location: 'Town' }, festival: null, dominantMood: 'calm',
}) as never;
const stormy = { available: true, condition: 'stormy', outlookKinds: ['rain-likely'] };

for (const [mode, condition] of [['automatic', 'clear'], ['forced', 'cloudy']] as const) {
  test(`${mode}: the weather recorded as aired is never the failed primary's reading`, async (t) => {
    const { answer, aired } = RUNS[mode];
    await failingOver(t, 'weather', answer('weather'), async () => {}, { backupTool: false });
    assert.equal(await aired('weather', async () => stormy, {}, weatherCtx(condition)), true);
    const weatherCap = loadedCapabilities().find((c) => c.kind === 'weather');
    const ctx = weatherCtx(condition);
    assert.equal(chooseCapability([weatherCap], ctx), null, 'the reading that aired was the station\'s own');
    assert.equal(chooseCapability([weatherCap], weatherCtx('stormy'))?.kind, 'weather', 'the failed primary\'s sky never counted as said');
  });
}

test('a weather run with no failover records the reading its own tool returned', async (t) => {
  await failingOver(t, 'weather', RUNS.forced.answer('weather'), async () => {}, { failover: false });
  swapTool('weather', async () => stormy);
  const run = await runCapability('weather', weatherCtx('foggy'));
  assert.equal(run.aired, true);
  const weatherCap = loadedCapabilities().find((c) => c.kind === 'weather');
  assert.equal(chooseCapability([weatherCap], weatherCtx('stormy')), null, 'its own stormy reading is remembered');
  assert.equal(chooseCapability([weatherCap], weatherCtx('foggy'))?.kind, 'weather', 'a different sky is still news');
});
