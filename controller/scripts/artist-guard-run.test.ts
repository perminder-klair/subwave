// runArtistGuard — the WIRING between the guard's decisions (issue #1406).
//
// artist-guard.test.ts pins the pieces: which cause fires, and which candidates
// a re-pick may choose from. This file pins how they are composed — which is
// where the two causes actually diverge, and the half that was previously only
// verifiable by reading, because it lived inline in pickViaSelectionRoute behind a model
// call.
//
// What it must hold:
//   - a pick-anchor match keeps the whole #1187 cascade
//     (re-pick → pool rescue → relax)
//   - spacing never reaches the anchor's pool rescue, which may relax spacing. A
//     run with no fresher artist asks its own fresh-only rescue once (#2688),
//     when the caller passes one, then yields to the run
//   - a failed spacing re-pick spends nothing further
//   - a rescued slot reports back as filled, so the caller stops working on it
//   - every relaxation is logged, so a repeat on air is never silent
//
// The two expensive calls are injected, so there is no model, no queue and no
// settings here — counting the calls IS the assertion for the cost half.
//
// Run: npm test -- artist-guard-run

import assert from 'node:assert/strict';
import test from 'node:test';
import { HARD_DEADLINE_SEC } from '../src/broadcast/drain-policy.js';
import { runArtistGuard, artistRootKey, freshRescueStandDown, type FreshRescueStandDown } from '../src/broadcast/dj-agent/artist-guard.js';

type Cand = { id: string; title: string; artist: string };

const marvin: Cand = { id: 'm1', title: 'Heavy Love Affair', artist: 'Marvin Gaye' };
const marvinTammi: Cand = { id: 'm2', title: 'Ain\'t No Mountain', artist: 'Marvin Gaye & Tammi Terrell' };
const clash: Cand = { id: 'c1', title: 'Clampdown', artist: 'The Clash' };
const sly: Cand = { id: 's1', title: 'Fun', artist: 'Sly & the Family Stone' };
const beatles: Cand = { id: 'b1', title: 'Ob-La-Di', artist: 'The Beatles' };

const seenOf = (...songs: Cand[]) => new Map(songs.map((s) => [s.id, s]));
const rootsOf = (...names: string[]) => new Set(names.map((n) => artistRootKey(n)));

// A harness that records every injected call and every line logged, so a test
// can assert on what the guard SPENT as well as what it decided.
function harness(opts: {
  repick?: (alt: Map<string, Cand>, reason: string) => Cand | null;
  poolRescue?: 'queued' | 'empty' | 'collision';
} = {}) {
  const calls = { repick: 0, poolRescue: 0 };
  const reasons: string[] = [];
  const rescueArgs: string[] = [];
  const rescueAnchors: string[] = [];
  const lines: string[] = [];
  const events: Record<string, unknown>[] = [];
  return {
    calls, reasons, rescueArgs, rescueAnchors, lines, events,
    deps: {
      repick: async (alt: Map<string, Cand>, reason: string) => {
        calls.repick++;
        reasons.push(reason);
        const chosen = opts.repick ? opts.repick(alt, reason) : [...alt.values()][0] ?? null;
        return chosen ? { id: chosen.id } : null;
      },
      poolRescue: async (avoidArtist: string, avoidAnchorArtist: string) => {
        calls.poolRescue++;
        rescueArgs.push(avoidArtist);
        rescueAnchors.push(avoidAnchorArtist);
        return opts.poolRescue ?? 'empty';
      },
      log: (line: string) => { lines.push(line); },
      logEvent: (_name: string, payload: Record<string, unknown>) => { events.push(payload); },
    },
  };
}

const run = (
  h: ReturnType<typeof harness>,
  o: { song: Cand; pickAnchor: Cand | null; seen: Map<string, Cand>; recentRoots?: Set<string>; window?: number },
) => runArtistGuard<Cand>({
  song: o.song,
  object: { id: o.song.id, say: 'a line' },
  pickAnchor: o.pickAnchor,
  seen: o.seen,
  recentRoots: o.recentRoots ?? new Set(),
  window: o.window ?? 5,
  ...h.deps,
});

