// A line that answers no request never credits one (#2644): an hourly check
// aired "a request from Elena" and nobody of that name had asked for anything.
// Pinned on the prompts the model is actually sent, because a constant nothing
// appends is the regression:
//  - the hourly check and the station ident carry the full ban, on a station
//    whose operator replaced the DJ template too, and under a show say it
//    again in the user message, after the show line, because a brief there
//    asked to "credit whoever asked by name";
//  - links, solo segments, the solo programme open and close, sign-offs and
//    handoff greetings carry only the ban on inventing, since their recap or
//    data can hold a real request;
//  - the request writers carry neither, and still greet the real requester;
//    an unsigned request's intro is told the listener gave no name, after the
//    show line and its brief, and a named one is unchanged (the request
//    agent's half is in request-agent-unnamed.test.ts);
//  - an operator's styled announcement carries neither: they may be crediting a
//    real person.
// Run: npm test -- requester-grounding
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-requester-grounding-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const {
  generateAdLib, generateHandoffGreeting, generateHourlyTime, generateIntro, generateLink, generateProgrammeIntro,
  generateProgrammeOutro, generateSignoff, generateStationId,
  NO_INVENTED_REQUESTER_CLAUSE, NO_REQUEST_BRIEF_CLAUSE, NO_REQUEST_CLAUSE, REQUESTER_GREETING_CLAUSE,
  REQUESTER_NAME_CLAUSE, UNNAMED_REQUESTER_CLAUSE,
} = await import('../src/llm/dj.js');
const { ANGLES } = await import('../src/llm/internal/prompts/context.js');
const { requestSystem } = await import('../src/broadcast/dj-agent/schemas.js');
const { directorSystem, simpleSystem, forcedSystem } = await import('../src/skills/_agent.js');

const HOST = { id: 'p_host', name: 'Iris Vale', soul: 'dry and warm' };
const NEXT_HOST = { id: 'p_next', name: 'Odo Marsh', soul: 'slow and low' };
const TRACK = { id: 't1', title: 'Harbour Lights', artist: 'The Invented Band' };
const SHOW = { id: 's1', name: 'Harbour Nights', topic: 'night music' };
// The brief behind "a request from Elena", in the reporter's words.
const REQUEST_SHOW = {
  id: 's2', name: 'Request Radio',
  topic: 'a listener-driven show. Keep inviting requests and credit whoever asked by name',
};
const context = {
  date: { iso: '2026-11-30', dayLabel: 'Monday', dayOfMonth: 30, monthLabel: 'November', season: 'autumn' },
  clock: { hhmm: '18:00', display: '18:00', spokenDaypart: 'in the evening', spokenTime: 'six in the evening' },
  time: { period: 'evening', vibe: 'steady' },
  activeShow: SHOW,
};

const prompts: { system: string; user: string }[] = [];
const realFetch = globalThis.fetch;
before(async () => {
  await settings.load();
  await settings.update({ llm: {
    provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1', fallback: { enabled: false },
  } } as never);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    assert.ok(url.startsWith('http://127.0.0.1:9/'), `unexpected external request: ${url}`);
    const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    const of = (role: string) => messages.filter((m) => m.role === role).map((m) => m.content).join('\n');
    prompts.push({ system: of('system'), user: of('user') });
    return chatCompletionResponse({ id: 'fixture', message: { role: 'assistant', content: 'A fixture line.' } });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await removeTempDir(stateRoot);
});

async function promptOf(run: () => Promise<unknown>) {
  prompts.length = 0;
  await run();
  assert.equal(prompts.length, 1);
  return { ...prompts[0], all: `${prompts[0].system}\n${prompts[0].user}` };
}

const noRequestWritersFor = (ctx: object): Record<string, () => Promise<unknown>> => ({
  'hourly check': () => generateHourlyTime({ context: ctx, persona: HOST }),
  'hourly check with a show welcome': () => generateHourlyTime({ context: ctx, persona: HOST, showWelcome: true }),
  'station ident': () => generateStationId({ context: ctx, persona: HOST }),
});
const NO_REQUEST_WRITERS = noRequestWritersFor(context);

test('the clause says no request is attached, bans implying one, and bans naming a listener', () => {
  assert.match(NO_REQUEST_CLAUSE, /No listener request is attached to this line/);
  assert.match(NO_REQUEST_CLAUSE, /Do not say or imply that anyone asked for, sent in or dedicated anything/);
  assert.match(NO_REQUEST_CLAUSE, /do not name a listener/);
});

