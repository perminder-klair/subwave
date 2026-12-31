// The changelog page is only as good as its reading of release-please's
// Markdown, so these run on the shapes that file really has, then on the file.
//
// Run: `npm test -- changelog`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getRolls, LANES, laneOf, parseChangelog, rollsOf } from './changelog';
import { strikeChange, strikeRelease } from '../components/changelog/score';

const REPO = 'https://github.com/perminder-klair/subwave';
const MD = `# Changelog

## Unreleased

### Bug fixes

* **upgrade:** Preserve existing connections with a
  one-time migration

## [1.2.0](${REPO}/compare/v1.1.0...v1.2.0) (2026-07-02)


### Features

* **stems:** measure every clip, log only ([#2636](${REPO}/issues/2636) step 1) ([#2654](${REPO}/issues/2654)) ([85f47e3](${REPO}/commit/85f47e3978ab))
* **library:** Tracks &gt; All lists every album ([969e090](${REPO}/commit/969e090aaaa))
* **library:** Tracks &gt; All lists every album ([1234567](${REPO}/commit/1234567aaaa))
* **controller:** fade out now (S7) ([#9](${REPO}/issues/9)) ([aaaaaaa](${REPO}/commit/aaaaaaa1111)), closes [#7](${REPO}/issues/7)

### Bug Fixes

* **analysis:** follow-ups from [#2240](${REPO}/issues/2240) ([#2250](${REPO}/issues/2250)) ([bbbbbbb](${REPO}/commit/bbbbbbb1111))
* airsAt is the fade-start ([ccccccc](${REPO}/commit/ccccccc1111))

## [1.1.0](${REPO}/compare/v1.0.0...v1.1.0) (2026-06-30)


### Documentation

* a page nobody scoped ([ddddddd](${REPO}/commit/ddddddd1111))
`;

test('a release keeps its version, date, diff and changes, and Unreleased is left out', () => {
  const [latest, before, ...rest] = parseChangelog(MD);
  assert.equal(rest.length, 0);
  assert.equal(latest?.version, '1.2.0');
  assert.equal(latest?.date, '2026-07-02');
  assert.equal(latest?.compare, `${REPO}/compare/v1.1.0...v1.2.0`);
  assert.equal(before?.changes[0]?.kind, 'docs');
  assert.equal(LANES[before!.changes[0]!.lane]?.name, 'Site');
});

test('a change is its words and one link: the pull request, else the commit', () => {
  const { changes } = parseChangelog(MD)[0]!;
  assert.deepEqual(
    changes.map((c) => [c.text, c.ref]),
    [
      ['Measure every clip, log only', '#2654'],
      ['Tracks > All lists every album', '969e090'],
      ['Fade out now', '#9'],
      ['Follow-ups from #2240', '#2250'],
      ['airsAt is the fade-start', 'ccccccc'],
    ],
  );
  assert.equal(changes[1]?.href, `${REPO}/commit/969e090`);
});

test('a scope finds its column, compound ones included, and an unknown one is Station', () => {
  const name = (scope: string) => LANES[laneOf(scope)]?.name;
  assert.equal(name('liquidsoap'), 'Mixer');
  assert.equal(name('admin/shows'), 'Shows');
  assert.equal(name('broadcast+aio'), 'Mixer');
  assert.equal(name('web,app'), 'Player');
  assert.equal(name('something-new'), 'Station');
});

test('no scope is listed under two columns', () => {
  const all = LANES.flatMap((l) => l.scopes);
  assert.equal(new Set(all).size, all.length);
  assert.equal(LANES.length, 12, 'one column per key of the octave');
});

test('releases gather into months, newest first', () => {
  assert.deepEqual(
    rollsOf(parseChangelog(MD)).map((r) => [r.month, r.count]),
    [['2026-07', 5], ['2026-06', 1]],
  );
});

test("the repo's own changelog reads clean", () => {
  const rolls = getRolls();
  assert.ok(rolls.length >= 8);
  for (const release of rolls.flatMap((r) => r.releases)) {
    for (const c of release.changes) {
      assert.doesNotMatch(c.text, /\]\(|\(\[|&(gt|lt|amp);/, `${release.version}: ${c.text}`);
      assert.ok(c.href, `${release.version}: ${c.text}`);
    }
  }
});

test('every note of every month is one a piano has, in that month\'s key', () => {
  const MAJOR = [0, 2, 4, 5, 7, 9, 11];
  for (let m = 1; m <= 12; m++) {
    const month = `2026-${String(m).padStart(2, '0')}`;
    // The first chord's root is the tonic.
    const tonic = strikeRelease(month, 0, [])[0]!.midi;
    for (let i = 0; i < 64; i++) {
      const struck = [...strikeRelease(month, i, [0, 11]), ...LANES.flatMap((_, lane) => strikeChange(month, i, lane, 'new'))];
      for (const { midi } of struck) {
        assert.ok(midi >= 21 && midi <= 108, `${month} ${midi}`);
        assert.ok(MAJOR.includes((((midi - tonic) % 12) + 12) % 12), `${month} change ${i}: ${midi}`);
      }
    }
  }
});
