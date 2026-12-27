import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { STEM_NAMES } from '../mixing-desk/stem-preview';
import type { StemBeatsCandidate } from '../StemBeatsCueReadyList';
import { cueCounts, filterCueTracks } from './cue-filter';
import { demoWays } from './useStemDemo';
import { DEMO_LEAD_SEC, DEMO_SCORE, DEMO_SEC, demoChangeSec, demoLevel, type DemoMode } from './stem-demo';
import { StemsStatusView } from './StemsStatus';
import { jobFigures, jobTitle, type Job } from './StemsJob';
import { auditionError } from './TryPair';
import { AdminResponseError } from '../../../lib/admin-query';
import type { StemStatus } from './queries';

const MODES: DemoMode[] = ['crossfade', 'stem-blend', 'stem-beats'];

test('every way across starts on song A alone and ends on song B alone', () => {
  for (const mode of MODES) for (const stem of STEM_NAMES) {
    assert.equal(demoLevel(mode, 'a', stem, 1), 1);
    assert.equal(demoLevel(mode, 'b', stem, 1), 0);
    const after = DEMO_LEAD_SEC + demoChangeSec(mode) + 0.01;
    assert.equal(demoLevel(mode, 'a', stem, after), 0);
    assert.equal(demoLevel(mode, 'b', stem, after), 1);
  }
});

test('the demo does what its words say: parts move together, then separately', () => {
  const middle = DEMO_LEAD_SEC + 8;
  const levels = (mode: DemoMode, at: number) => STEM_NAMES.map(stem => demoLevel(mode, 'b', stem, at));
  assert.equal(new Set(levels('crossfade', middle)).size, 1);
  // Stem Blend: song B's singer is still silent when song A's is mostly gone.
  assert.equal(demoLevel('stem-blend', 'b', 'vocals', DEMO_LEAD_SEC + 11), 0);
  assert.ok(demoLevel('stem-blend', 'b', 'drums', DEMO_LEAD_SEC + 11) > 0.8);
  // Stem Beats: drums build first, and the bass changes hands late.
  assert.ok(demoLevel('stem-beats', 'b', 'drums', DEMO_LEAD_SEC + 6) > 0.7);
  assert.equal(demoLevel('stem-beats', 'b', 'bass', DEMO_LEAD_SEC + 6), 0);
});

test('no demo note runs past the end', () => {
  for (const song of ['a', 'b'] as const) for (const stem of STEM_NAMES) {
    assert.ok(DEMO_SCORE[song][stem].every(n => n.at >= 0 && n.at + n.len <= DEMO_SEC + 1e-9));
  }
});

const track = (id: string, scanned: boolean, incomingReady: boolean, outgoingReady: boolean): StemBeatsCandidate =>
  ({ id, title: `Song ${id}`, artist: 'Café Band', album: 'First', scanned, incomingReady, outgoingReady });
const tracks = [track('1', true, true, true), track('2', true, true, false), track('3', true, false, false), track('4', false, false, false)];

test('the list counts and filters agree, and search needs every word', () => {
  assert.deepEqual(cueCounts(tracks), { ready: 2, both: 1, incoming: 2, outgoing: 1, 'one-way': 1, none: 1, unchecked: 1, everything: 4 });
  assert.deepEqual(filterCueTracks(tracks, 'everything', 'café 3').map(t => t.id), ['3']);
  assert.deepEqual(filterCueTracks(tracks, 'ready', '3'), []);
});

const status = (over: Partial<StemStatus> = {}): StemStatus => ({
  verdict: 'ready', presenter: 'Mara', analyzing: false,
  checks: [{ id: 'stems-on', state: 'ok' }, { id: 'separator', state: 'ok' }, { id: 'dj-mode', state: 'ok' }],
  handoffs: { looked: 0, stems: 0, recent: [], next: null }, ...over,
});
const view = (over?: Partial<StemStatus>) => renderToStaticMarkup(createElement(StemsStatusView, { status: status(over) }));

test('a blocked station says what is wrong first, and links to the fix', () => {
  const html = view({ verdict: 'blocked', checks: [{ id: 'stems-on', state: 'ok' }, { id: 'dj-mode', state: 'blocked' }] });
  assert.ok(html.indexOf('Mara isn’t in DJ mode') < html.indexOf('Stem mixes are on'));
  assert.match(html, /href="\/admin\/personas"/);
});

test('stems switched off shows the one switch, not a list of faults behind it', () => {
  const html = view({ verdict: 'off', checks: [{ id: 'stems-on', state: 'blocked' }, { id: 'dj-mode', state: 'blocked' }] });
  assert.match(html, /Turn on stem mixes/);
  assert.doesNotMatch(html, /DJ mode/);
});

test('recent song changes say how many used stems and name the pair', () => {
  const html = view({ handoffs: { looked: 20, stems: 1, next: null, recent: [{ kind: 'stem-beats', style: 'bass-swap', airedAt: null,
    outgoing: { id: 'a', title: 'Alpha', artist: null }, incoming: { id: 'b', title: 'Beta', artist: null } }] } });
  assert.match(html, /1 of the last 20/);
  assert.match(html, /Alpha.*Beta/);
  assert.match(html, /Stem Beats, bass swap/);
});

test('a failed mix gives the analyzer’s reason, never the request path', () => {
  const failed = (status: number, body: object) => auditionError(new AdminResponseError('/library/track/x failed', status, body));
  assert.equal(failed(502, { outcome: 'failed', reason: 'A stem window extraction is already running.' }),
    'The mix could not be made. A stem window extraction is already running.');
  assert.match(failed(409, { outcome: 'no-cues' }), /no longer fit/);
  assert.doesNotMatch(failed(502, {}), /library/);
});

test('a job reads in words and leaves out the counts that are zero', () => {
  const job: Job = { startedAt: 0, kind: 'stem-beats', status: 'running', total: 10, ready: 0, sparse: 0, skipped: 0, failed: 0, prepareCues: true,
    cuesPrepared: 3, noCues: 2, cueSkipped: 0, cueFailed: 0, cueError: null, waiting: false, paused: false, device: null, fallbackReason: null, error: null };
  assert.equal(jobTitle(job), 'Looking for mix points');
  assert.deepEqual(jobFigures(job), { done: 5, parts: ['3 with mix points', '2 without'] });
  assert.equal(jobTitle({ ...job, status: 'complete' }), 'Mix point search finished');
});

test('the demo offers Stem Beats only on a station that uses it', () => {
  const ways = (beats?: 'on' | 'off') => demoWays({ 'stem-blend': 'on', 'stem-beats': beats }).map(way => way.id);
  assert.deepEqual(ways('on'), MODES);
  assert.deepEqual(ways('off'), ['crossfade', 'stem-blend']);
  assert.deepEqual(ways(), ['crossfade', 'stem-blend']);
});
