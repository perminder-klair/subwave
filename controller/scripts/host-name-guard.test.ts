// A DJ never introduces another station presenter as the voice on air.
//
// Noticed on air (Greek-speaking personas, names invented here): the operator
// moved the live show "Friday Drive" from Dario X to Lambros Karidis mid-show.
// From then on every station ident by Lambros said "Radio Example με τον Τομ
// Πέλαγο" ("with Tom Pelagos", a third persona, the previous show's host),
// seven times, on two models. The ident prompt's "You said these things
// on-air recently" block still carried Dario X's greeting naming Tom Pelagos,
// and each wrong ident fed the next prompt as Lambros's own words. Two fixes, pinned here:
//
// (a) a mid-show host change is a prompt-memory boundary: the previous host's
//     lines leave every prompt (prompt-memory.ts heldByHostChange), and stay on
//     disk and in the booth;
// (b) a line naming a station persona who is not on the air, in any script,
//     never airs (util/host-name-policy.ts): the free-text writer regenerates
//     once (llm djText `speaker`), the speech gate drops what still names one
//     (queue.speakable, push, the pick link trim). Operator text is exempt.
//
// The only mocked component for the writer is the OpenAI-compatible HTTP
// boundary. Run: npm test -- host-name-guard

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { weekFor } from './test-utils/fixtures.js';

