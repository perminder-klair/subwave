// Settings → Music source shows the Source tab inside Settings: the section
// used to redirect to /admin/music, which dropped Settings' own section list. Pinned: it renders the source picker
// and a link to the diagnostics in place, with the Settings page's query
// client and no redirect.
// Run: npm test -- music-source-section

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MusicSourceSection } from './MusicSourceSection';

test('the section renders the Source tab in place, with the diagnostics a link away', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const adminFetch = async () => new Response('{}', { status: 200 });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MusicSourceSection, { adminFetch, enabled: false })));
  assert.match(html, /data-card="music-source-page"/);
  assert.match(html, /href="\/admin\/music\?tab=channels"/);
  assert.doesNotMatch(html, /Opening/, 'no forwarding placeholder');
});

test('the section never navigates away from Settings', () => {
  const src = readFileSync(join(__dirname, 'MusicSourceSection.tsx'), 'utf8');
  assert.doesNotMatch(src, /useRouter|router\.replace|redirect\(/);
});
