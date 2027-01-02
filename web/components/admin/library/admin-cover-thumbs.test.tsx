// The admin's cover thumbnails go through the self-healing hook
// (hooks/useCoverThumb.ts, lib/thumbRetry.ts), and none keeps cover state in
// the Library's cached track lists.
//
// Run: npm test -- admin-cover-thumbs

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Thumb } from './bits';
import type { Track } from './types';

const web = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

test('every admin surface that renders a track cover takes its src from useCoverThumb', () => {
  const renderers = walk(join(web, 'components/admin'))
    .filter(f => /\/cover\/\$\{/.test(readFileSync(f, 'utf8')))
    .map(f => relative(web, f))
    .sort();
  assert.deepEqual(renderers, [
    'components/admin/OnAirBuddy.tsx',
    'components/admin/SubFlowDraft.tsx',
    'components/admin/library/bits.tsx',
    'components/admin/mixing-desk/FlowRecord.tsx',
    'components/admin/playlist-builder/Crate.tsx',
    'components/admin/playlist-builder/TrackRow.tsx',
  ], 'a new cover surface must use useCoverThumb too');
  for (const f of renderers) {
    const src = readFileSync(join(web, f), 'utf8');
    assert.match(src, /useCoverThumb\(/, `${f} uses the hook`);
    assert.match(src, /onError=\{(cover\.)?onError\}/, `${f} reports failures`);
    assert.match(src, /onLoad=\{(cover\.)?onLoad\}/, `${f} reports empty loads`);
    assert.doesNotMatch(src, /src=\{`\$\{[A-Z_]+\}\/cover\//, `${f} never hands the <img> the bare URL`);
  }
});

test('cover retry state never reaches the query cache', () => {
  for (const f of ['lib/thumbRetry.ts', 'hooks/useCoverThumb.ts']) {
    const src = readFileSync(join(web, f), 'utf8');
    assert.doesNotMatch(src, /@tanstack|admin-query|queryClient|setQueryData/, f);
  }
});

test('a thumbnail renders its cover first, and the letter tile when the track has no id', () => {
  const t = { id: 'tr-9', title: 'Harbour Lights', album: 'Quiet Pier', artist: 'Nobody' } as Track;
  const html = renderToStaticMarkup(createElement(Thumb, { track: t }));
  assert.match(html, /<img[^>]+src="[^"]*\/cover\/tr-9"/);
  const none = renderToStaticMarkup(createElement(Thumb, { track: { ...t, id: '' } }));
  assert.doesNotMatch(none, /<img/);
  assert.match(none, />Q</);
});