const root = createTempDir(join(tmpdir(), 'subwave-host-name-guard-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { hostNameVerdict, wrongHostNames, nameKey } = await import('../src/util/host-name-policy.js');
const { promptMemoryEntries } = await import('../src/broadcast/prompt-memory.js');
const { trimLinkToIntro } = await import('../src/broadcast/dj-agent/enqueue.js');
const { generateStationId, generateLink } = await import('../src/llm/internal/prompts/scripts.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');

const template = settings.get().personas[0];
const TOM = { ...template, id: 'p_tom', name: 'Tom Pelagos', language: 'Greek' };
const DARIO = { ...template, id: 'p_default0', name: 'Dario X', language: 'Greek' };
const LAMBROS = { ...template, id: 'p_2484d1', name: 'Lambros Karidis', language: 'Greek' };
const NOVA = { ...template, id: 'p_nova', name: 'Nova', language: 'English' };
const PROFESSOR = { ...template, id: 'p_prof', name: 'The Dead Professor', language: 'English' };
const COMPUTER = { ...template, id: 'p_mk', name: 'Main Computer MK-69', language: 'English' };
const UBER = { ...template, id: 'p_uber', name: 'Übermensch', language: 'German' };
const PERSONAS = [TOM, DARIO, LAMBROS, NOVA, PROFESSOR, COMPUTER, UBER];
const SHOW = 's_drive';
const AIRED = 'Radio Example με τον Τομ Πέλαγο.';

const policy = (text: string, speaker: { id: string; name: string }, extra: Record<string, unknown> = {}) =>
  hostNameVerdict(text, { personas: PERSONAS, speaker, onAir: [speaker.id], kind: 'station-id', ...extra });

// ── (b) the policy ───────────────────────────────────────────────────────────

test('the ident that aired is rejected: Lambros "with Tom Pelagos", in Greek', () => {
  const v = policy(AIRED, LAMBROS);
  assert.equal(v.action, 'drop');
  assert.deepEqual((v as any).named.map((n: any) => [n.personaId, n.said]), [['p_tom', 'Τομ Πέλαγο']]);
  assert.equal(policy(AIRED, LAMBROS, { retry: true }).action, 'regenerate', 'a writer gets its one retry');
  // Inflected and other scripts are the same name.
  assert.equal(policy('Απόψε η εκπομπή του Τομ Πέλαγου συνεχίζεται.', LAMBROS).action, 'drop');
  assert.equal(policy('Это Radio Example, с вами Том Пелагос.', LAMBROS).action, 'drop');
  assert.equal(policy('Radio Example with Tom Pelagos.', LAMBROS).action, 'drop');
  assert.equal(policy('Καλησπέρα από τον Καρίδη, στο λιμάνι.', DARIO).action, 'drop', 'an inflected surname');
  assert.equal(policy('Με τον Λάμπρο Καρίδη απόψε.', DARIO).action, 'drop', 'an inflected whole name');
  assert.equal(policy('Εδώ ο Ούμπερμενς, η νύχτα μας ανήκει.', NOVA).action, 'drop', 'Greek digraphs (ου, μπ)');
  assert.equal(nameKey('Πέλαγος'), nameKey('Pelagos'));
  assert.equal(nameKey('Λάμπρος'), nameKey('Lambros'));
});

test('the speaker naming themself, in Greek or in Latin, airs', () => {
  for (const line of [
    'Radio Example με τον Λάμπρο Καρίδη.',
    'Είμαι ο Λάμπρος Καρίδης, και συνεχίζουμε.',
    'Radio Example with Lambros Karidis.',
    'Ο Καρίδης εδώ, στο λιμάνι.',
  ]) assert.equal(policy(line, LAMBROS).action, 'keep', line);
  // By id, whatever the name the caller holds; and a surname the speaker
  // shares with another persona is the speaker's own.
  assert.equal(hostNameVerdict('Λάμπρος Καρίδης εδώ.', { personas: PERSONAS, speaker: { id: LAMBROS.id, name: 'Lambros' } }).action, 'keep');
  const MARIA = { id: 'p_maria', name: 'Maria Karidis' };
  assert.equal(hostNameVerdict('Ο Καρίδης εδώ, στο λιμάνι.', { personas: [...PERSONAS, MARIA], speaker: LAMBROS, onAir: [LAMBROS.id] }).action, 'keep');
});

test('an English persona introducing another persona as the voice is rejected', () => {
  assert.equal(policy('This is Nova Radio with Tom Pelagos, stay close.', NOVA).action, 'drop');
  assert.equal(policy("I'm Lambros Karidis and this is the late shift.", NOVA).action, 'drop');
  assert.equal(policy('You are listening to The Dead Professor on the night shift.', NOVA).action, 'drop');
  assert.equal(policy('Main Computer MK-69 here, keeping you company.', NOVA).action, 'drop');
  assert.equal(policy('Hier ist Übermensch, die Nacht gehört uns.', NOVA).action, 'drop');
  assert.equal(policy('And now, Pelagos here, with the late records.', NOVA).action, 'drop', 'a two-token name by its surname');
  assert.equal(policy('Radio Example with Pelagos tonight.', NOVA).action, 'drop', 'a surname after a lowercase word');
});

// A capital is the only sign of a name, so a lone matched word does not count
// where the capital proves nothing; a whole name, or a lone one in the middle
// of a sentence, still does (host-name-policy.ts header).
const STORM = { id: 'p_storm', name: 'Storm' };
const ECHO = { id: 'p_echo', name: 'Echo' };
const RIO = { id: 'p_rio', name: 'Rio' };
const HALE = { id: 'p_hale', name: 'Hale' };
const KORAL = { id: 'p_koral', name: 'DJ Koral Reef' };
const ORDINARY = [...PERSONAS, STORM, ECHO, RIO, HALE, KORAL];
const ordinary = (text: string, speaker: { id: string; name: string } = LAMBROS) =>
  hostNameVerdict(text, { personas: ORDINARY, speaker, onAir: [speaker.id], kind: 'link' });

test('a lone word that opens a sentence, or belongs to a longer name, is not a presenter', () => {
  for (const line of [
    'Alle zusammen jetzt, hier kommt mehr Musik.',
    'Storm clouds are rolling in over the city tonight.',
    'Bossa Nova classics for the evening.',
    'Rio de Janeiro calling, and the samba keeps going.',
    'Echo and the Bunnymen coming up after this.',
    'Halle Berry was in that video. Ali Farka Touré is next.',
    'Fine weather. Storm warnings are off for the weekend.',
    'Ein langer Tag; Nova Scotia ruft.',
  ]) assert.equal(ordinary(line).action, 'keep', line);
  assert.equal(nameKey('Hale'), 'ali', 'the seed persona Hale keys to three letters');
  assert.equal(ordinary('Radio Example with Hale tonight.').action, 'keep', 'a one-word name under four letters of key never matches');
  assert.equal(ordinary('Radio Example with Rio tonight.').action, 'keep');
});

test('a real wrong-host line is still caught beside the new exemptions', () => {
  for (const [line, said] of [
    ['Radio Example with Storm, all night long.', 'Storm'],
    ['Good evening, this is Radio Example with Nova.', 'Nova'],
    ['Hey Nova here, stay close.', 'Nova'],
    ['Stay with Echo for the late records.', 'Echo'],
    [AIRED, 'Τομ Πέλαγο'],
    ['Ο Καρίδης εδώ, στο λιμάνι.', 'Καρίδης'],
    ['Mr. Pelagos is in the studio tonight.', 'Pelagos'],
    ['Tom Pelagos here, with the late records.', 'Tom Pelagos'],
    // A title is no word of a name: DJ is stripped (its key is "ds"), so
    // "DJ Koral Reef" is a two-token name with a distinctive first name, and
    // "Lady" beside a lone name excuses nothing.
    ['Here with Koral, all night.', 'Koral'],
    ['Our guest Lady Nova returns.', 'Nova'],
  ] as const) {
    const speaker = said === 'Καρίδης' ? DARIO : LAMBROS;
    const v = ordinary(line, speaker);
    assert.ok(v.action === 'drop', line);
    assert.deepEqual(v.named.map(n => n.said), [said], line);
  }
});

test('the show handoff, the roster and the exchange cast may name the other host', () => {
  for (const kind of ['handoff', 'generateSignoff', 'generateHandoffGreeting']) {
    assert.equal(policy('Ευχαριστώ, Τομ Πέλαγο, για την εκπομπή σου.', LAMBROS, { kind }).action, 'keep', kind);
  }
  assert.equal(policy('Μαζί μου απόψε ο Τομ Πέλαγο.', LAMBROS, { onAir: [LAMBROS.id, TOM.id] }).action, 'keep', 'an on-air guest');
});

test('a name supplied for the line is that name: an artist "Pelagos" airs, "Tom Pelagos" still does not', () => {
  const names = ['Pelagos', 'Lancaster Nights'];
  assert.equal(policy('Και τώρα οι Pelagos με το Lancaster Nights.', LAMBROS, { names }).action, 'keep');
  assert.equal(policy('Και τώρα οι Πέλαγο, ζεστά και αργά.', LAMBROS, { names }).action, 'keep', 'transliterated too');
  assert.equal(policy(AIRED, LAMBROS, { names }).action, 'drop', 'only the words a supplied name holds are exempt');
});

test('scripts the tables cannot transliterate fail open', () => {
  assert.equal(policy('示例电台，和汤姆·佩拉戈斯一起。', LAMBROS).action, 'keep');
  assert.equal(policy('راديو المثال مع توم بيلاغوس', LAMBROS).action, 'keep');
  assert.equal(policy('エグザンプルラジオ、トム・ペラゴスと一緒に。', LAMBROS).action, 'keep');
  assert.equal(nameKey('東京'), null);
});

test('no false positive on ordinary Greek and English lines', () => {
  const greek = [
    'Αύριο θα έχει ήλιο, η αύρα του Νότου φτάνει ως το λιμάνι.',
    'Μετά τις οχτώ, το λιμάνι ζεσταίνεται σιγά-σιγά με ένα νυχτερινό ποτό στα χέρια.',
    'Στο λιμάνι, ο Νεκρός Καθηγητής του τζαζ βάζει το επόμενο κομμάτι.',
    'Τον Τόμο αυτόν τον διαβάσαμε όλοι, και τώρα μουσική.',
    'Το τρίτο μέρος της νύχτας, με ένα τραγούδι για τον Μάνο.',
    'Είμαστε εδώ, στην καρδιά της νύχτας, με το Radio Example.',
  ];
  const english = [
    'The professor of jazz is back, and the computer hums along in the main room.',
    'Tomorrow brings sun, so stay with us for the late records.',
    'A dead calm night, main street empty, the stars out over the bay.',
    'Superman never sounded this good on a Friday drive.',
    'Atom heart mother, and a long avenue of strings.',
    'In the novel the dead professor leaves a tape on the main computer mk-69 shelf.',
    'Next, Professor Longhair on the piano.',
    'Computer love, the way Kraftwerk meant it.',
  ];
  greek.push('Ένα γαλάζιο πέλαγος για το βράδυ.');
  for (const line of greek) assert.equal(policy(line, LAMBROS).action, 'keep', line);
  for (const line of english) assert.equal(policy(line, NOVA).action, 'keep', line);
  assert.deepEqual(wrongHostNames('', { personas: PERSONAS, speaker: NOVA }), []);
});

// ── (b) the gate ─────────────────────────────────────────────────────────────

type Seams = { _speak: (text: string) => Promise<string>; _airVoice: () => Promise<boolean> };
const seams = queue as unknown as Seams;
const realSpeak = seams._speak;
const realAirVoice = seams._airVoice;
let spoken: string[] = [];
const wav = join(root, 'host.wav');
await writeSilentWav(wav, 100);
const dropLogged = () => queue.djLog.filter((e: any) => /naming another presenter/.test(e.message));

function show(personaId: string, guests: string[] = []) {
  return { id: SHOW, name: 'Friday Drive', topic: 'driving music', personaId, energies: ['medium'], guestPersonaIds: guests };
}

await settings.update({
  personas: PERSONAS, activePersonaId: DARIO.id,
  shows: [show(LAMBROS.id)],
  schedule: weekFor(SHOW), scheduleOverride: null,
  station: 'Radio Example',
  tts: { enabled: true },
  llm: { provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1', pickerAgent: false, fallback: { enabled: false } },
} as never);

beforeEach(async () => {
  spoken = [];
  queue.djLog = [];
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.current = null;
  queue.history = [];
  seams._speak = async (text: string) => { spoken.push(text); return wav; };
  seams._airVoice = async () => true;
});

const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  seams._speak = realSpeak;
  seams._airVoice = realAirVoice;
  queue.senderBusy = false;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

test('announce drops the aired ident before TTS, under its own reason, and logs the words once', async () => {
  const out = await queue.announce(AIRED, 'station-id', { persona: LAMBROS as never });
  assert.equal(out.accepted, false);
  assert.equal(out.reason, 'wrong-host', 'its own reason, not a stand-in');
  assert.deepEqual(spoken, []);
  assert.equal(dropLogged().length, 1);
  assert.match(dropLogged()[0].message, /"Τομ Πέλαγο"/);
  await queue.announceAtNextTrack(AIRED, 'station-id', { persona: LAMBROS as never });
  assert.deepEqual(spoken, [], 'the deferred path too');
});

test('a clean line airs byte-identical, and a track artist sharing a name airs with it', async () => {
  const own = 'Radio Example με τον Λάμπρο Καρίδη.';
  assert.equal((await queue.announce(own, 'station-id', { persona: LAMBROS as never })).accepted, true);
  queue.current = { track: { id: 'a', title: 'Lancaster Nights', artist: 'Pelagos' } } as never;
  const artist = 'Ακούμε τους Πέλαγο, με το Lancaster Nights.';
  assert.equal((await queue.announce(artist, 'link', { persona: LAMBROS as never })).accepted, true);
  assert.deepEqual(spoken, [own, artist]);
  assert.equal(dropLogged().length, 0);
});

test('operator text is never judged', async () => {
  const out = await queue.announce('Με τον Τομ Πέλαγο, απόψε στις δέκα.', 'dj-say', { persona: LAMBROS as never, meta: { verbatim: true } as never });
  assert.equal(out.accepted, true);
  assert.equal(dropLogged().length, 0);
});

test('an exchange may name its own voices, and a rostered guest may be named', async () => {
  await queue.announceExchange([
    { persona: NOVA as never, text: 'Thanks, Tom Pelagos, great pick.' },
    { persona: TOM as never, text: 'Cheers, Nova, here is another.' },
  ], 'banter', { castNames: [NOVA.name, TOM.name] });
  assert.deepEqual(spoken, ['Thanks, Tom Pelagos, great pick.', 'Cheers, Nova, here is another.']);
  await settings.update({ shows: [show(LAMBROS.id, [TOM.id])] } as never);
  try {
    assert.equal((await queue.announce('Μαζί μου απόψε ο Τομ Πέλαγο.', 'station-id', { persona: LAMBROS as never })).accepted, true);
  } finally {
    await settings.update({ shows: [show(LAMBROS.id)] } as never);
  }
  assert.equal(dropLogged().length, 0);
});

test('the session\'s host counts as on the air while it leads the grid (a look-ahead roll)', async () => {
  session.start(context());
  const live = session.getSession()!;
  const was = live.persona;
  live.persona = { id: TOM.id, name: TOM.name };
  try {
    assert.equal((await queue.announce('Στη συνέχεια ο Τομ Πέλαγο.', 'station-id', { persona: LAMBROS as never })).accepted, true);
  } finally {
    live.persona = was;
  }
});

test('push() queues the track without the intro and says so; the pick link trim drops it too', async () => {
  const dropped: string[] = [];
  await queue.push({
    track: { id: 'pushed', title: 'Θάλασσα', artist: 'Some Band' } as never,
    introScript: 'Το Θάλασσα από τους Some Band, εδώ με τον Τομ Πέλαγο.',
    introPersona: LAMBROS as never,
    onIntroDropped: (reason) => { dropped.push(reason); },
  });
  const item = queue.upcoming.find(i => i.track.id === 'pushed')!;
  assert.ok(item, 'the track is still queued: music never stops for this');
  assert.equal(item.introScript, null);
  assert.deepEqual(dropped, ['wrong-host']);
  const song = { id: 'l', title: 'Porcelain', artist: 'Moby' };
  assert.equal(trimLinkToIntro('Το Porcelain του Moby, με τον Τομ Πέλαγο.', song, LAMBROS as never, queue as never), null);
  assert.equal(trimLinkToIntro('Το Porcelain του Moby, ζεστό και αργό.', song, LAMBROS as never, queue as never), 'Το Porcelain του Moby, ζεστό και αργό.');
});

// ── (b) the writer's one retry ───────────────────────────────────────────────

let replies: string[] = [];
let prompts: string[] = [];
// Only the writer's chat calls take a reply: the queue's own background
// requests (the pushed track's lookups) must not consume one.
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  if (!String(url instanceof Request ? url.url : url).includes('/chat/completions')) return new Response('', { status: 404 });
  prompts.push(String(init?.body ?? ''));
  const content = replies.shift() ?? 'Καλησπέρα.';
  return chatCompletionResponse({ id: 'fixture', message: { role: 'assistant', content } });
}) as typeof fetch;

test('an ident naming an off-air presenter is regenerated once, and the clean retry comes back', async () => {
  replies = [AIRED, 'Radio Example, με τον Λάμπρο.'];
  prompts = [];
  const line = await generateStationId({ persona: LAMBROS, context: {} });
  assert.equal(line, 'Radio Example, με τον Λάμπρο.');
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /PRESENTER: a draft of this line named/);
});

