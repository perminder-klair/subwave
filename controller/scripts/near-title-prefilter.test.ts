// The near-title prefilter (request-match.ts nearTitleMatchesInSlices) only skips
// scoring: over any library it returns exactly the rows a full
// requestTitleSimilarity pass scores at or above the floor, in the same order.
import assert from 'node:assert/strict';
import test from 'node:test';

const { nearTitleMatchesInSlices, requestTitleSimilarity, NEAR_TITLE_MIN_SCORE } = await import('../src/music/request-match.js');

type Row = { id: string; title: string | null };

function fullScan(term: string, rows: Row[], minScore = NEAR_TITLE_MIN_SCORE) {
  return rows
    .filter(row => row.title)
    .map(row => ({ row, score: requestTitleSimilarity(term, row.title) }))
    .filter(found => found.score >= minScore)
    .sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
}

async function same(term: string, rows: Row[], minScore?: number) {
  const fast = (await nearTitleMatchesInSlices(term, rows, { minScore })).map(found => `${found.row.id}:${found.score}`);
  const full = fullScan(term, rows, minScore).map(found => `${found.row.id}:${found.score}`);
  assert.deepEqual(fast, full, `"${term}"`);
}

// A small deterministic generator, so a failure names a reproducible corpus.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const WORDS = [
  'love', 'night', 'dance', 'heart', 'fire', 'rain', 'dil', 'tere', 'bina', 'sun', 'moon', 'one', 'zero',
  'two', '2', '0', 'patient', 'teen', 'spirit', 'smells', 'like', 'a', 'i', 'x', 'yo', 'starboy', 'rock',
  'Звезда', 'по', 'имени', 'солнце', 'दिल', 'तेरे', 'बिना', '君の', '名前', '사랑', '雨', '鱼', 'ਪਿਆਰ',
  'café', 'naïve', 'Straße', 'Ø', 'é', '?', '!!!', '🙂', '😀x',
];
const DECORATIONS = ['', '', '', ' (Remastered 2011)', ' - Radio Edit', ' (feat. Someone)', ' [Single Version]', ' (From "A Film")'];

function corpus(seed: number, size: number): Row[] {
  const next = rng(seed);
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]!;
  const rows: Row[] = [];
  for (let i = 0; i < size; i++) {
    const words = Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(WORDS));
    // Typos: drop, double or swap a character in some titles.
    let title = words.join(' ');
    if (next() < 0.3 && title.length > 2) {
      const at = Math.floor(next() * (title.length - 1));
      title = next() < 0.5 ? title.slice(0, at) + title.slice(at + 1) : title.slice(0, at) + title[at + 1] + title[at] + title.slice(at + 2);
    }
    rows.push({ id: `t${seed}-${i}`, title: title + pick(DECORATIONS) });
  }
  rows.push({ id: `t${seed}-null`, title: null });
  return rows;
}

const QUERIES = [
  'Smells Like Teen Spirt', 'smells like teen spirit', 'Patient 0', 'patient zero', 'tere bina dil', 'Zvezda po imeni',
  'Звезда', 'zvezda', 'dil', 'Dil', 'sarang', 'love', 'a', 'x', 'one', '1', '?', '!!!', 'cafe', 'naive', 'strasse',
  'Starboy (feat. Daft Punk)', 'rock remastered', 'moon sun', 'मोहब्बत', '君の名前', '雨', 'yo yo', '🙂', 'fire rain night dance',
];

test('the prefilter returns exactly what a full scan scores at or above the floor', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const rows = corpus(seed, 1500);
    for (const term of QUERIES) await same(term, rows);
  }
});

test('the queries match a library built from their own spellings, typos and decorations included', async () => {
  const rows: Row[] = [];
  let n = 0;
  for (const term of QUERIES) {
    for (const decoration of DECORATIONS) rows.push({ id: `q${++n}`, title: term + decoration });
    if (term.length > 3) rows.push({ id: `q${++n}`, title: term.slice(1) }, { id: `q${++n}`, title: term + term.slice(-1) });
  }
  for (const term of QUERIES) await same(term, rows);
  // And at other floors, since the bound is derived from the floor.
  for (const floor of [0.5, 0.75, 0.9]) for (const term of QUERIES) await same(term, rows, floor);
});

test('spelling variants the identity match folds still meet', async () => {
  const rows = [
    { id: 'a', title: 'Patient Zero' },
    { id: 'b', title: 'Звезда' },
    { id: 'c', title: 'Starboy (feat. Daft Punk)' },
    { id: 'd', title: 'Rock (Remastered 2011)' },
    { id: 'e', title: '?' },
  ];
  assert.deepEqual((await nearTitleMatchesInSlices('patient 0', rows)).map(found => found.row.id), ['a']);
  assert.ok((await nearTitleMatchesInSlices('Zvezda', rows)).some(found => found.row.id === 'b'));
  assert.ok((await nearTitleMatchesInSlices('Starboy', rows)).some(found => found.row.id === 'c'));
  assert.ok((await nearTitleMatchesInSlices('Rock', rows)).some(found => found.row.id === 'd'));
  assert.ok((await nearTitleMatchesInSlices('?', rows)).some(found => found.row.id === 'e'));
});

test('many small slices return the same answer, and stops on an aborted signal', async () => {
  const rows = corpus(7, 3000);
  for (const term of QUERIES.slice(0, 8)) {
    const sliced = await nearTitleMatchesInSlices(term, rows, { sliceRows: 250 });
    assert.deepEqual(sliced.map(found => `${found.row.id}:${found.score}`), fullScan(term, rows).map(found => `${found.row.id}:${found.score}`));
  }
  const controller = new AbortController();
  controller.abort(new Error('request resolution deadline'));
  await assert.rejects(nearTitleMatchesInSlices('love', rows, { signal: controller.signal }), /request resolution deadline/);
});
