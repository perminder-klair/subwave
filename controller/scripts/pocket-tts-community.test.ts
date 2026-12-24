// The opt-in community PocketTTS model (#2671): which model and language a slot
// speaks with, that both survive a save and a cold load, and that a line is
// never held for its download. Driven through the real dispatcher against a
// stubbed tts-heavy sidecar.
// Run: npm test -- pocket-tts-community

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-pocket-community-'));
process.env.STATE_DIR = root;
process.env.PIPER_OUT = join(root, 'voice');
process.env.TTS_HEAVY_URL = 'http://tts-heavy.test:8080';
process.env.POCKET_TTS_MULTILINGUAL = '1';
after(() => removeTempDir(root));

const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const COMMUNITY = 'community-multilingual';
const spoken: Array<Record<string, string>> = [];
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/health')) {
    return Response.json({ ok: true, engines: ['pocket-tts'], enabled: ['pocket-tts'], pocket_voice_cloning: false });
  }
  const body = JSON.parse(String(init?.body));
  spoken.push(body);
  await writeSilentWav(body.out, 200);
  return Response.json({ ok: true, path: body.out });
}) as typeof fetch;

// Every timer the speak path arms, so the budget of a line can be read.
const timers: number[] = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
  timers.push(ms ?? 0);
  return realSetTimeout(fn, ms, ...(rest as []));
}) as typeof setTimeout;
const realAbortTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms: number) => { timers.push(ms); return realAbortTimeout(ms); };

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { config } = await import('../src/config.js');
const { resolvePocketTtsSelection: resolve } = await import('../src/audio/pocket-tts-language.js');
const { localizedPreviewText } = await import('../src/audio/preview-text.js');
const { ttsVoiceSlotSchema, resolvePersonaVoiceSlot } = await import('../src/schemas/persona.js');
const { skillVoiceFor } = await import('../src/skills/_agent.js');
const pocketTts = await import('../src/audio/pocketTts.js');
const tts = await import('../src/audio/tts.js');
const update = settings.update as unknown as (patch: Record<string, unknown>) => Promise<unknown>;

for (let i = 0; i < 100 && !pocketTts.isAvailable(); i++) await new Promise(r => realSetTimeout(r, 20));
assert.equal(pocketTts.isAvailable(), true, 'the stubbed sidecar is up');

const slot = (extra: Record<string, unknown> = {}) => ({
  engine: 'pocket-tts', voice: 'alba', cloudProvider: 'openai', ...extra,
});
async function coldLoad() { setCache(null); await settings.load(); return settings.get(); }

test('the order: the nearest override, then the persona language in the model\'s own list, then English', () => {
  const community = { profile: COMMUNITY, lang: '' };
  assert.deepEqual(resolve([community], 'Hindi'), { profile: COMMUNITY, language: 'hindi' });
  assert.equal(resolve([community], 'French').language, 'english', 'not a language of this model');
  assert.equal(resolve([{ profile: 'official', lang: '' }], 'Hindi').language, 'english');
  assert.equal(resolve([{ profile: COMMUNITY, lang: 'tamil' }], 'Hindi').language, 'tamil');
});

test('a slot naming its model never borrows the station\'s language; one naming neither follows both', () => {
  const station = { profile: COMMUNITY, lang: 'english' };
  assert.deepEqual(resolve([{ profile: 'official', lang: '' }, station], 'French'), { profile: 'official', language: 'french' });
  assert.deepEqual(resolve([{ profile: 'official' }, station], 'French'), { profile: 'official', language: 'french' });
  assert.deepEqual(resolve([{}, { profile: COMMUNITY, lang: 'tamil' }], 'Hindi'), { profile: COMMUNITY, language: 'tamil' });
  assert.deepEqual(resolve([{ lang: 'french' }, { profile: COMMUNITY, lang: '' }], 'Hindi'), { profile: COMMUNITY, language: 'hindi' });
});

test('a persona and its rescue voice keep their model and language, and speak with them', async () => {
  const base = settings.get().personas[0];
  await update({ personas: [{
    ...base, id: 'p_pocket', name: 'Pocket', language: 'Tamil',
    tts: { ...base.tts, ...slot({ pocketTtsProfile: COMMUNITY, pocketTtsLang: 'tamil' }) },
    fallbackVoice: slot({ pocketTtsProfile: 'official', pocketTtsLang: '' }),
  }] });
  const persona = (await coldLoad()).personas[0];
  assert.deepEqual([persona.tts.pocketTtsProfile, persona.tts.pocketTtsLang], [COMMUNITY, 'tamil']);
  assert.deepEqual([persona.fallbackVoice.pocketTtsProfile, persona.fallbackVoice.pocketTtsLang], ['official', '']);
  spoken.length = 0;
  await tts.speak('வணக்கம்.', { kind: 'link', persona });
  assert.deepEqual([spoken[0].model_profile, spoken[0].model_language], [COMMUNITY, 'tamil']);
});