test('a retry that names one again is not retried, and the gate drops it unrecorded', async () => {
  replies = [AIRED, 'Radio Example, ο Τομ Πέλαγο εδώ.'];
  prompts = [];
  const line = await generateStationId({ persona: LAMBROS, context: {} });
  assert.equal(prompts.length, 2, 'at most one retry: the default model is a slow homelab server');
  const out = await queue.announce(line, 'station-id', { persona: LAMBROS as never });
  assert.equal(out.accepted, false);
  assert.deepEqual(spoken, []);
});

test('what the writer was handed never exempts a presenter: the recap that carried the previous host', async () => {
  // The aired case: the ident prompt's recap held the previous host's greeting,
  // so its words are among the names the writer was handed for the line.
  replies = [AIRED, AIRED];
  prompts = [];
  const line = await generateStationId({ persona: LAMBROS, context: {}, recap: 'Το σκυλάκι αυτό του Τομ Πέλαγο μας άφησε ωραία μουσική.' });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Τομ Πέλαγο μας άφησε/, 'the recap reached the writer');
  assert.equal(line, '', 'a retry that preserves the wrong presenter is rejected by the writer');
  const out = await queue.announce(line, 'station-id', { persona: LAMBROS as never });
  assert.equal(out.accepted, false);
  assert.equal(out.reason, undefined, 'there is no unsafe writer output for the queue to classify');
  assert.deepEqual(spoken, []);
});

