// Which PocketTTS model speaks a line (audio/pocket-tts-language.ts, #2667):
// the station override, then the speaking persona's language, then English, and
// never the voice. Driven through the real dispatcher against a stubbed
// tts-heavy sidecar, reading the `model_language` it is sent.
// Run: npm test -- pocket-tts-language

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-pocket-language-'));
process.env.STATE_DIR = root;
process.env.PIPER_OUT = join(root, 'voice');
process.env.TTS_HEAVY_URL = 'http://tts-heavy.test:8080';

const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const spoken: Array<{ voice: string; model_language: string }> = [];
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/health')) {
    return Response.json({ ok: true, engines: ['pocket-tts'], enabled: ['pocket-tts'], pocket_voice_cloning: false });
  }
  if (!url.endsWith('/speak')) throw new Error(`unexpected request: ${url}`);
  const body = JSON.parse(String(init?.body));
  spoken.push({ voice: body.voice, model_language: body.model_language });
  await writeSilentWav(body.out, 200);
  return Response.json({ ok: true, path: body.out });
}) as typeof fetch;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { resolvePocketTtsLanguage, pocketTtsOverride } = await import('../src/audio/pocket-tts-language.js');
const { localizedPreviewText } = await import('../src/audio/preview-text.js');
const pocketTts = await import('../src/audio/pocketTts.js');
const tts = await import('../src/audio/tts.js');

for (let i = 0; i < 100 && !pocketTts.isAvailable(); i++) await new Promise(r => setTimeout(r, 20));
assert.equal(pocketTts.isAvailable(), true, 'the stubbed sidecar is up');

const update = settings.update as unknown as (patch: Record<string, unknown>) => Promise<unknown>;
const template = settings.get().personas[0];
const persona = (voice: string, language: string) => ({
  ...template, id: 'p_pocket', name: 'Pocket', language,
  tts: { ...template.tts, engine: 'pocket-tts', voice },
});

async function modelFor(voice: string, language: string, kind = 'link'): Promise<string> {
  spoken.length = 0;
  await tts.speak('Back to the music.', { kind, persona: persona(voice, language) });
  assert.equal(spoken.length, 1);
  if (kind === 'link') assert.equal(spoken[0].voice, voice, 'the voice itself is untouched');
  return spoken[0].model_language;
}

test('the voice never picks the model: an upgraded station with no persona language stays English', async () => {
  for (const { id } of settings.POCKET_TTS_VOICES) assert.equal(await modelFor(id, ''), 'english', id);
  assert.equal(await modelFor('estelle', 'English'), 'english');
});

test('the persona language picks the model, whatever the voice', async () => {
  assert.equal(await modelFor('alba', 'French'), 'french');
  assert.equal(await modelFor('lola', 'Deutsch'), 'german');
});

test('a language PocketTTS cannot speak, or text it cannot place, is English', async () => {
  for (const language of ['Turkish', 'Klingon', 'English and French', 'whatever feels right']) {
    assert.equal(await modelFor('lola', language), 'english', language);
  }
});

test('a global kind has no persona language, so a jingle is English', async () => {
  await update({ tts: { defaultEngine: 'pocket-tts', pocketTts: { voice: 'lola' } } });
  assert.equal(await modelFor('estelle', 'French', 'jingle'), 'english');
});

test('the station override beats the persona language, and survives a cold load', async () => {
  await update({ tts: { pocketTts: { voice: 'lola', lang: 'italian' } } });
  setCache(null);
  await settings.load();
  const saved = settings.get().tts.pocketTts;
  assert.deepEqual({ voice: saved.voice, lang: saved.lang }, { voice: 'lola', lang: 'italian' });
  try {
    assert.equal(await modelFor('alba', 'French'), 'italian');

    const preview = async (lang?: string) => {
      spoken.length = 0;
      await tts.synthesizeSample({ engine: 'pocket-tts', voice: 'alba', language: 'French', lang });
      return spoken[0].model_language;
    };
    assert.equal(await preview('dutch'), 'dutch', 'an unsaved override is auditioned');
    assert.equal(await preview(''), 'french', 'an unsaved "Automatic" beats the saved override');
    assert.equal(await preview(), 'italian', 'nothing sent: the saved override');
    assert.equal(await preview('en-gb'), 'italian', "another engine's code never displaces it");
  } finally {
    await update({ tts: { pocketTts: { lang: '' } } });
  }
});

test('an unknown override is refused on save', async () => {
  await assert.rejects(update({ tts: { pocketTts: { lang: 'klingon' } } }), /tts\.pocketTts\.lang must be empty or one of/);
});

test('free text is placed by name, native name, code and phrase', () => {
  const cases: Array<[unknown, string]> = [
    ['Français', 'french'], ['fr-CA', 'french'], ['pt_BR', 'portuguese'], ['nl', 'dutch'],
    ['Brazilian Portuguese (carioca)', 'portuguese'], ['ESPAÑOL', 'spanish'], ['Italian, slangy', 'italian'],
    // Two-letter codes are words too, so they never match inside a phrase.
    ['keep it natural', 'english'], ['de', 'german'], [undefined, 'english'], [null, 'english'],
  ];
  for (const [text, want] of cases) assert.equal(resolvePocketTtsLanguage('', text), want, String(text));
  assert.equal(pocketTtsOverride('', 'french'), null);
});

test('the preview sentence is in the language of the model that reads it', () => {
  for (const [text, whole] of [['Brazilian Portuguese (carioca)', 'Portuguese'], ['fr-CA', 'French']]) {
    assert.ok(localizedPreviewText(whole));
    assert.equal(localizedPreviewText(text), localizedPreviewText(whole));
  }
});

test('the catalogue: 27 voices, each in a language the worker accepts', () => {
  const worker = readFileSync(new URL('./pocket_tts_runtime.py', import.meta.url), 'utf8');
  const tuple = /SUPPORTED_LANGUAGES = \(([^)]*)\)/.exec(worker)?.[1] ?? '';
  assert.deepEqual([...tuple.matchAll(/"(\w+)"/g)].map(m => m[1]), [...settings.POCKET_TTS_LANGUAGES]);
  const ids = settings.POCKET_TTS_VOICES.map(v => v.id);
  assert.equal(new Set(ids).size, 27);
  assert.deepEqual(Object.keys(settings.POCKET_TTS_VOICE_LANGUAGES), ids);
  const native = { estelle: 'french', juergen: 'german', giovanni: 'italian', lola: 'spanish', rafael: 'portuguese', daan: 'dutch' };
  for (const id of ids) {
    assert.equal(settings.POCKET_TTS_VOICE_LANGUAGES[id], (native as Record<string, string>)[id] ?? 'english', id);
  }
});
