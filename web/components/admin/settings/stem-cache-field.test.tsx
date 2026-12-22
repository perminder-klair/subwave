// The one Stem cache switch (settings/StemCacheField.tsx). It turns on both
// styles' caches, so its words must say what that turns on for Legacy.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { STEM_CACHE_CONFIRM, StemCacheField } from './StemCacheField';

const render = ({ stemsEnabled, legacy, newStyle }: { stemsEnabled: boolean; legacy: boolean; newStyle: boolean }) =>
  renderToStaticMarkup(createElement(StemCacheField, {
    stemsEnabled, transitions: { stemsStyle: 'new-style', stemCache: legacy, cacheNewStyleStems: newStyle }, onChange: () => {},
  }));
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ')
  .replace(/&#x27;|&rsquo;/g, '\u2019').replace(/&ndash;/g, '\u2013');

test('the switch is shown only while stems are on, as the two it replaced were', () => {
  assert.equal(render({ stemsEnabled: false, legacy: false, newStyle: false }), '');
  assert.match(render({ stemsEnabled: true, legacy: false, newStyle: false }), /Stem cache/);
});

test('On says it turns on Legacy\u2019s whole-track cache and its backfill, never silently', () => {
  const text = words(render({ stemsEnabled: true, legacy: false, newStyle: false }));
  assert.match(text, /13\u201325 MB a track/);
  assert.match(text, /heavy analyzer image \(Demucs\)/);
  assert.match(text, /On also turns on Legacy\u2019s cache/);
  assert.match(text, /separate every track that has no stems yet/);
  assert.match(STEM_CACHE_CONFIRM.description, /Legacy keeps whole-track stems, 13\u201325 MB a track/);
  assert.match(STEM_CACHE_CONFIRM.description, /separate every track that has no stems yet/);
});

test('two stored values that differ are named, and neither tab is shown as chosen', () => {
  const html = render({ stemsEnabled: true, legacy: true, newStyle: false });
  assert.match(words(html), /Current settings are Legacy on and New Style off/);
  assert.doesNotMatch(html, /data-state="on"/);
});