test('a link naming its own track\'s artist, who shares a persona\'s name, costs one call and airs', async () => {
  // The track the link introduces is not on air or queued yet, so only its
  // credits (generateLink's suppliedNames) say "Nova" is the artist.
  const song = { id: 'nova-song', title: 'Luminous', artist: 'Nova', album: 'Night Swim' };
  const line = 'Ακούμε τους Nova με το Luminous, ζεστά και αργά.';
  replies = [line];
  prompts = [];
  const written = await generateLink({ persona: LAMBROS, current: song, context: {} });
  assert.equal(written, line);
  assert.equal(prompts.length, 1, 'no regeneration for the track\'s own artist');
  assert.equal(trimLinkToIntro(written, song, LAMBROS as never, queue as never), line, 'and the trim airs it');
  // Another track's link naming the persona is still regenerated once.
  replies = [line, 'Ακούμε το Porcelain, ζεστά και αργά.'];
  prompts = [];
  await generateLink({ persona: LAMBROS, current: { id: 'p', title: 'Porcelain', artist: 'Moby', album: 'Play' }, context: {} });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /PRESENTER: a draft of this line named \\"Nova\\"/, 'the request body is JSON, so its quotes are escaped');
});

test('a clean line costs one call and comes back unchanged', async () => {
  replies = ['This is the night shift, stay with us.'];
  prompts = [];
  assert.equal(await generateStationId({ persona: NOVA, context: {} }), 'This is the night shift, stay with us.');
  assert.equal(prompts.length, 1);
});

