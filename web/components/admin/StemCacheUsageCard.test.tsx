import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import StemCacheUsageCard from './StemCacheUsageCard';
import { GB } from './settings/stem-budget';

test('cache usage shows both style totals and scales the bars against the saved budget', () => {
  const html = renderToStaticMarkup(createElement(StemCacheUsageCard, { response: {
    budgetBytes: 8 * GB,
    usage: { bytes: 4 * GB, dirs: 12, estTrackBytes: GB, pickWindowBytes: GB, pickWindowDirs: 3 },
  } }));
  assert.match(html, /4\.0 GB used/);
  assert.match(html, /8\.0 GB budget/);
  assert.match(html, /3\.0 GB · 9 track caches/);
  assert.match(html, /1\.0 GB · 3 stem windows/);
  assert.match(html, /width="37\.5%/);
  assert.match(html, /width="12\.5%/);
});
