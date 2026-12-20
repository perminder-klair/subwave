import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePocketTtsSelection } from '../src/settings/vocab.js';

test('a voice slot profile and language override the station PocketTTS selection', () => {
  assert.deepEqual(resolvePocketTtsSelection({
    profile: 'official',
    language: 'italian',
    voice: 'giovanni',
    stationProfile: 'community-multilingual',
    stationLanguage: 'hindi',
    stationVoice: 'alba',
  }), { profile: 'official', language: 'italian' });
});

test('an explicit natural language setting does not inherit a station forced language', () => {
  assert.deepEqual(resolvePocketTtsSelection({
    profile: 'official',
    language: '',
    voice: 'lola',
    stationProfile: 'official',
    stationLanguage: 'hindi',
    stationVoice: 'alba',
  }), { profile: 'official', language: 'spanish' });
});

test('a community slot defaults to English and can select its own supported language', () => {
  assert.deepEqual(resolvePocketTtsSelection({
    profile: 'community-multilingual', language: '', voice: 'alba',
    stationProfile: 'official', stationLanguage: 'italian', stationVoice: 'giovanni',
  }), { profile: 'community-multilingual', language: 'english' });
  assert.deepEqual(resolvePocketTtsSelection({
    profile: 'community-multilingual', language: 'marathi', voice: 'alba',
    stationProfile: 'official', stationLanguage: 'italian', stationVoice: 'giovanni',
  }), { profile: 'community-multilingual', language: 'marathi' });
});

test('a slot without overrides inherits the station PocketTTS settings', () => {
  assert.deepEqual(resolvePocketTtsSelection({
    voice: '',
    stationProfile: 'community-multilingual',
    stationLanguage: 'hindi',
    stationVoice: 'alba',
  }), { profile: 'community-multilingual', language: 'hindi' });
});