// ── (a) prompt memory after a mid-show host change ───────────────────────────

function context(at = new Date()) {
  return {
    at: at.toISOString(),
    time: { period: 'night', vibe: 'late', mood: 'calm' },
    weather: null, festival: null, dominantMood: 'calm', date: {}, clock: {}, listeners: 1,
    activeShow: { id: SHOW, name: 'Friday Drive', topic: 'driving music', moods: ['calm'] },
  } as any;
}

const GREETING = 'Το σκυλάκι αυτό του Τομ Πέλαγο μας άφησε ωραία μουσική.';
const DARIO_IDENT = 'Radio Example με τον Ντάριο.';
const UNATTRIBUTED = 'Ένα τραγούδι για τη Θάλασσα, απόψε.';
const LAMBROS_IDENT = 'Radio Example με τον Λάμπρο, βράδυ Παρασκευής.';

function recapAndWindow() {
  const recap = queue.getDjRecap({ limit: 20, withinMinutes: 60, maxChars: 400 }) || '';
  const window = session.windowMessages().map(m => m.content).join('\n');
  const openers = queue.getRecentOpeners(10).join('\n');
  return { recap, window, openers };
}

test('after a mid-show host change the previous host\'s lines leave every prompt, and stay in the session', async () => {
  await settings.update({ shows: [show(DARIO.id)] } as never);
  session.start(context());
  // The agent window opens on the user's side; a pick ask is that turn.
  session.appendTurn({ role: 'event', kind: 'pick', text: 'Pick the next track.' });
  session.appendTurn({ role: 'segment', kind: 'link', text: GREETING, meta: { personaId: DARIO.id, personaName: DARIO.name } });
  session.appendTurn({ role: 'segment', kind: 'station-id', text: DARIO_IDENT, meta: { personaId: DARIO.id, personaName: DARIO.name } });
  session.appendTurn({ role: 'segment', kind: 'link', text: UNATTRIBUTED });
  await settings.update({ shows: [show(LAMBROS.id)] } as never);
  assert.equal(session.getSession()?.persona?.id, LAMBROS.id, 'the session refreshed its host');
  session.appendTurn({ role: 'segment', kind: 'station-id', text: LAMBROS_IDENT, meta: { personaId: LAMBROS.id, personaName: LAMBROS.name } });

  const { recap, window, openers } = recapAndWindow();
  assert.ok(recap.includes(LAMBROS_IDENT.slice(0, 30)), 'the new host\'s own line stays');
  assert.ok(window.includes(LAMBROS_IDENT));
  for (const text of [recap, window, openers]) {
    assert.ok(!text.includes('Πέλαγο'), 'the previous host\'s greeting is gone');
    assert.ok(!text.includes('Ντάριο'), 'every line credited to the previous host');
  }
  assert.ok(recap.includes('Θάλασσα'), 'an unattributed line stays: nothing says whose it was');
  const messages = session.getSession()!.messages.map(m => m.text);
  assert.ok(messages.includes(GREETING) && messages.includes(DARIO_IDENT), 'the turns stay in the session (booth, GET /session)');
});