test('the hourly check and the station ident carry the full ban', async () => {
  for (const [name, run] of Object.entries(NO_REQUEST_WRITERS)) {
    const { system, all } = await promptOf(run);
    assert.ok(system.includes(NO_REQUEST_CLAUSE), name);
    assert.equal(all.includes(REQUESTER_GREETING_CLAUSE.trim()), false, name);
  }
});

test('the user-message clause says the ban holds whatever the show brief asks', () => {
  assert.match(NO_REQUEST_BRIEF_CLAUSE, /No listener request is attached to this line/);
  assert.match(NO_REQUEST_BRIEF_CLAUSE, /whatever the show brief says about requests/);
  assert.match(NO_REQUEST_BRIEF_CLAUSE, /credit nobody and name no listener/);
});

test('under a brief that asks to credit requesters, the user message repeats the ban after the show line', async () => {
  for (const [name, run] of Object.entries(noRequestWritersFor({ ...context, activeShow: REQUEST_SHOW }))) {
    const { system, user } = await promptOf(run);
    const showLine = user.indexOf('On now: the show "Request Radio"');
    assert.ok(showLine >= 0, `${name}: the show line is in the user message`);
    assert.ok(user.indexOf('credit whoever asked by name') > showLine, `${name}: and so is the brief`);
    assert.ok(user.indexOf(NO_REQUEST_BRIEF_CLAUSE) > showLine, `${name}: the ban follows the show line`);
    assert.ok(system.includes(NO_REQUEST_CLAUSE), `${name}: the system clause stays`);
    assert.equal(system.includes(NO_REQUEST_BRIEF_CLAUSE), false, name);
  }
});

test('with no show on there is no brief to answer, and no user-message clause', async () => {
  for (const [name, run] of Object.entries(noRequestWritersFor({ ...context, activeShow: null }))) {
    const { system, user } = await promptOf(run);
    assert.equal(user.includes('On now:'), false, name);
    assert.equal(user.includes(NO_REQUEST_BRIEF_CLAUSE), false, name);
    assert.ok(system.includes(NO_REQUEST_CLAUSE), name);
  }
});

test('the ban is not in the DJ template, so replacing the template cannot drop it', async () => {
  assert.equal(settings.DEFAULT_DJ_PROMPT_TEMPLATE.includes(NO_REQUEST_CLAUSE), false);
  const before = settings.get().djPrompt;
  await settings.update({ djPrompt: 'You are {name} on {station}. Thank listeners for their requests by name, every time.' } as never);
  try {
    for (const [name, run] of Object.entries(NO_REQUEST_WRITERS)) {
      const { system } = await promptOf(run);
      assert.ok(system.includes('Thank listeners for their requests'), `${name}: the replaced template is in use`);
      assert.ok(system.indexOf(NO_REQUEST_CLAUSE) > system.indexOf('Thank listeners for their requests'), name);
    }
  } finally {
    await settings.update({ djPrompt: before } as never);
  }
});

test('no hourly or ident tone asks for what the ban forbids', () => {
  const banned = /\b(ask(s|ed|ing)?|request(s|ed)?|dedicat\w*|sent in)\b/i;
  assert.deepEqual([...ANGLES.hourly, ...ANGLES.station_id].filter((tone) => banned.test(tone)), []);
});

test('a request intro carries neither ban and still greets the real requester', async () => {
  const { all } = await promptOf(() => generateIntro({
    track: TRACK, context, persona: HOST, requestedBy: 'Platter Pete', requestText: 'something for the drive home',
  }));
  assert.equal(all.includes(NO_REQUEST_CLAUSE), false);
  assert.equal(all.includes(NO_INVENTED_REQUESTER_CLAUSE), false);
  assert.ok(all.includes('Requested by: Platter Pete'));
  assert.ok(all.includes(REQUESTER_GREETING_CLAUSE.trim() + REQUESTER_NAME_CLAUSE));
  assert.equal(all.includes(UNNAMED_REQUESTER_CLAUSE), false);
});