// ── the guard stays out of the way ─────────────────────────────────────────

test('an unguarded pick costs nothing and changes nothing', async () => {
  const h = harness();
  const out = await run(h, { song: clash, pickAnchor: marvin, seen: seenOf(clash, sly), recentRoots: rootsOf('Marvin Gaye') });
  assert.equal(out.kind, 'none');
  assert.deepEqual(h.calls, { repick: 0, poolRescue: 0 }, 'no model call, no pool call');
  assert.deepEqual(h.lines, [], 'and nothing in the booth log');
});

// ── pick-anchor match: the #1124/#1187 cascade, unchanged ──────────────────

test('a pick-anchor match re-picks from the run when it can', async () => {
  const h = harness();
  const out = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, clash, sly) });
  assert.equal(out.kind, 'repicked');
  assert.notEqual(out.kind === 'repicked' && artistRootKey(out.song), artistRootKey(marvin));
  assert.equal(h.calls.poolRescue, 0, 'a landed re-pick never reaches the pool');
  assert.match(h.reasons[0], /pick cycle is anchored to/, 'the model names the captured anchor');
  assert.doesNotMatch(h.reasons[0], /immediately preceding|twice in a row|already on air/,
    'the prompt makes no claim that the anchor is still adjacent or on air');
});

test('a held pair-drain pick anchor triggers anchor wording without claiming adjacency or on-air state', async () => {
  const heads: Cand = { id: 'heads', title: "Heads We're Dancing", artist: 'Kate Bush' };
  const rejected: Cand = { id: 'rejected', title: 'Running Up That Hill', artist: 'Kate Bush' };
  const tea: Cand = { id: 'tea', title: 'Tea for Two', artist: 'Bill Stegmeyer and his Hot Eight' };
  const h = harness({ repick: () => tea });

  const out = await run(h, {
    song: rejected,
    pickAnchor: heads,
    seen: seenOf(rejected, tea),
    recentRoots: rootsOf('Kate Bush'),
  });

  assert.equal(out.kind, 'repicked');
  assert.equal(out.kind === 'repicked' && out.song.id, 'tea');
  assert.match(h.reasons[0], /pick cycle is anchored to/);
  assert.doesNotMatch(h.reasons[0], /immediately preceding|twice in a row|already on air/);
  assert.equal(h.events[0].cause, 'onair', 'the compatibility telemetry value is preserved');
  assert.equal(h.events[0].basis, 'pick-anchor', 'telemetry states what the legacy cause actually means');
});

test('a pick-anchor match with a single-artist run escalates to the pool, and a queued rescue fills the slot', async () => {
  const h = harness({ poolRescue: 'queued' });
  // The #1187 false negative: the run surfaced only the anchor artist (and the
  // collaboration they front, which is the same act) — that is NOT evidence
  // that the library has no one else.
  const out = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, marvinTammi) });
  assert.equal(out.kind, 'rescued', 'a rescued slot is a filled slot');
  assert.equal(h.calls.repick, 0, 'nothing to re-pick from');
  assert.deepEqual(h.rescueArgs, ['Marvin Gaye'], 'the pool is told which artist to avoid');
});

test('a pick-anchor match relaxes — loudly — only once the pool has nothing either', async () => {
  const h = harness({ poolRescue: 'empty' });
  const out = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin) });
  assert.equal(out.kind, 'kept');
  assert.equal(h.calls.poolRescue, 1);
  assert.equal(h.events.at(-1)?.relaxed, true, 'a repeat on air is never silent');
  assert.match(h.lines.at(-1)!, /relaxed/);
});

