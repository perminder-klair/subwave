// tts.cloud.compatSendLanguage: the "Send each DJ's language" switch, shown
// only for the openai-compatible provider, hydrated as off when absent, and
// saved as a strict boolean beside compatParams.

import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CompatLanguageField, TtsSection } from '../components/admin/settings/TtsSection';
import { settingsForm } from '../components/admin/settings/form-state';
import type { FormState } from '../components/admin/settings/shared';
import { compatCloudSaveFields } from '../components/admin/settings/cloudSavePayload';

function renderTts(cloud: Record<string, unknown>): string {
  const client = new QueryClient();
  try {
    const values = { tts: { defaultEngine: 'cloud', cloud: { enabled: true, ...cloud } } };
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TtsSection
          data={{ values, tts: { engines: ['piper', 'cloud'], available: { cloud: true } } }}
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

const COMPAT = { provider: 'openai-compatible', baseUrl: 'http://tts.local:8000/v1', model: 'chatterbox' };

test('the switch shows for openai-compatible, with its help text, and reflects the saved value', () => {
  for (const compatSendLanguage of [undefined, false, true]) {
    const html = renderTts({ ...COMPAT, ...(compatSendLanguage === undefined ? {} : { compatSendLanguage }) });
    assert.match(html, /id="tts-compat-language-label">Send each DJ’s language/);
    assert.match(html, /id="tts-compat-language-description"[^>]*>Adds the DJ’s on-air language as an ISO code/);
    assert.match(html, /A line mixing\s+languages sends none\./);
    assert.match(html, /Your own <code>language<\/code> request parameter,\s+if set, wins\./);
    const group = /<div[^>]*aria-labelledby="tts-compat-language-label"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    assert.ok(group, 'the control must have an accessible name');
    assert.match(group[1] || '', new RegExp(`aria-checked="true"[^>]*>${compatSendLanguage ? 'On' : 'Off'}<`));
  }
});

test('the switch is hidden for every other cloud provider', () => {
  for (const provider of ['openai', 'elevenlabs', 'fish-audio']) {
    const html = renderTts({ provider, model: 'm', voice: 'v', compatSendLanguage: true });
    assert.doesNotMatch(html, /tts-compat-language/, provider);
    assert.doesNotMatch(html, /Send each DJ’s language/, provider);
  }
});

test('the form hydrates the switch as off unless it is saved as true', () => {
  assert.equal(settingsForm({}).tts.cloud.compatSendLanguage, false);
  assert.equal(settingsForm({ tts: { cloud: {} } }).tts.cloud.compatSendLanguage, false);
  assert.equal(settingsForm({ tts: { cloud: { compatSendLanguage: 'yes' } } } as never).tts.cloud.compatSendLanguage, false);
  assert.equal(settingsForm({ tts: { cloud: { compatSendLanguage: true } } }).tts.cloud.compatSendLanguage, true);
});

test('the save payload carries a strict boolean beside the cleaned compatParams', () => {
  assert.deepEqual(
    compatCloudSaveFields({ compatParams: [{ key: ' seed ', value: ' 7 ' }, { key: '', value: '' }], compatSendLanguage: true }),
    { compatParams: [{ key: 'seed', value: '7' }], compatSendLanguage: true },
  );
  assert.deepEqual(compatCloudSaveFields({ compatParams: [] }), { compatParams: [], compatSendLanguage: false });
});

function findOnChange(node: ReactNode): ((v: string) => void) | null {
  if (!isValidElement(node)) return null;
  const props = (node as ReactElement<{ onChange?: (v: string) => void; children?: ReactNode }>).props;
  if (typeof props.onChange === 'function') return props.onChange;
  const kids = Array.isArray(props.children) ? props.children : [props.children];
  for (const kid of kids) {
    const found = findOnChange(kid as ReactNode);
    if (found) return found;
  }
  return null;
}

test('toggling writes tts.cloud.compatSendLanguage and nothing else', () => {
  const form = settingsForm({ tts: { cloud: COMPAT } });
  let next: FormState | null = null;
  const setForm = (u: FormState | ((f: FormState) => FormState)) => {
    next = typeof u === 'function' ? u(form) : u;
  };
  const onChange = findOnChange(CompatLanguageField({ form, setForm: setForm as never }));
  assert.ok(onChange, 'the switch must have an onChange');
  onChange('on');
  assert.equal(next!.tts.cloud.compatSendLanguage, true);
  assert.deepEqual({ ...next!.tts.cloud, compatSendLanguage: false }, form.tts.cloud);
  onChange('off');
  assert.equal(next!.tts.cloud.compatSendLanguage, false);
});
