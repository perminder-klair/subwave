import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  airedTone,
  buildMockDetail,
  buildMockLibrary,
  eraTone,
  matchesObservatoryTrack,
  nodeFilled,
  nodeTone,
  playsTone,
  type ObsFlag,
  type ObservatoryFilters,
  type ObsTrack,
} from './data';
import { libraryFromBulk } from '../../lib/observatory';
import { Dossier, StatsView, agoText } from './panels';

const lib = buildMockLibrary(120);
const none: ObservatoryFilters = {
  query: '',
  energy: new Set(),
  moods: new Set(),
  genres: new Set(),
  sources: new Set(),
  analysedOnly: false,
};

test('the airplay, era, key and sound filters each narrow, ANDed', () => {
  const never = lib.tracks.filter((t) => matchesObservatoryTrack(t, { ...none, flags: new Set(['never-aired']) }));
  assert.ok(never.length > 0 && never.every((t) => t.plays === 0));
  const liked = lib.tracks.filter((t) => matchesObservatoryTrack(t, { ...none, flags: new Set(['liked']) }));
  assert.ok(liked.every((t) => (t.likes ?? 0) > 0 || t.likedByOperator));
  const both = lib.tracks.filter((t) => matchesObservatoryTrack(t, { ...none, flags: new Set(['never-aired', 'liked']) }));
  assert.ok(both.every((t) => t.plays === 0 && ((t.likes ?? 0) > 0 || t.likedByOperator)));

  const t = lib.tracks.find((x) => x.eraYear && x.musicalKey)!;
  const decade = Math.floor(t.eraYear! / 10) * 10;
  assert.equal(matchesObservatoryTrack(t, { ...none, decades: new Set([decade]) }), true);
  assert.equal(matchesObservatoryTrack(t, { ...none, decades: new Set([decade + 10]) }), false);
  assert.equal(matchesObservatoryTrack(t, { ...none, keys: new Set([t.musicalKey!]) }), true);
  assert.equal(matchesObservatoryTrack(t, { ...none, hits: new Set(['someone-else']) }), false);
  assert.equal(matchesObservatoryTrack(t, { ...none, hits: new Set([t.id]) }), true);
  assert.equal(matchesObservatoryTrack(t, { ...none, hits: null }), true, 'no sound search narrows nothing');
});

test('history ramps: never aired is unmeasured (hollow), not coldest', () => {
  assert.equal(playsTone(0, 40), null);
  assert.equal(playsTone(undefined, 40), null);
  assert.equal(playsTone(40, 40), 1);
  assert.ok(playsTone(1, 40)! > 0 && playsTone(1, 40)! < playsTone(10, 40)!);
  const now = Date.UTC(2026, 0, 1);
  assert.equal(airedTone(null, now), null);
  assert.ok(airedTone(now, now)! > airedTone(now - 30 * 86_400_000, now)!);
  assert.ok(airedTone(now - 3 * 365 * 86_400_000, now)! > 0, 'a long-cold track still reads as aired');
  assert.equal(eraTone(null, 1960, 2020), null);
  assert.equal(eraTone(1960, 1960, 2020), 0);
  assert.equal(eraTone(2020, 1960, 2020), 1);
  const quiet = { ...lib.tracks[0]!, plays: 0, lastPlayedAt: null } as ObsTrack;
  assert.equal(nodeTone(quiet, 'plays', lib.toneScale), null);
  assert.equal(nodeFilled(quiet, 'plays'), false);
  assert.equal(nodeFilled(quiet, 'aired'), false);
});

test('a bulk answer builds the map from packed columns or rows, and an empty one shows the sample', () => {
  const stats = lib.stats;
  const rows = lib.tracks.slice(0, 3).map(({ idx: _i, energyVal: _e, analysed: _a, x: _x, y: _y, _eseed, searchText: _s, ...raw }) => raw);
  const fromRows = libraryFromBulk({ tracks: rows, truncated: false, max: 25000, moodVocab: [], stats });
  assert.equal(fromRows.mock, false);
  assert.equal(fromRows.tracks.length, 3);
  assert.equal(fromRows.hasHistory, true);
  const packed = {
    format: 'columns-v1',
    n: 1,
    strings: ['Band'],
    columns: [
      { key: 'id', kind: 'text' as const },
      { key: 'artist', kind: 'dict' as const },
      { key: 'genres', kind: 'dict-list' as const },
      { key: 'moods', kind: 'dict-list' as const },
      { key: 'plays', kind: 'num' as const },
    ],
    data: { id: ['x'], artist: [0], genres: [[]], moods: [[]], plays: [2] },
  };
  const fromCols = libraryFromBulk({ packed, truncated: false, max: 25000, moodVocab: [], stats });
  assert.equal(fromCols.tracks[0]!.artist, 'Band');
  assert.equal(fromCols.tracks[0]!.plays, 2);
  assert.equal(libraryFromBulk({ tracks: [], truncated: false, max: 1, moodVocab: [], stats }).mock, true);
});

test('stats bars become filter toggles that say when they are pressed', () => {
  const html = renderToStaticMarkup(
    createElement(StatsView, {
      stats: lib.stats,
      list: lib.tracks,
      filtered: false,
      hasHistory: true,
      now: Date.UTC(2026, 5, 1),
      filters: {
        energy: new Set(['high']),
        moods: new Set<string>(),
        genres: new Set<string>(),
        keys: new Set<string>(),
        decades: new Set<number>(),
        flags: new Set<ObsFlag>(['never-aired']),
      },
      onToggle: () => {},
    }),
  );
  assert.match(html, />AIRPLAY</);
  assert.match(html, /aria-pressed="true"[^>]*title="Stop filtering by HIGH"/);
  assert.match(html, /aria-pressed="true"[^>]*title="Stop filtering by NEVER AIRED"/);
  assert.match(html, /aria-pressed="false"[^>]*title="Show only LOW"/);
});

test('the dossier shows the history and lists a neighbour that is off the map as unpressable', () => {
  const track = lib.tracks.find((t) => (t.plays ?? 0) > 0)!;
  const detail = buildMockDetail(track);
  const html = renderToStaticMarkup(
    createElement(Dossier, {
      track,
      detail,
      loading: false,
      onClose: () => {},
      onSelect: () => {},
      neighbourMode: 'sound',
      onNeighbourMode: () => {},
      neighbours: [{ id: 'gone', title: 'Elsewhere', artist: 'Off Map', meta: '—', energyVal: null, node: null }],
    }),
  );
  assert.match(html, />AIRINGS?</);
  assert.match(html, />LAST ON AIR</);
  for (const card of ['THE SCORE', 'ON AIR LOG', 'ANALYSIS PASSES', 'PEDIGREE']) {
    assert.match(html, new RegExp(`>${card}<`), `${card} card`);
  }
  assert.match(html, /SOUNDS FOR/, 'the score reads out the playable span');
  assert.match(html, /class="score-cue out"/, 'the OUT cue is flagged');
  assert.match(html, /aria-selected="true"[^>]*>SOUNDS LIKE</);
  assert.match(html, /disabled=""[^>]*title="not on this map/);
});

test('ago text reads in the largest sensible unit', () => {
  const now = Date.UTC(2026, 0, 10);
  assert.equal(agoText(null, now), 'never');
  assert.equal(agoText(now - 30_000, now), 'just now');
  assert.equal(agoText(now - 5 * 60_000, now), '5 min ago');
  assert.equal(agoText(now - 3 * 86_400_000, now), '3 days ago');
});
