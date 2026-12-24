// The Mixing Desk's queue and seams (dash/SeamCard.tsx), rendered from a seam
// read and a queue already in the cache, so nothing is fetched.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SeamItem, SeamRead } from '../../../lib/schemas.generated';
import type { QueueEntry } from '../../../lib/types';
import { SeamCard } from './SeamCard';
import { dashKeys } from './queries';
import type { RowControls } from './queue-edit';

const seamItem = (id: string, extra: Partial<SeamItem> = {}): SeamItem => ({
  id, title: `Title ${id}`, artist: `Artist ${id}`, sent: true, armed: null, mixDrops: [],
  seamIn: { label: null, source: 'armed' }, ...extra,
});
const entry = (id: string, extra: Partial<QueueEntry> = {}): QueueEntry => ({
  qid: `q-${id}`, subsonic_id: id, title: `Title ${id}`, artist: `Artist ${id}`, sent: true, ...extra,
} as QueueEntry);
const movable: RowControls = { editable: true, movable: true, next: true, up: true, down: true };

function render({ read, queue, controls, nextTransition, history = [] }: {
  read: SeamRead | null;
  queue: QueueEntry[];
  controls?: RowControls[];
  nextTransition?: string;
  history?: QueueEntry[];
}) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } });
  client.setQueryData(dashKeys.seam(), read);
  client.setQueryData(dashKeys.queueStatus(), []);
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(SeamCard, {
    onAir: null, renderStemPreview: () => null, queueUpcoming: queue, history,
    controls: controls ?? queue.map(() => movable), queueBusy: false, busy: null, nextTransition,
    canClear: true, onClear: () => {}, onMove: () => {}, onRemove: () => {}, onCancelBlock: () => {},
    steerQueued: new Set<string>(),
  })));
  client.clear();
  return html;
}
const read = (upcoming: SeamItem[], current: SeamItem | null = seamItem('c')): SeamRead => ({
  asOf: Date.now(), switchedOff: [], current, upcoming, markers: {},
});
// The text of each queue row, in order (a row is the li that holds its number).
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('a Stem Beats arrival is labelled Stem Beats, a Stem Blend arrival Stem Blend', () => {
  // The controller stamps stemSeam on every rendered arrival; stemBeatsIn and
  // the seam read's stemBeats on the track before say which kind it is.
  const html = render({
    read: read(
      [seamItem('u1', { stemSeam: true, stemBeats: true }), seamItem('u2', { stemSeam: true })],
      seamItem('c', { stemBlend: true }),
    ),
    queue: [entry('u1', { stemSeam: true, stemBeats: true }), entry('u2', { stemSeam: true, stemBeatsIn: true })],
  });
  const body = text(html);
  const u1 = body.indexOf('Title u1 — Artist u1');
  const u2 = body.indexOf('Title u2 — Artist u2');
  // The joint into u1 (c carries a Stem Blend clip) sits above u1, the joint
  // into u2 (u1 carries a Stem Beats clip) between u1 and u2.
  assert.ok(body.indexOf('rendered Stem Blend') >= 0 && body.indexOf('rendered Stem Blend') < u1);
  assert.ok(body.indexOf('rendered Stem Beats') > u1 && body.indexOf('rendered Stem Beats') < u2);
  assert.equal(body.match(/rendered stem/gi)?.length, 2);
  // One chip a row, the right one.
  assert.deepEqual(html.match(/title="Rendered Stem (Blend|Beats)"/g), [
    'title="Rendered Stem Blend"', 'title="Rendered Stem Beats"',
  ]);
});

test('the join out of the last seam row sits under that row, not under the whole queue', () => {
  // Seams cover the first four rows; the queue shows six. The fourth row still
  // takes its exit ask, so a join "Out of" it follows it, above the fifth row.
  const ids = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'];
  const body = text(render({
    read: { ...read(ids.map(id => seamItem(id, id === 'u4' ? { sent: false, takesAsk: true } : {}))), asksAhead: true },
    queue: ids.map(id => entry(id, id === 'u4' ? { sent: false } : {})),
  }));
  const out = body.indexOf('Out of Title u4');
  assert.ok(out > body.indexOf('Title u4 — Artist u4'), 'after the fourth row');
  assert.ok(out < body.indexOf('Title u5 — Artist u5'), 'before the fifth row');
});

test('a row says why it cannot move, and Next transition says what it reads', () => {
  const pinned: RowControls = {
    editable: true, movable: false, next: false, up: false, down: false,
    why: 'In Auto the DJ\'s own picks keep their places: switch to Manual to move them',
  };
  const html = render({ read: read([seamItem('u1')]), queue: [entry('u1')], controls: [pinned] });
  assert.match(html, /title="In Auto the DJ&#x27;s own picks keep their places: switch to Manual to move them"/);
  // Under pair-aware drain no seam is armed for most of a track: the dash is
  // the normal reading, and the hint says so.
  assert.match(html, /title="Not armed yet — the seam is decided when the next track is handed to the mixer"/);
  const armed = render({ read: read([seamItem('u1')]), queue: [entry('u1')], nextTransition: 'Stem Blend' });
  assert.match(armed, /title="How the on-air track hands over to the first queued track"/);
});

test('without the seam read the queue keeps its own rows, controls and one block cancel', () => {
  const block = { id: 'b1', label: 'Album hour', index: 1, size: 2 };
  const html = render({
    read: null,
    queue: [entry('u1', { block }), entry('u2', { block: { ...block, index: 2 } }), entry('u3')],
    nextTransition: undefined,
  });
  const body = text(html);
  assert.match(body, /Transition details are loading or unavailable/);
  // The same rows the desk draws: title — artist, and every move and remove.
  for (const id of ['u1', 'u2', 'u3']) assert.match(body, new RegExp(`Title ${id} — Artist ${id}`));
  assert.match(html, /aria-label="Play Title u2 next"/);
  assert.match(html, /aria-label="Move Title u2 up"/);
  assert.match(html, /aria-label="Remove Title u3 from queue"/);
  // A block is cancelled once, from its first row.
  assert.equal(body.match(/cancel rest/g)?.length, 1);
  assert.doesNotMatch(body, /Cancel block/);
  assert.match(body, /3 upcoming/i);
});

test('a long queue folds after two rows on a phone, with every row still in the markup', () => {
  const ids = ['u1', 'u2', 'u3', 'u4', 'u5'];
  for (const seams of [read(ids.map(id => seamItem(id))), null]) {
    const html = render({ read: seams, queue: ids.map(id => entry(id)) });
    assert.equal(html.match(/<li class="[^"]*max-sm:hidden/g)?.length, 3);
    for (const id of ids) assert.match(text(html), new RegExp(`Title ${id} — Artist ${id}`));
    assert.match(html, /aria-label="Show 3 more queued tracks"/);
    assert.match(html, /\+3 more/);
  }
});

test('a queue of two has nothing to fold', () => {
  const html = render({ read: read([seamItem('u1'), seamItem('u2')]), queue: [entry('u1'), entry('u2')] });
  assert.doesNotMatch(html, /more queued|<li class="[^"]*max-sm:hidden/);
});