test('with no host change the session\'s memory is unchanged', async () => {
  await settings.update({ shows: [show(DARIO.id)] } as never);
  session.start(context());
  // The agent window opens on the user's side; a pick ask is that turn.
  session.appendTurn({ role: 'event', kind: 'pick', text: 'Pick the next track.' });
  session.appendTurn({ role: 'segment', kind: 'link', text: GREETING, meta: { personaId: DARIO.id, personaName: DARIO.name } });
  session.appendTurn({ role: 'segment', kind: 'station-id', text: DARIO_IDENT });
  const { recap, window } = recapAndWindow();
  assert.ok(recap.includes('Πέλαγο') && recap.includes('Ντάριο'));
  assert.ok(window.includes(GREETING) && window.includes(DARIO_IDENT));
});

test('A -> B -> A keeps A\'s first lines and withholds B\'s; a legacy change turn counts too', () => {
  const t = (i: number) => new Date(Date.now() - (60 - i) * 1000).toISOString();
  const seg = (i: number, text: string, personaId?: string) => ({ t: t(i), role: 'segment', kind: 'link', text, meta: personaId ? { personaId } : {} });
  const change = (i: number, meta: Record<string, unknown> = { hostChange: true }) => ({ t: t(i), role: 'event', kind: 'scenario', text: meta.hostChange ? 'Host change.' : 'Host changed from A to B while the show continues.', meta });
  const turns = [seg(1, 'a first', 'p_a'), change(2), seg(3, 'b line', 'p_b'), change(4), seg(5, 'a again', 'p_a'), seg(6, 'guest after', 'p_g')];
  assert.deepEqual(promptMemoryEntries(turns, 'p_a').map(e => e.message), ['another host: guest after', 'a again', 'a first'],
    'a guest heard after the change keeps its attributed place');
  const legacy = [seg(1, 'b before', 'p_b'), seg(2, 'nobody credited'), change(3, {}), seg(4, 'a after', 'p_a')];
  assert.deepEqual(promptMemoryEntries(legacy, 'p_a').map(e => e.message), ['a after', 'nobody credited']);
  const none = [seg(1, 'b guest', 'p_b'), seg(2, 'a own', 'p_a')];
  assert.deepEqual(promptMemoryEntries(none, 'p_a').map(e => e.message), ['a own', 'another host: b guest']);
});


