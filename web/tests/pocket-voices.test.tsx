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
import { EngineVoiceFields } from '../components/admin/tts/EngineVoiceFields';
import { firstPocketVoice, pocketPreview, pocketVoiceChoices, POCKET_COMMUNITY } from '../components/admin/tts/pocketVoices';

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

function renderStation(voice: string, installed = true): string {
  const client = new QueryClient();
  const values = { tts: { defaultEngine: 'pocket-tts', pocketTts: { voice, lang: '' } } };
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TtsSection
          data={{ values, tts: { ...TTS, engines: ['piper', 'pocket-tts'], available: { 'pocket-tts': installed, pocketTtsCloning: false } } }}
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

test('a slot following the station auditions its unsaved model; its own model stands alone', () => {
  const station = { pocketTtsProfile: POCKET_COMMUNITY, pocketTtsLang: 'hindi' };
  assert.deepEqual(pocketPreview({}, station), { modelProfile: POCKET_COMMUNITY, lang: 'hindi' });
  assert.deepEqual(pocketPreview({ pocketTtsProfile: 'official', pocketTtsLang: '' }, station), { modelProfile: 'official', lang: '' });
  assert.deepEqual(pocketPreview({}), { lang: undefined }, 'no unsaved station choice: the server uses the saved one');
});

test('Test corrections speaks in the persona\'s own PocketTTS model', () => {
  const persona = (extra: object) => ({ id: 'p', name: 'P', tts: { engine: 'pocket-tts', voice: 'alba', ...extra } });
  const at = (extra: object) => correctionTestVoices({ values: { tts: {}, personas: [persona(extra)] } })[0]!.preview;
  const own = at({ pocketTtsProfile: POCKET_COMMUNITY, pocketTtsLang: 'tamil' });
  assert.deepEqual([own.modelProfile, own.lang], [POCKET_COMMUNITY, 'tamil']);
  assert.equal(at({}).modelProfile, undefined);
  const panel = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'admin', 'MoodsPanel.tsx'), 'utf8');
  assert.match(panel, /modelProfile=\{testVoice\.preview\.modelProfile\}/, 'and the page sends it');
});

const GATED = { ...TTS, pocketTtsGatedSourceVoices: ['lola', 'daan'] };
test('the gated voices are marked on the community model without a token, and only there', () => {
  const marked = (o: object) => pocketVoiceChoices(GATED, 'lola', o).groups[0]!.voices.filter(v => v.hint).map(v => v.id);
  const c = pocketVoiceChoices(GATED, 'lola', { community: true, cloningUnavailable: true });
  assert.deepEqual(marked({ community: true, cloningUnavailable: true }), ['lola', 'daan']);
  assert.equal(c.needsToken, true);
  assert.equal(c.groups[0]!.voices.length, 4, 'no language group on this model');
  assert.equal(c.groups[1]!.label, 'Custom (cloned)', 'it clones without a token');
  assert.deepEqual(marked({ cloningUnavailable: true }), []);
  assert.deepEqual(marked({ community: true }), []);
});

function renderSlot(slot: object, props: object = {}): string {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <EngineVoiceFields
          value={{ engine: 'pocket-tts', voice: 'lola', cloudProvider: 'openai', ...slot }}
          onChange={() => {}}
          data={{ tts: { ...GATED, pocketTtsMultilingualEnabled: true, available: { 'pocket-tts': true, pocketTtsCloning: false } } }}
          adminFetch={async () => { throw new Error('rendering must not fetch'); }}
          unavailableNote={() => null}
          {...props}
        />
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('a slot offers its own model, and a language only once it has one', () => {
  const following = renderSlot({});
  assert.match(following, /aria-label="PocketTTS model"/);
  assert.doesNotMatch(following, /model language override|sample language/, 'a language alone would be saved without its model');
  const community = renderSlot({ pocketTtsProfile: POCKET_COMMUNITY, pocketTtsLang: '' });
  assert.match(community, /aria-label="PocketTTS sample language"/);
  assert.match(community, /won’t play on the community model/);
  assert.match(renderSlot({ pocketTtsProfile: 'official', pocketTtsLang: '' }), /aria-label="PocketTTS model language override"/);
});

test('a skill voice shows no model controls, which it could not keep', () => {
  assert.doesNotMatch(renderSlot({}, { pocketModel: false }), /aria-label="PocketTTS model"/);
  const modal = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'admin', 'skills', 'SkillEditModal.tsx'), 'utf8');
  assert.match(modal, /<EngineVoiceFields[\s\S]*?pocketModel=\{false\}/);
});

test('the station settings keep saying what is live, and that it is missing, on PocketTTS too', () => {
  assert.match(renderStation('alba'), /Default engine now/);
  assert.match(renderStation('alba', false), /isn’t installed in this build/);
});

// No DOM here to press "Play sample" in, so the wiring is read from source.
test('the fallback slot auditions the unsaved station choice, in the picker and the button', () => {
  const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'admin');
  const section = readFileSync(resolve(admin, 'settings', 'TtsSection.tsx'), 'utf8');
  const slot = /<EngineVoiceFields\s+value=\{form\.tts\.fallback\}[\s\S]*?engineHint/.exec(section)?.[0] ?? '';
  assert.match(slot, /pocketStation=\{pocketStation\}/);
  const fields = readFileSync(resolve(admin, 'tts', 'EngineVoiceFields.tsx'), 'utf8');
  assert.match(fields, /<PocketVoiceFields[\s\S]*?station=\{pocketStation \?\?[\s\S]*?stationUnsaved=\{!!pocketStation\}/);
  assert.match(fields, /<VoicePreviewButton\s+engine=\{effective\.engine\}[\s\S]*?pocketPreview\(/);
});