test('a failed pick-anchor re-pick still escalates to the pool', async () => {
  // The model was offered alternatives and declined to answer with one. For
  // an anchor match that is not the end of the cascade.
  const h = harness({ repick: () => null, poolRescue: 'queued' });
  const out = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, clash) });
  assert.equal(out.kind, 'rescued');
  assert.deepEqual(h.calls, { repick: 1, poolRescue: 1 });
});

test('a re-pick answering with an id it was not offered is refused', async () => {
  // z.enum constrains this by construction; the guard reads the id back out of
  // the NARROW map so it stays true if the schema ever loosens.
  const h = harness({ repick: () => beatles, poolRescue: 'empty' });
  const out = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, clash) });
  assert.equal(out.kind, 'kept', 'an off-list id is not a re-pick');
  assert.equal(h.calls.poolRescue, 1, 'and is treated as a failed re-pick');
});

for (const window of [0, 5]) {
  const pixies: Cand = { id: 'pixies', title: 'The Navajo Know', artist: 'Pixies' };
  const rejected: Cand = { id: 'rejected', title: 'Mr. Grieves', artist: 'Pixies • Black Francis' };
  const repeat: Cand = { id: 'repeat', title: 'Another track', artist: 'Pixies • Kim Deal' };
  const recentRoots = window ? rootsOf('Pixies', clash.artist) : new Set<string>();

  test(`overlapping credits cannot replace the anchor when the window is ${window}`, async () => {
    const h = harness({ repick: (alt) => {
      assert.deepEqual([...alt.keys()], [clash.id]);
      return clash;
    } });
    const out = await run(h, {
      song: rejected, pickAnchor: pixies, seen: seenOf(rejected, repeat, clash), recentRoots, window,
    });
    assert.equal(out.kind === 'repicked' && out.song.id, clash.id);
    assert.deepEqual(h.calls, { repick: 1, poolRescue: 0 });
    assert.equal(h.events.at(-1)?.recencyStarved, window > 0, 'only recency may relax');
  });

  test(`an anchor-only run reaches pool rescue with both credits when the window is ${window}`, async () => {
    const h = harness({ poolRescue: 'queued' });
    const out = await run(h, {
      song: rejected, pickAnchor: pixies, seen: seenOf(rejected, repeat), recentRoots, window,
    });
    assert.equal(out.kind, 'rescued');
    assert.deepEqual(h.calls, { repick: 0, poolRescue: 1 });
    assert.deepEqual(h.rescueArgs, [rejected.artist]);
    assert.deepEqual(h.rescueAnchors, [pixies.artist]);
  });

  test(`a constrained re-pick cannot answer with an excluded anchor credit at window ${window}`, async () => {
    const h = harness({ repick: () => repeat, poolRescue: 'queued' });
    const out = await run(h, {
      song: rejected, pickAnchor: pixies, seen: seenOf(rejected, repeat, clash), recentRoots, window,
    });
    assert.equal(out.kind, 'rescued');
    assert.deepEqual(h.calls, { repick: 1, poolRescue: 1 });
    assert.deepEqual(h.rescueAnchors, [pixies.artist]);
  });

  test(`both the solo rejected act and combined anchor stay excluded at window ${window}`, async () => {
    const blackFrancis: Cand = { id: 'black', title: 'Velvety', artist: 'Black Francis' };
    const h = harness({ repick: (alt) => {
      assert.deepEqual([...alt.keys()], [clash.id]);
      return clash;
    } });
    const out = await run(h, {
      song: pixies, pickAnchor: rejected, seen: seenOf(pixies, repeat, blackFrancis, clash),
      recentRoots, window,
    });
    assert.equal(out.kind === 'repicked' && out.song.id, clash.id);
  });
}

test('a credit changed during the constrained re-pick is checked against the anchor again', async () => {
  const candidate = { ...clash };
  const h = harness({ repick: () => {
    candidate.artist = 'Pixies • Kim Deal';
    return candidate;
  }, poolRescue: 'queued' });
  const out = await run(h, {
    song: { id: 'r', title: 'Rejected', artist: 'Pixies • Black Francis' },
    pickAnchor: { id: 'a', title: 'Anchor', artist: 'Pixies' },
    seen: seenOf(candidate), window: 0,
  });
  assert.equal(out.kind, 'rescued');
  assert.deepEqual(h.calls, { repick: 1, poolRescue: 1 });
});

