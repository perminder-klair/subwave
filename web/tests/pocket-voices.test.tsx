// The PocketTTS voice picker (#2667): one grouping for the station settings and
// every voice slot, cloned voices always offered, and samples that audition the
// override on screen rather than the saved one.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TtsSection } from '../components/admin/settings/TtsSection';
import { settingsForm } from '../components/admin/settings/form-state';
import { correctionTestVoices } from '../components/admin/tts/correctionTestVoices';
import { firstPocketVoice, pocketVoiceChoices } from '../components/admin/tts/pocketVoices';

const TTS = {
  pocketTtsVoices: [
    { id: 'alba', label: 'Alba (F)' }, { id: 'paul', label: 'Paul (M)' },
    { id: 'lola', label: 'Lola (F)' }, { id: 'daan', label: 'Daan (M)' },
  ],
  pocketTtsLanguages: [
    { id: 'english', label: 'English' }, { id: 'spanish', label: 'Spanish' }, { id: 'dutch', label: 'Dutch' },
  ],
  pocketTtsVoiceLanguages: { alba: 'english', paul: 'english', lola: 'spanish', daan: 'dutch' },
  pocketTtsCustomVoices: ['host.wav'],
};
const ids = (c: ReturnType<typeof pocketVoiceChoices>) => c.groups.map(g => [g.label, g.voices.map(v => v.id)]);

test('a built-in voice filters its own language and still offers the cloned voices', () => {
  const c = pocketVoiceChoices(TTS, 'alba');
  assert.equal(c.language, 'english');
  assert.deepEqual(c.languages.map(l => l.label), ['English', 'Spanish', 'Dutch']);
  assert.deepEqual(ids(c), [['Built-in', ['alba', 'paul']], ['Custom (cloned)', ['host.wav']]]);
  assert.equal(firstPocketVoice(TTS, 'dutch'), 'daan');
  assert.equal(firstPocketVoice(TTS, 'klingon'), null);
});

test('a cloned voice claims no language, so every built-in stays reachable', () => {
  const c = pocketVoiceChoices(TTS, 'host.wav', { cloningUnavailable: true });
  assert.equal(c.language, '');
  assert.equal(c.isClone, true);
  assert.deepEqual(ids(c), [
    ['Built-in', ['alba', 'paul', 'lola', 'daan']],
    ['Custom (cloned), cloning unavailable', ['host.wav']],
  ]);
});

test('a voice that is gone is kept and flagged; an older controller gets one flat list', () => {
  assert.deepEqual(ids(pocketVoiceChoices(TTS, 'gone.wav')).at(-1), ['Unknown', ['gone.wav']]);
  const old = pocketVoiceChoices({ pocketTtsVoices: TTS.pocketTtsVoices }, 'alba');
  assert.deepEqual(old.languages, []);
  assert.equal(old.groups[0]?.voices.length, 4);
});

function renderStation(voice: string): string {
  const client = new QueryClient();
  const values = { tts: { defaultEngine: 'pocket-tts', pocketTts: { voice, lang: '' } } };
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TtsSection
          data={{ values, tts: { ...TTS, engines: ['piper', 'pocket-tts'], available: { 'pocket-tts': true, pocketTtsCloning: false } } }}
          form={settingsForm(values)}
          setForm={() => {}}
          busy={false}
          saveSettings={async () => true}
          adminFetch={async () => { throw new Error('rendering must not fetch'); }}
          refresh={async () => {}}
          fieldErrors={{}}
        />
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('the station settings warn when the chosen clone cannot play, and no longer deny a Dutch voice', () => {
  assert.match(renderStation('host.wav'), /cloning is unavailable/);
  const html = renderStation('daan');
  assert.doesNotMatch(html, /cloning is unavailable/);
  assert.match(html, /Daan \(M\)/);
  assert.doesNotMatch(html, /no Dutch voice/);
});

test('Test corrections never sends PocketTTS the Kokoro language', () => {
  const at = (defaultEngine: string) => correctionTestVoices({
    values: { tts: { defaultEngine, kokoro: { lang: 'en-gb' }, pocketTts: { voice: 'lola' } } },
  }).at(-1)!.preview;
  assert.equal(at('pocket-tts').lang, undefined);
  assert.equal(at('pocket-tts').voice, 'lola');
  assert.equal(at('kokoro').lang, 'en-gb');
});

// No DOM here to press "Play sample" in, so the wiring is read from source.
test('the fallback slot auditions the unsaved override, in the picker and the button', () => {
  const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'admin');
  const section = readFileSync(resolve(admin, 'settings', 'TtsSection.tsx'), 'utf8');
  const slot = /<EngineVoiceFields\s+value=\{form\.tts\.fallback\}[\s\S]*?engineHint/.exec(section)?.[0] ?? '';
  assert.match(slot, /previewPocketLang=\{form\.tts\.pocketTts\?\.lang \?\? ''\}/);
  const fields = readFileSync(resolve(admin, 'tts', 'EngineVoiceFields.tsx'), 'utf8');
  assert.match(fields, /<PocketVoiceFields[\s\S]*?lang: previewPocketLang/);
  assert.match(fields, /<VoicePreviewButton\s+engine=\{effective\.engine\}[\s\S]*?lang=\{effective\.engine === 'pocket-tts' \? previewPocketLang/);
});