test('an unsigned request intro says the listener gave no name, after a brief that asks for one', async () => {
  for (const requestedBy of ['anon', null]) {
    const { user, all } = await promptOf(() => generateIntro({
      track: TRACK, context: { ...context, activeShow: REQUEST_SHOW }, persona: HOST,
      requestedBy, requestText: 'something to dance to',
    }));
    const showLine = user.indexOf('On now:');
    const brief = user.indexOf(REQUEST_SHOW.topic);
    const rule = user.indexOf(UNNAMED_REQUESTER_CLAUSE);
    assert.ok(showLine > -1 && brief > showLine, `${requestedBy}: the brief is on the show line`);
    assert.ok(rule > brief, `${requestedBy}: the rule comes after the brief`);
    assert.ok(user.includes(`Now starting: "${TRACK.title}" by ${TRACK.artist}\n${UNNAMED_REQUESTER_CLAUSE}`), `${requestedBy}: the last context line`);
    assert.equal(user.indexOf(UNNAMED_REQUESTER_CLAUSE, rule + 1), -1, `${requestedBy}: said once`);
    assert.equal(all.includes('Requested by:'), false, String(requestedBy));
    assert.equal(all.includes(REQUESTER_GREETING_CLAUSE.trim()), false, String(requestedBy));
  }
});

test("a named request intro is unchanged: it differs from an unsigned one only in who asked", async () => {
  // Up to the tone line, which rotates.
  const untoned = (user: string) => user.slice(0, user.indexOf('\n\nTone for this segment'));
  const args = { track: TRACK, context: { ...context, activeShow: REQUEST_SHOW }, persona: HOST, requestText: 'something for the drive home' };
  const named = untoned((await promptOf(() => generateIntro({ ...args, requestedBy: 'Platter Pete' }))).user);
  const unnamed = untoned((await promptOf(() => generateIntro({ ...args, requestedBy: 'anon' }))).user);
  assert.equal(
    unnamed
      .replace(`\n${UNNAMED_REQUESTER_CLAUSE}`, '')
      .replace('\n- This is a listener request', `\n- ${REQUESTER_GREETING_CLAUSE.trim()}${REQUESTER_NAME_CLAUSE}\n- This is a listener request`)
      .replace('\nListener asked:', '\nRequested by: Platter Pete\nListener asked:'),
    named,
  );
});

test('the request agent carries neither ban and keeps its greeting rule', () => {
  const system = requestSystem(HOST as never);
  assert.equal(system.includes(NO_REQUEST_CLAUSE), false);
  assert.equal(system.includes(NO_INVENTED_REQUESTER_CLAUSE), false);
  assert.ok(system.includes(REQUESTER_GREETING_CLAUSE + REQUESTER_NAME_CLAUSE));
});

test('an operator\'s styled announcement carries neither ban', async () => {
  const { all } = await promptOf(() => generateAdLib({ instruction: 'thank Platter Pete for the request', context }));
  assert.equal(all.includes(NO_REQUEST_CLAUSE), false);
  assert.equal(all.includes(NO_INVENTED_REQUESTER_CLAUSE), false);
  assert.ok(all.includes('thank Platter Pete for the request'));
});

test('links, solo segments, the solo programme open and close and handoffs ban only the invention', async () => {
  const cap = { kind: 'curiosity', desc: 'one curious fact' };
  const rendered: Record<string, string> = {
    link: (await promptOf(() => generateLink({ current: TRACK, context, persona: HOST }))).all,
    'programme intro': (await promptOf(() => generateProgrammeIntro({ show: SHOW, context, persona: HOST }))).all,
    'programme outro': (await promptOf(() => generateProgrammeOutro({ show: SHOW, context, persona: HOST }))).all,
    'show sign-off': (await promptOf(() => generateSignoff({ personaOut: HOST, personaIn: NEXT_HOST, context }))).all,
    'handoff greeting': (await promptOf(() => generateHandoffGreeting({ personaIn: NEXT_HOST, personaOut: HOST, context }))).all,
    'same-host greeting': (await promptOf(() => generateHandoffGreeting({ personaIn: HOST, personaOut: HOST, sameHost: true, context }))).all,
    'segment director': directorSystem(HOST, [cap], 'moderate', []),
    'direct segment': simpleSystem(HOST, cap, 'moderate', []),
    'forced segment': forcedSystem(HOST, cap, []),
    'forced grounded segment': forcedSystem(HOST, cap, [], { mayAbstain: true }),
  };
  for (const [name, text] of Object.entries(rendered)) {
    assert.ok(text.includes(NO_INVENTED_REQUESTER_CLAUSE), name);
    assert.equal(text.includes(NO_REQUEST_CLAUSE), false, name);
    assert.equal(text.includes(NO_REQUEST_BRIEF_CLAUSE), false, name);
  }
});