// ── spacing: the #1406 cause, and the ways it must stay cheap ──────────────

test('a pick inside the window is re-picked away from — the reported bug', async () => {
  // Legal under the old guard: Marvin is not on air, he played three slots ago.
  const h = harness();
  const out = await run(h, {
    song: marvin, pickAnchor: beatles, seen: seenOf(marvin, sly),
    recentRoots: rootsOf('The Beatles', 'Marvin Gaye', 'The Clash'),
  });
  assert.equal(out.kind, 'repicked');
  assert.equal(out.kind === 'repicked' && out.song.id, 's1', 'and it lands on the one fresh artist');
  assert.match(h.reasons[0], /last few slots/, 'told in the SPACING wording, not the pick-anchor one');
  assert.equal(h.calls.poolRescue, 0);
});

test('without a fresh rescue, spacing yields when every alternative is also recent — no calls at all', async () => {
  const h = harness();
  const out = await run(h, {
    song: marvin, pickAnchor: beatles, seen: seenOf(marvin, sly),
    recentRoots: rootsOf('Marvin Gaye', 'Sly & the Family Stone'),
  });
  assert.equal(out.kind, 'kept', 'the original pick stands');
  assert.deepEqual(h.calls, { repick: 0, poolRescue: 0 }, 'spacing never buys latency it cannot spend');
  assert.equal(h.events.at(-1)?.reason, 'all-recent');
  assert.match(h.lines.at(-1)!, /no fresher artist/);
});

test('without a fresh rescue, spacing yields on a single-artist run and never takes the anchor\'s', async () => {
  const h = harness({ poolRescue: 'queued' });
  const out = await run(h, {
    song: marvin, pickAnchor: beatles, seen: seenOf(marvin, marvinTammi),
    recentRoots: rootsOf('Marvin Gaye'),
  });
  assert.equal(out.kind, 'kept');
  assert.deepEqual(h.calls, { repick: 0, poolRescue: 0 });
  assert.equal(h.events.at(-1)?.reason, 'no-other-artist');
});

test('a failed spacing re-pick keeps the pick and stops — this is the cost guarantee', async () => {
  // The one that would silently regress into a second model call per pick if
  // the two causes were ever merged back together.
  const h = harness({ repick: () => null, poolRescue: 'queued' });
  const out = await run(h, {
    song: marvin, pickAnchor: beatles, seen: seenOf(marvin, sly),
    recentRoots: rootsOf('Marvin Gaye'),
  });
  assert.equal(out.kind, 'kept');
  assert.equal(h.calls.repick, 1, 'it tried once');
  assert.equal(h.calls.poolRescue, 0, 'and never escalated a preference to the pool');
  assert.equal(h.events.at(-1)?.reason, 'repick-failed');
});

// ── the fresh-only pool rescue (#2688) ─────────────────────────────────────

type RescueAnswer = 'queued' | 'empty' | 'collision';
function freshRescue(answer: RescueAnswer, held: FreshRescueStandDown | null = null) {
  const args: string[][] = [];
  return {
    args,
    dep: { standDown: () => held, pick: async (...credits: [string, string]) => { args.push(credits); return answer; } },
  };
}
// Marvin two slots back, Sly eleven: with no fresh artist the swap takes Sly.
const spacedRun = (h: ReturnType<typeof harness>, rescue: ReturnType<typeof freshRescue>, seen = seenOf(marvin, sly)) =>
  runArtistGuard<Cand>({
    song: marvin, object: { id: marvin.id }, pickAnchor: beatles, seen, window: 12,
    recentRoots: rootsOf('The Beatles', 'Marvin Gaye', 'Sly & the Family Stone'),
    recentDistances: new Map([[artistRootKey(beatles), 1], [artistRootKey(marvin), 2], [artistRootKey(sly), 11]]),
    ...h.deps, freshRescue: rescue.dep,
  });

