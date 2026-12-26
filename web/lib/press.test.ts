// The press kit's data agrees with what is on disk and with its own labels: a
// preview that moved, or a "50 words" that grew to 70, fails here rather than
// in front of a journalist. The release files are remote and not checked.
//
// Run: `npm test -- press.test`.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BLURBS, CARDS, CLIP, FILMS, LOGOS, pressFile, SHOTS } from './press';

const pub = (p: string) => path.join(process.cwd(), 'public', p);

const previews = [
  CLIP.preview,
  ...LOGOS.map((l) => `/press-kit/logo/${l.file}.svg`),
  ...CARDS.map((c) => `/press-kit/cards/${c.id}.webp`),
  ...SHOTS.map((s) => `/press-kit/shots/${s.id}.webp`),
  ...FILMS.flatMap((f) => [f.preview, f.poster]),
];

test('every preview the page shows is in public/', () => {
  for (const p of previews) assert.ok(existsSync(pub(p)), p);
});

test('public/press-kit holds nothing the page does not show, and stays small', () => {
  const files = readdirSync(pub('press-kit'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => path.join(e.parentPath, e.name));
  const shown = new Set(previews.map(pub));
  assert.deepEqual(files.filter((f) => !shown.has(f)), []);
  const total = files.reduce((n, f) => n + statSync(f).size, 0);
  assert.ok(total < 16 * 1024 * 1024, `previews ship in every station image: ${total} bytes`);
});

test('a blurb labelled with a word count is about that long', () => {
  for (const { label, text } of BLURBS) {
    const want = Number(/^(\d+) words$/.exec(label)?.[1]);
    if (!want) continue;
    const got = text.join(' ').split(/\s+/).length;
    assert.ok(Math.abs(got - want) <= want * 0.1, `${label}: ${got}`);
  }
});

test('a full-size link names one flat file on the kit’s own release', () => {
  assert.match(pressFile('a.png'), /\/releases\/download\/press-kit-v\d+\/a\.png$/);
});
