import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EngineVoiceFields, type VoiceSlot } from './EngineVoiceFields';

function renderPocketSlot(profile: string) {
  const client = new QueryClient();
  try {
    const value: VoiceSlot = {
      engine: 'pocket-tts', voice: 'alba', cloudProvider: 'openai',
      pocketTtsProfile: profile,
      pocketTtsLang: profile === 'community-multilingual' ? 'marathi' : '',
    };
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <EngineVoiceFields
          value={value}
          onChange={() => {}}
          data={{
            tts: {
              pocketTtsVoices: [{ id: 'alba', label: 'Alba (F)' }],
              pocketTtsLanguages: [{ id: 'english', label: 'English' }, { id: 'italian', label: 'Italian' }],
              pocketTtsCommunityLanguages: [{ id: 'english', label: 'English' }, { id: 'marathi', label: 'Marathi' }],
              pocketTtsVoiceLanguages: { alba: 'english' },
              pocketTtsProfile: 'official',
              pocketTtsLang: 'hindi',
              pocketTtsMultilingualEnabled: true,
              available: { 'pocket-tts': true },
            },
          }}
          adminFetch={async () => { throw new Error('rendering must not fetch'); }}
          unavailableNote={() => null}
        />
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('PocketTTS slot controls use one model, output-language and voice layout', () => {
  for (const profile of ['official', 'community-multilingual']) {
    const html = renderPocketSlot(profile);
    assert.match(html, /aria-label="PocketTTS model"/);
    assert.match(html, /aria-label="PocketTTS language"|aria-label="PocketTTS model language override"/);
    assert.match(html, /aria-label="PocketTTS voice language"|PocketTTS voice/);
  }
  assert.match(renderPocketSlot('official'), /PocketTTS voice language/);
  assert.doesNotMatch(renderPocketSlot('community-multilingual'), /PocketTTS voice language/);
});