for (const [name, seen] of [['all-recent', seenOf(marvin, sly)], ['single-artist', seenOf(marvin, marvinTammi)]] as const) {
  test(`a ${name} run takes the pool's fresh artist before any swap`, async () => {
    const h = harness();
    const rescue = freshRescue('queued');
    const out = await spacedRun(h, rescue, seen);
    assert.equal(out.kind, 'rescued');
    assert.deepEqual(rescue.args, [['Marvin Gaye', 'The Beatles']], 'asked once, avoiding the pick and the anchor');
    assert.deepEqual(h.calls, { repick: 0, poolRescue: 0 });
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].reason, 'fresh-pool-rescue');
    assert.equal(h.events[0].cause, 'recent');
    assert.equal(h.events[0].relaxed, false);
    assert.match(h.lines.at(-1)!, /avoided — no fresher artist .* fallback pool instead/);
  });
}

for (const answer of ['empty', 'collision'] as const) {
  test(`a fresh rescue that comes back ${answer} falls through to the least-recent swap, else the pick`, async () => {
    const h = harness();
    const rescue = freshRescue(answer);
    const swapped = await spacedRun(h, rescue);
    assert.equal(swapped.kind === 'repicked' && swapped.song.id, sly.id);
    assert.equal(h.events.at(-1)?.swapped, 'least-recent');
    assert.equal(h.events.at(-1)?.poolRescue, answer);

    const kept = await spacedRun(h, rescue, seenOf(marvin));
    assert.equal(kept.kind, 'kept');
    assert.equal(h.events.at(-1)?.reason, 'no-other-artist');
    assert.equal(h.events.at(-1)?.poolRescue, answer);
    assert.equal(rescue.args.length, 2, 'once per pick');
    assert.deepEqual(h.calls, { repick: 0, poolRescue: 0 });
  });
}

test('a held rescue never reaches the pool, and the event says why', async () => {
  for (const held of ['model-failed', 'little-runway'] as const) {
    const h = harness();
    const rescue = freshRescue('queued', held);
    const out = await spacedRun(h, rescue);
    assert.equal(out.kind === 'repicked' && out.song.id, sly.id);
    assert.deepEqual(rescue.args, []);
    assert.equal(h.events.at(-1)?.poolRescue, held);
  }
});

test('a run with a fresher artist re-picks from it, and a failed re-pick still asks no pool', async () => {
  const h = harness({ repick: () => null });
  const rescue = freshRescue('queued');
  const out = await spacedRun(h, rescue, seenOf(marvin, clash));
  assert.equal(out.kind, 'kept');
  assert.equal(h.events.at(-1)?.reason, 'repick-failed');
  assert.deepEqual(rescue.args, []);
});

test('freshRescueStandDown: a failed model or the hard deadline holds it, an unknown clock does not', () => {
  assert.equal(freshRescueStandDown({ modelFailed: true, remainingSec: 200 }), 'model-failed');
  assert.equal(freshRescueStandDown({ modelFailed: false, remainingSec: HARD_DEADLINE_SEC - 1 }), 'little-runway');
  assert.equal(freshRescueStandDown({ modelFailed: false, remainingSec: HARD_DEADLINE_SEC }), null);
  assert.equal(freshRescueStandDown({ modelFailed: false, remainingSec: null }), null);
});

// ── the two fixes are one mechanism ────────────────────────────────────────