// ── the next presenter is on the air exactly when the line's prompt offered them

// Seen on air on 28 Nov 2026 (station clock UTC+2): at 11:38:23 a link by the
// outgoing host said "coming up next with" the host of the 12:00 show, was
// regenerated, and dropped; at 17:34:33 the 12:00 host's own link named the
// host of the 18:00 show, same fate. A pick link is written from the context of
// the moment its track airs (`showAt`), and that context already carried the
// final-quarter-hour nod; the guard judged it against the live clock, 22 and 26
// minutes out. Now the prompt's own nod is what the guard accepts.
const { mock } = await import('node:test');
const { previewedShowHandover } = await import('../src/context.js');

const NOON = 's_noon';
const EVENING = 's_evening';

async function nodGrid() {
  const week: Record<number, string[]> = {};
  // Every day: the drive show until 12:00, Tom 12:00–18:00, Dario after.
  for (let day = 0; day < 7; day++) week[day] = Array.from({ length: 24 }, (_, h) => (h < 12 ? SHOW : h < 18 ? NOON : EVENING));
  await settings.update({
    timezone: 'Europe/Athens',
    shows: [
      show(LAMBROS.id),
      { id: NOON, name: 'Noon Tide', topic: 'midday music', personaId: TOM.id, energies: ['medium'], guestPersonaIds: [] },
      { id: EVENING, name: 'Evening Swell', topic: 'evening music', personaId: DARIO.id, energies: ['medium'], guestPersonaIds: [] },
    ],
    schedule: week,
    djBehaviour: { previewNextShow: true },
  } as never);
}

