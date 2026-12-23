// What the show editor's Hot Mix section says the station still lacks
// (hot-mix-notice.ts, HotMixNotice.tsx, inside HotMixFields.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { beatGridsQueryKey } from '../settings/queries';
import { HotMixFields } from './HotMixFields';
import { hotMixNoticeLines, type HotMixGridStatus } from './hot-mix-notice';
import { hydrateShow } from './lib';
import type { ShowsFormValues } from './types';

const ready: HotMixGridStatus = { enabled: true, paused: false, barLinesOwed: 0, counts: { total: 9000, missing: 0, whole: 9000, small0: 0 }, prepareCues: false, prepareBlend: false };
const keys = (s: HotMixGridStatus | undefined) => hotMixNoticeLines(s).map(l => l.key);

function render(status: HotMixGridStatus, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } });
  client.setQueryData([...beatGridsQueryKey, 'hot-mix'], status);
  function Editor() {
    const show = hydrateShow({ id: 's_mix', name: 'Mix', personaId: 'host', hotMix: { enabled } } as never);
    const form = useForm<ShowsFormValues>({ defaultValues: { shows: [show] } });
    return createElement(HotMixFields, {
      control: form.control, index: 0, adminFetch: async () => { throw new Error('no request while rendering'); },
    });
  }
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Editor)));
  client.clear();
  return html;
}

test('nothing is said while nothing is missing or the controller has not answered', () => {
  assert.deepEqual([keys(undefined), keys(ready), keys({ ...ready, barLinesOwed: null, counts: null })], [[], [], []]);
});

test('grids off is said alone; a pause and the bar lines still owed are said together', () => {
  assert.deepEqual(keys({ ...ready, enabled: false, paused: true, barLinesOwed: 9 }), ['off']);
  assert.deepEqual(keys({ ...ready, paused: true, barLinesOwed: 1200 }), ['paused', 'bar-lines']);
  const [line] = hotMixNoticeLines({ ...ready, barLinesOwed: 1200 });
  assert.match(line!.text, /^1,200 saved beat grids still need/);
  assert.match(line!.text, /run “Place bar lines and measure bar structure”\.$/);
});

test('tracks without any grid are counted, and the line names the job that measures them', () => {
  const [line, ...rest] = hotMixNoticeLines({ ...ready, counts: { ...ready.counts!, missing: 7500 } });
  assert.deepEqual([line!.key, line!.link, rest], ['no-grid', 'library', []]);
  assert.match(line!.text, /^7,500 of 9,000 library tracks have no beat grid/);
  assert.match(line!.text, /Library runs measure only tracks added while a saved show has Hot Mix on/);
  assert.match(line!.text, /run “Prepare beat grids”\.$/);
  const [stems] = hotMixNoticeLines({ ...ready, prepareBlend: true, counts: { ...ready.counts!, missing: 1 } });
  assert.equal(stems!.link, 'stems');
  assert.match(stems!.text, /1 of 9,000 library tracks has no beat grid.*run “Prepare transition data”\.$/);
});

test('the editor shows it under the switch, with the link that fixes it, only while Hot Mix is on', () => {
  const off = render({ ...ready, enabled: false });
  assert.match(off, /Whole-track beat grids are off, so this show cannot mix/);
  assert.match(off, /href="\/admin\/settings\?section=library&amp;card=beat-grids"/);
  const missing = render({ ...ready, counts: { total: 50, missing: 40, whole: 10, small0: 0 } });
  assert.match(missing, /40 of 50 library tracks have no beat grid.*href="\/admin\/library">Library → Beat grids</);
  assert.match(missing, /bar structure of both tracks \(Library → Beat grids, /, 'the job board names it so');
  assert.match(render({ ...ready, barLinesOwed: 3 }), /3 saved beat grids still need their bar line/);
  assert.doesNotMatch(render({ ...ready, enabled: false }, false), /cannot mix/);
});

test('grids mostly from the small0 model get one plain line, with no figures and no alarm colour', () => {
  const by = (whole: number, small0: number): HotMixGridStatus => ({ ...ready, counts: { total: 9000, missing: 0, whole, small0 } });
  assert.deepEqual([by(0, 0), by(9000, 0), by(9000, 4500)].map(keys), [[], [], []], 'no grids, final0, half and half');
  const [line, ...rest] = hotMixNoticeLines(by(9000, 4501));
  assert.deepEqual([line!.key, line!.link, rest], ['model', 'models', []]);
  assert.match(line!.text, /^Hot Mix works with this library’s beat grids/);
  assert.match(line!.text, /final0 model gives more beat-matched transitions\. To change it, set BEAT_THIS_MODEL on the analyzer and measure the grids again\.$/);
  assert.doesNotMatch(line!.text, /\d{2}|%/);
  assert.deepEqual(keys({ ...by(9000, 9000), enabled: false }), ['off'], 'grids off is said alone');
  // A controller from before the figure says nothing about the model.
  assert.deepEqual(keys({ ...ready, counts: { total: 9000, missing: 0 } as never }), []);
  const html = render(by(9000, 9000));
  assert.match(html, /<span class="field-hint">Hot Mix works with.*href="https:\/\/github\.com\/perminder-klair\/subwave\/blob\/main\/docs\/tts-heavy\.md"/);
  assert.match(render({ ...ready, barLinesOwed: 3 }), /<span class="field-hint text-vermilion">3 saved/);
});