test('a name variant of the anchor act is caught as a pick-anchor match', async () => {
  // The reported bypass: "The Jimi Hendrix Experience" straight into "Jimi
  // Hendrix". Different raw tags, one artist — and before #1406 the guard was
  // blind to it because the root keys differed.
  const hendrixBand: Cand = { id: 'h1', title: 'Foxy Lady', artist: 'The Jimi Hendrix Experience' };
  const hendrixSolo: Cand = { id: 'h2', title: 'Angel', artist: 'Jimi Hendrix' };
  const h = harness();
  const out = await run(h, { song: hendrixSolo, pickAnchor: hendrixBand, seen: seenOf(hendrixSolo, clash) });
  assert.equal(out.kind, 'repicked');
  assert.equal(out.kind === 'repicked' && out.song.id, 'c1');
});

test('the window is off but a pick-anchor match still guards — 0 is not "no guard"', async () => {
  const h = harness();
  const spaced = await run(h, { song: marvin, pickAnchor: beatles, seen: seenOf(marvin, sly), recentRoots: new Set(), window: 0 });
  assert.equal(spaced.kind, 'none', 'spacing is off');

  const adjacent = await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, sly), recentRoots: new Set(), window: 0 });
  assert.equal(adjacent.kind, 'repicked', 'pick-anchor protection is not operator-disableable');
});

test('an untagged pick is never guarded on either cause', async () => {
  const untagged: Cand = { id: 'u1', title: 'Unknown', artist: '' };
  const h = harness();
  const out = await run(h, { song: untagged, pickAnchor: marvin, seen: seenOf(untagged, marvin), recentRoots: rootsOf('Marvin Gaye') });
  assert.equal(out.kind, 'none', 'no artist is not evidence of a repeat');
});

// ── telemetry ──────────────────────────────────────────────────────────────

test('every firing names its cause and window, so the two are separable in the log', async () => {
  const h = harness();
  await run(h, { song: marvin, pickAnchor: marvin, seen: seenOf(marvin, clash) });
  assert.equal(h.events[0].cause, 'onair');
  assert.equal(h.events[0].basis, 'pick-anchor');

  const h2 = harness();
  await run(h2, {
    song: marvin, pickAnchor: beatles, seen: seenOf(marvin, sly),
    recentRoots: rootsOf('Marvin Gaye'), window: 9,
  });
  assert.equal(h2.events[0].cause, 'recent');
  assert.equal(h2.events[0].basis, 'recent-window');
  assert.equal(h2.events[0].window, 9, 'the configured window rides the event');
});

// ── a listener request's stand-in (#1979) ──────────────────────────────────

test('with no pick anchor only spacing can fire, and an exempt candidate is still offered', async () => {
  // The request path's shape: a stand-in by a recently-heard artist, no
  // anchor (so never the pool rescue — a pool pick is not the listener's
  // request), and the listener's own ask exempt from the narrowing.
  const offered: string[][] = [];
  const h = harness({ repick: (alt) => { offered.push([...alt.keys()].sort()); return alt.get('c1') ?? null; } });
  const out = await runArtistGuard<Cand>({
    song: marvin, object: { id: marvin.id }, pickAnchor: null,
    seen: seenOf(marvin, clash, sly),
    recentRoots: rootsOf('Marvin Gaye', 'The Clash'),
    window: 5,
    exempt: (s) => s.id === 'c1',
    ...h.deps,
  });
  assert.equal(out.kind, 'repicked');
  assert.equal(out.kind === 'repicked' && out.song.id, 'c1');
  assert.deepEqual(offered, [['c1', 's1']], 'the recent but exempt candidate is offered beside the fresh one');
  assert.equal(h.calls.poolRescue, 0);
  assert.equal(h.events.at(-1)?.cause, 'recent');

  const idle = harness({ poolRescue: 'queued' });
  const kept = await runArtistGuard<Cand>({
    song: marvin, object: { id: marvin.id }, pickAnchor: null,
    seen: seenOf(marvin, marvinTammi), recentRoots: rootsOf('Marvin Gaye'), window: 5, ...idle.deps,
  });
  assert.equal(kept.kind, 'kept', 'a single-artist run yields');
  assert.deepEqual(idle.calls, { repick: 0, poolRescue: 0 });
});
