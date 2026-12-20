import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TtsSection } from '../components/admin/settings/TtsSection';
import { settingsForm } from '../components/admin/settings/form-state';

function renderProfile(profile: string) {
  const client = new QueryClient();
  const values = { tts: { defaultEngine: 'pocket-tts', pocketTts: { profile: 'official', voice: 'alba', lang: '' } } };
  const form = settingsForm(values);
  form.tts.pocketTts = { profile, voice: 'alba', lang: profile === 'official' ? '' : 'hindi' };
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TtsSection
          data={{ values, tts: {
            engines: ['piper', 'pocket-tts'], available: { 'pocket-tts': true },
            pocketTtsMultilingualEnabled: true,
            pocketTtsVoices: [{ id: 'alba', label: 'Alba (F)' }],
            pocketTtsVoiceLanguages: { alba: 'english' },
            pocketTtsLanguages: [{ id: 'english', label: 'English' }],
            pocketTtsCommunityLanguages: [{ id: 'english', label: 'English' }, { id: 'hindi', label: 'Hindi' }],
          } }}
          form={form} setForm={() => {}} busy={false}
          saveSettings={async () => true}
          adminFetch={async () => { throw new Error('rendering must not fetch'); }}
          refresh={async () => {}} fieldErrors={{}}
        />
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('community selection shows one language control before voice even before saving', () => {
  const html = renderProfile('community-multilingual');
  const language = html.indexOf('aria-label="PocketTTS language"');
  const voice = html.indexOf('aria-label="PocketTTS voice"');
  assert.ok(language >= 0 && voice > language);
  assert.equal(html.match(/aria-label="PocketTTS language"/g)?.length, 1);
  assert.doesNotMatch(html, /Play sample language|PocketTTS voice language|Default engine now|saved, running config/);
  assert.doesNotMatch(html, /Play sample uses this language/);
  assert.doesNotMatch(html, /community checkpoint downloads once|Punjabi, Bengali, Gujarati and Odia are not supported/);
  assert.match(html, /class="field mt-3 w-full"/);
  assert.match(html, /import a ~5-second clip on the Voices page/);
});

test('official selection retains its voice language and model override controls', () => {
  const html = renderProfile('official');
  assert.match(html, /aria-label="PocketTTS voice language"/);
  assert.match(html, /aria-label="PocketTTS model language override"/);
  assert.doesNotMatch(html, /aria-label="PocketTTS language"|Default engine now/);
  assert.match(html, /class="field mt-3 w-full"/);
});