test('the fallback slot: a language alone saves on a community station, and an empty model clears the choice', async () => {
  await update({ tts: { pocketTts: { profile: COMMUNITY, lang: '' } } });
  await update({ tts: { fallback: { enabled: true, ...slot({ pocketTtsLang: 'hindi' }) } } });
  await update({ tts: { fallback: { enabled: true, ...slot({ pocketTtsProfile: COMMUNITY, pocketTtsLang: 'marathi' }) } } });
  let saved = (await coldLoad()).tts.fallback;
  assert.deepEqual([saved.pocketTtsProfile, saved.pocketTtsLang], [COMMUNITY, 'marathi']);
  await update({ tts: { fallback: { ...slot({ pocketTtsProfile: '', pocketTtsLang: '' }) } } });
  saved = (await coldLoad()).tts.fallback;
  assert.equal('pocketTtsProfile' in saved || 'pocketTtsLang' in saved, false);
  assert.equal(ttsVoiceSlotSchema('tts').safeParse(slot({ pocketTtsProfile: 'official', pocketTtsLang: 'hindi' })).success, false);
});

test('changing only the station model drops a language the new one cannot speak', async () => {
  await update({ tts: { pocketTts: { profile: COMMUNITY, lang: 'hindi' } } });
  await update({ tts: { pocketTts: { profile: 'official' } } });
  assert.equal(settings.get().tts.pocketTts.lang, '');
  await update({ tts: { pocketTts: { lang: 'english' } } });
  await update({ tts: { pocketTts: { profile: COMMUNITY } } });
  assert.equal((await coldLoad()).tts.pocketTts.lang, 'english', 'both models speak English');
  assert.equal(settings.get().tts.pocketTts.profile, COMMUNITY);
});

test('a slot on the station default ignores a PocketTTS model left over from before', () => {
  const resolved = resolvePersonaVoiceSlot(
    { ...slot({ pocketTtsProfile: COMMUNITY, pocketTtsLang: 'hindi' }), engine: 'inherit' },
    { defaultEngine: 'pocket-tts' },
  )!;
  assert.equal(resolved.pocketTtsProfile, undefined);
});

test('a skill voice speaks with the speaker\'s PocketTTS model, and with the station\'s otherwise', () => {
  const cap = { voice: { engine: 'pocket-tts', voice: 'lola', cloudProvider: 'openai' } };
  const on = (engine: string) => skillVoiceFor(cap, { tts: { ...slot({ pocketTtsProfile: COMMUNITY, pocketTtsLang: 'hindi' }), engine } }).persona.tts;
  assert.deepEqual([on('pocket-tts').voice, on('pocket-tts').pocketTtsProfile], ['lola', COMMUNITY]);
  assert.equal(on('kokoro').pocketTtsProfile, undefined);
});

test('a sample speaks the unsaved choice, in a sentence of its language', async () => {
  const sample = async (opts: Record<string, string>) => {
    spoken.length = 0;
    await tts.synthesizeSample({ engine: 'pocket-tts', voice: 'alba', ...opts });
    return spoken[0];
  };
  const marathi = await sample({ modelProfile: COMMUNITY, lang: 'marathi', language: 'English' });
  assert.deepEqual([marathi.model_profile, marathi.model_language], [COMMUNITY, 'marathi']);
  const words = (line: string) => line.replace(/^.*?(SUB\/WAVE|Subwave)/, '');
  assert.equal(words(marathi.text), words(localizedPreviewText('marathi')!));
  const official = await sample({ modelProfile: 'official', lang: '', language: 'Italian' });
  assert.deepEqual([official.model_profile, official.model_language], ['official', 'italian']);
  assert.equal((await sample({ language: 'Tamil' })).model_profile, COMMUNITY, 'nothing sent: the saved station model');
  for (const lang of [...settings.POCKET_TTS_LANGUAGES, ...settings.POCKET_TTS_COMMUNITY_LANGUAGES]) {
    assert.ok(localizedPreviewText(lang), `a sample sentence for ${lang}`);
  }
});

test('a community line gets the normal time limit, never longer', async () => {
  timers.length = 0;
  await tts.speak('नमस्ते.', { kind: 'link', persona: settings.get().personas[0] });
  assert.ok(timers.includes(config.ttsHeavy.requestTimeoutMs), 'the request limit was armed');
  assert.ok(Math.max(...timers) <= config.ttsHeavy.requestTimeoutMs, `a timer of ${Math.max(...timers)} ms`);
});

test('the worker agrees on the community languages and on nothing else', () => {
  const worker = readFileSync(new URL('./pocket_tts_runtime.py', import.meta.url), 'utf8');
  const tuple = /COMMUNITY_LANGUAGES = \(([^)]*)\)/.exec(worker)?.[1] ?? '';
  assert.deepEqual([...tuple.matchAll(/"(\w+)"/g)].map(m => m[1]), [...settings.POCKET_TTS_COMMUNITY_LANGUAGES]);
});