async function atStationTime(iso: string, speaker: { id: string; name: string }, run: () => Promise<void>) {
  await nodGrid();
  mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
  const live = session.getSession();
  const was = live?.persona;
  if (live) live.persona = { id: speaker.id, name: speaker.name };
  try {
    await run();
  } finally {
    if (live) live.persona = was as never;
    mock.timers.reset();
    await settings.update({ timezone: '', shows: [show(LAMBROS.id)], schedule: weekFor(SHOW) } as never);
  }
}

const SONG = { id: 'nod', title: 'Porcelain', artist: 'Moby', album: 'Play' };
const PREVIOUS = { id: 'prev', title: 'Teardrop', artist: 'Massive Attack' };

async function offeredNodCase(iso: string, showAtIso: string, speaker: { id: string; name: string }, next: { id: string; name: string }, line: string) {
  await atStationTime(iso, speaker, async () => {
    const showAt = new Date(showAtIso);
    const handover = previewedShowHandover(showAt);
    assert.equal(handover?.nextShow?.presenter, next.name, 'the look-ahead context offers the next presenter');
    assert.equal(previewedShowHandover(), null, 'while the live clock is still outside the final quarter hour');

    // The writer: the prompt named that presenter, so the reply costs one call.
    replies = [line];
    prompts = [];
    const written = await generateLink({ persona: speaker, previous: PREVIOUS, current: SONG, context: { activeShow: { name: 'Current' }, showHandover: handover } });
    assert.equal(written, line);
    assert.equal(prompts.length, 1, 'no regeneration for a presenter the prompt offered');
    assert.match(prompts[0], new RegExp(`Following show: ${next.name} presents`));

    // The pick-link trim, push() and the render's clean, for the same moment.
    assert.equal(trimLinkToIntro(line, SONG, speaker as never, queue as never, handover), line);
    await queue.push({ track: { ...SONG } as never, introScript: line, introPersona: speaker as never, introKind: 'link', aiPicked: true, selectionShowAt: showAt });
    const item = queue.upcoming.find(i => i.track.id === SONG.id)!;
    assert.equal(item.introScript, line, 'push() keeps the link');
    queue.cleanUnrenderedIntro(item);
    assert.equal(item.introScript, line, 'and so does the render');
    assert.equal(dropLogged().length, 0);

    // A presenter the prompt did NOT offer is still caught, at the same moment.
    const offAir = `Το ${SONG.title} του ${SONG.artist}, εδώ με τη Nova.`;
    assert.equal(trimLinkToIntro(offAir, SONG, speaker as never, queue as never, handover), null);
    // And a prompt that offered nobody (live clock, or the preview off) does not
    // get the next presenter either.
    assert.equal(trimLinkToIntro(line, SONG, speaker as never, queue as never, null), null);
    assert.equal(trimLinkToIntro(line, SONG, speaker as never, queue as never), null, 'the live nod is empty 22+ minutes out');
  });
}

test('a link written from the look-ahead nod naming the next host airs: 11:38:23, 22 minutes before the 12:00 show', async () => {
  await offeredNodCase('2026-11-28T09:38:23.000Z', '2026-11-28T09:47:30.000Z', LAMBROS, TOM,
    'Το Porcelain του Moby, και σε λίγο έρχεται ο Τομ Πέλαγο με το Noon Tide.');
});

test('the 12:00 host naming the 18:00 host from their link\'s nod airs: 17:34:33, 26 minutes out', async () => {
  await offeredNodCase('2026-11-28T15:34:33.000Z', '2026-11-28T15:46:10.000Z', TOM, DARIO,
    'Το Porcelain του Moby. Μετά, ο Ντάριο σας κρατά συντροφιά στο Evening Swell.');
});

test('the operator\'s preview switch is the same source: off, the next host is judged even inside the window', async () => {
  await atStationTime('2026-11-28T09:50:00.000Z', LAMBROS, async () => {
    const line = 'Το Porcelain του Moby, και σε λίγο ο Τομ Πέλαγο.';
    assert.equal(trimLinkToIntro(line, SONG, LAMBROS as never, queue as never), line, 'live nod inside the final quarter hour');
    await settings.update({ djBehaviour: { previewNextShow: false } } as never);
    assert.equal(previewedShowHandover(), null);
    assert.equal(trimLinkToIntro(line, SONG, LAMBROS as never, queue as never), null);
  });
});
