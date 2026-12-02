// Station IDs stop opening the same way.
//
// Heard on air (a Greek-speaking station, one model): of 48 idents in a day, 9
// opened on the station's own name, 5 on «Όπου κι αν…», 3 on «Ένα δωμάτιο,
// μία…»; the day before, «Ένα δωμάτιο, μια κονσόλα» opened 5 of 10. Idents come
// every ~20 minutes with links in between, and the only openers list the ident
// prompt had was the last six distinct voice lines of every kind, five words
// each: by the next ident the previous one had been pushed out by links, and a
// five-word opener never matched a repeated two- or three-word frame.
//
// Pinned here: queue.getRecentKindOpeners(kind) keeps the last idents' short
// frames whatever aired between them, from the same session prompt memory
// (verbatim lines withheld, a guest's line by its words), and the ident (and
// hourly) prompt names them in a section of its own.
// Run: npm test -- kind-openers

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { weekFor } from './test-utils/fixtures.js';

const root = createTempDir(join(tmpdir(), 'subwave-kind-openers-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { decoratePrompt } = await import('../src/llm/internal/prompts/context.js');
const { generateStationId, generateHourlyTime, STATION_ID_OPENERS_NOTE } = await import('../src/llm/internal/prompts/scripts.js');
const { setKindOpenersSource, kindOpenersFor, openerFrame, recentKindFrames } = await import('../src/broadcast/kind-openers.js');
const { VERBATIM_META, HOURLY_CHECK_STRIPPED } = await import('../src/broadcast/prompt-memory.js');

const template = settings.get().personas[0];
const HOST = { ...template, id: 'p_host', name: 'Iris Vale', language: 'Greek' };
const GUEST = { ...template, id: 'p_guest', name: 'Odo Marsh', language: 'Greek' };
const SHOW = 's_harbour';
const STATION = 'Harbour Light Radio';

await settings.update({
  personas: [HOST, GUEST], activePersonaId: HOST.id,
  shows: [{ id: SHOW, name: 'Harbour Nights', topic: 'night music', personaId: HOST.id, energies: ['medium'], guestPersonaIds: [GUEST.id] }],
  schedule: weekFor(SHOW), scheduleOverride: null,
  station: STATION,
  llm: { provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1', pickerAgent: false, fallback: { enabled: false } },
} as never);

let prompts: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  if (!String(url instanceof Request ? url.url : url).includes('/chat/completions')) return new Response('', { status: 404 });
  prompts.push(String(init?.body ?? ''));
  return chatCompletionResponse({ id: 'fixture', message: { role: 'assistant', content: 'Καλησπέρα.' } });
}) as typeof fetch;

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

function startSession() {
  session.start({
    at: new Date().toISOString(),
    time: { period: 'night', vibe: 'late', mood: 'calm' },
    weather: null, festival: null, dominantMood: 'calm', date: {}, clock: {}, listeners: 1,
    activeShow: { id: SHOW, name: 'Harbour Nights', topic: 'night music', moods: ['calm'] },
  } as never);
}

const own = { personaId: HOST.id, personaName: HOST.name };
const ident = (text: string, meta: Record<string, unknown> = own) => session.appendTurn({ role: 'segment', kind: 'station-id', text, meta: meta as never });
const link = (text: string) => session.appendTurn({ role: 'segment', kind: 'link', text, meta: own as never });

// Oldest first, as they aired: each ident followed by the links of 20 minutes.
const IDENTS = [
  'Harbour Light Radio, η νύχτα συνεχίζεται.',
  'Όπου κι αν βρίσκεστε, εδώ Harbour Light Radio.',
  'Ένα δωμάτιο, μια κονσόλα, και το Harbour Light Radio.',
  'Harbour Light Radio, με την Ίρις, ως το πρωί.',
  'Ένα δωμάτιο, μία κονσόλα: Harbour Light Radio.',
  'Εδώ Harbour Light Radio, χαμηλά τα φώτα.',
];

test('the last idents\' short frames survive the links between them, newest first, one per frame', () => {
  startSession();
  IDENTS.forEach((text, i) => {
    ident(text);
    for (let j = 0; j < 5; j++) link(`Κομμάτι ${i}.${j} απόψε, από τους Dawn Choir.`);
  });
  const mixed = queue.getRecentOpeners();
  assert.deepEqual(mixed.filter(o => IDENTS.some(t => t.startsWith(o))), ['Εδώ Harbour Light Radio, χαμηλά'], 'the mixed list has lost every earlier ident to the links');
  assert.deepEqual(queue.getRecentKindOpeners('station-id'), [
    'Εδώ Harbour Light',
    'Ένα δωμάτιο, μία',
    'Harbour Light Radio,',
    'Όπου κι αν',
  ], 'three words; "μια"/"μία" and the second station-name opening are the same frame');
  assert.deepEqual(queue.getRecentKindOpeners('station-id', { n: 2 }), ['Εδώ Harbour Light', 'Ένα δωμάτιο, μία']);
});

test('operator idents are withheld, and a guest\'s ident counts by its words', () => {
  startSession();
  ident('Harbour Light Radio, still here.');
  ident('Από το λιμάνι, Harbour Light Radio.', { personaId: GUEST.id, personaName: GUEST.name });
  ident('Operator words read out verbatim.', { ...own, ...VERBATIM_META });
  assert.deepEqual(queue.getRecentKindOpeners('station-id'), ['Από το λιμάνι,', 'Harbour Light Radio,']);
  assert.ok(queue.getRecentOpeners().some(o => o.startsWith(`${GUEST.name}:`)), 'the general list is unchanged (attribution kept)');
});

test('a leading delivery cue is not part of the frame, so a cued ident repeating a frame is caught', () => {
  assert.equal(openerFrame('[warmly] Harbour Light Radio, still here.', 3), 'Harbour Light Radio,');
  assert.equal(openerFrame('"[softly] [laughs] Όπου κι αν βρίσκεστε', 3), 'Όπου κι αν');
  assert.equal(openerFrame('Harbour Light [short pause] Radio', 3), 'Harbour Light [short');
  startSession();
  ident('Harbour Light Radio, η νύχτα συνεχίζεται.');
  ident('[warmly] Harbour Light Radio, ως το πρωί.');
  assert.deepEqual(queue.getRecentKindOpeners('station-id'), ['Harbour Light Radio,']);
});

test('a withheld hourly check\'s stand-in line is not a frame', () => {
  const t = new Date().toISOString();
  assert.deepEqual(recentKindFrames([
    { t, kind: 'hourly-check', message: HOURLY_CHECK_STRIPPED, standIn: true },
    { t, kind: 'hourly-check', message: 'Μεσάνυχτα ακριβώς, καλή νύχτα.' },
  ], 'hourly-check'), ['Μεσάνυχτα ακριβώς, καλή']);
});

test('the ident prompt names the recent frames in their own section, with the station-name note', async () => {
  startSession();
  IDENTS.forEach(text => ident(text));
  prompts = [];
  // The runner passes nothing new: the prompt reads the session's frames.
  await generateStationId({ persona: HOST, context: {}, recentOpeners: ['Καλησπέρα σε όλους'] });
  const body = JSON.parse(prompts[0]);
  const user = body.messages.at(-1).content as string;
  assert.match(user, /Do not start your line with any of these openers \(vary the first words\): "Καλησπέρα σε όλους…"/, 'the general list stays');
  assert.ok(user.includes('Recent station IDs opened like this — start differently and don\'t reuse their frame: "Εδώ Harbour Light…", "Ένα δωμάτιο, μία…", "Harbour Light Radio,…", "Όπου κι αν…"'), user);
  assert.ok(user.includes(STATION_ID_OPENERS_NOTE));
});

test('the hourly time check gets the same section; no frames, no section, and other prompts are byte-identical', async () => {
  startSession();
  session.appendTurn({ role: 'segment', kind: 'hourly-check', text: 'Μεσάνυχτα ακριβώς, καλή συνέχεια.', meta: own as never });
  prompts = [];
  await generateHourlyTime({ persona: HOST, context: {} });
  assert.match(JSON.parse(prompts[0]).messages.at(-1).content, /Recent time checks opened like this — start differently and don't reuse their frame: "Μεσάνυχτα ακριβώς, καλή…"$/m);
  // The ident prompt reads only its own kind: the time check is not a frame there.
  prompts = [];
  await generateStationId({ persona: HOST, context: {} });
  assert.equal(JSON.parse(prompts[0]).messages.at(-1).content.includes('Recent station IDs'), false);
  const plain = decoratePrompt('Task.', { kind: 'no-angle', recap: null, recentOpeners: ['A b c'] });
  assert.equal(decoratePrompt('Task.', { kind: 'no-angle', recap: null, recentOpeners: ['A b c'], kindOpeners: { of: 'station-id', label: 'station IDs', openers: [] } }), plain);
  assert.equal(plain.includes('Recent '), false);
});

test('a writer with no queue behind it gets no frames, and the prompt is unchanged', async () => {
  startSession();
  IDENTS.forEach(text => ident(text));
  const withFrames = decoratePrompt('Task.', { kind: 'no-angle', kindOpeners: { of: 'station-id', label: 'station IDs' } });
  assert.match(withFrames, /Recent station IDs opened like this/);
  setKindOpenersSource(null);
  try {
    assert.equal(decoratePrompt('Task.', { kind: 'no-angle', kindOpeners: { of: 'station-id', label: 'station IDs' } }), decoratePrompt('Task.', { kind: 'no-angle' }));
    // The source's frames reach the prompt trimmed, non-empty and at most six.
    setKindOpenersSource(() => [' a b c ', '', '  ', 'd', 'e', 'f', 'g', 'h', 'i']);
    assert.deepEqual(kindOpenersFor('station-id'), ['a b c', 'd', 'e', 'f', 'g', 'h']);
    assert.ok(decoratePrompt('Task.', { kind: 'no-angle', kindOpeners: { of: 'station-id', label: 'station IDs' } })
      .endsWith('don\'t reuse their frame: "a b c…", "d…", "e…", "f…", "g…", "h…"'));
    setKindOpenersSource(() => { throw new Error('unreadable'); });
    assert.equal(decoratePrompt('Task.', { kind: 'no-angle', kindOpeners: { of: 'station-id', label: 'station IDs' } }), decoratePrompt('Task.', { kind: 'no-angle' }), 'an unreadable source fails open');
  } finally {
    setKindOpenersSource((kind) => queue.getRecentKindOpeners(kind));
  }
});
