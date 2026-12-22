// The Stem cache switch (settings/StemCacheField.tsx). One control, but it
// reads and writes only the cache of the stem style the form would save as in
// use: Legacy's `audio.stemCache` or New Style's `cacheNewStyleStems`, never
// the other style's stored value.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { STEM_CACHE_CONFIRM, StemCacheField, stemCacheShown, stemCacheWrite, type StemCacheFields } from './StemCacheField';

const fields = (stemsStyle: StemCacheFields['stemsStyle'], stemCache: boolean, cacheNewStyleStems: boolean): StemCacheFields =>
  ({ stemsStyle, stemCache, cacheNewStyleStems });
const render = (transitions: StemCacheFields, stemsEnabled = true) =>
  renderToStaticMarkup(createElement(StemCacheField, { stemsEnabled, transitions, onChange: () => {} }));
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ')
  .replace(/&#x27;|&rsquo;/g, '\u2019').replace(/&ndash;/g, '\u2013');
// The tab the switch shows as chosen: 'on', 'off' or null.
const chosen = (html: string) => html.match(/data-state="on"[^>]*>(On|Off)</)?.[1]?.toLowerCase() ?? null;

test('the switch is shown only while stems are on, as the two it replaced were', () => {
  assert.equal(render(fields('new-style', false, false), false), '');
  assert.match(render(fields('new-style', false, false)), /Stem cache/);
});

test('New Style: On turns on its own cache and leaves Legacy\u2019s stored value alone', () => {
  assert.deepEqual(stemCacheWrite(fields('new-style', false, false), true), fields('new-style', false, true));
  assert.deepEqual(stemCacheWrite(fields('new-style', true, false), true), fields('new-style', true, true));
});

test('New Style: Off turns off its own cache and leaves Legacy\u2019s stored value alone', () => {
  assert.deepEqual(stemCacheWrite(fields('new-style', true, true), false), fields('new-style', true, false));
  assert.deepEqual(stemCacheWrite(fields('new-style', false, true), false), fields('new-style', false, false));
});

test('Legacy: On turns on its own cache and leaves New Style\u2019s stored value alone', () => {
  assert.deepEqual(stemCacheWrite(fields('legacy', false, false), true), fields('legacy', true, false));
  assert.deepEqual(stemCacheWrite(fields('legacy', false, true), true), fields('legacy', true, true));
});

test('Legacy: Off turns off its own cache and leaves New Style\u2019s stored value alone', () => {
  assert.deepEqual(stemCacheWrite(fields('legacy', true, true), false), fields('legacy', false, true));
  assert.deepEqual(stemCacheWrite(fields('legacy', true, false), false), fields('legacy', false, false));
});

test('the switch shows the stored value of the style in use, an unsaved change of style included', () => {
  // Legacy on, New Style off: each style reads its own.
  assert.equal(stemCacheShown(fields('new-style', true, false)), false);
  assert.equal(stemCacheShown(fields('legacy', true, false)), true);
  // The form's style is what a save would leave in use, so a style picked but
  // not saved yet already shows that style's own value.
  assert.equal(chosen(render(fields('new-style', true, false))), 'off');
  assert.equal(chosen(render(fields('legacy', true, false))), 'on');
});

test('the words name the style, keep the disk and Demucs notes, and warn of Legacy\u2019s separation only for Legacy', () => {
  const newStyle = words(render(fields('new-style', false, false)));
  const legacy = words(render(fields('legacy', false, false)));
  assert.match(newStyle, /Stem cache · New Style/);
  assert.match(legacy, /Stem cache · Legacy/);
  for (const text of [newStyle, legacy]) {
    assert.match(text, /heavy analyzer image \(Demucs\)/);
    assert.doesNotMatch(text, /both styles|One switch/);
  }
  assert.match(legacy, /13\u201325 MB a track/);
  assert.match(legacy, /separate every track that has no stems yet/);
  assert.doesNotMatch(newStyle, /separate every track that has no stems yet/);
  assert.match(newStyle, /works with the cache off/);
});

test('the confirmation names the style and warns of Legacy\u2019s separation only for Legacy', () => {
  assert.match(STEM_CACHE_CONFIRM['legacy'].title, /Legacy/);
  assert.match(STEM_CACHE_CONFIRM['new-style'].title, /New Style/);
  assert.match(STEM_CACHE_CONFIRM['legacy'].description, /13\u201325 MB a track/);
  assert.match(STEM_CACHE_CONFIRM['legacy'].description, /separate every track that has no stems yet/);
  assert.doesNotMatch(STEM_CACHE_CONFIRM['new-style'].description, /separate every track/);
  for (const style of ['legacy', 'new-style'] as const) {
    assert.doesNotMatch(STEM_CACHE_CONFIRM[style].description, /both styles|One switch/);
  }
});
