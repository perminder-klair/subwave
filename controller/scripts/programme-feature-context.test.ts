// Pins the programme-only prompt packet: it carries an allowlisted station view,
// never a full episode brief or a placed feature's stale now-playing track.

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = await mkdtemp(join(tmpdir(), 'subwave-programme-feature-context-'));
process.env.STATE_DIR = root;
const { buildProgrammeFeatureEvidence } = await import('../src/broadcast/programme-feature-context.js');
const { newPlacement, withPlacement } = await import('../src/broadcast/placed-line.js');
after(() => removeTempDir(root));

const track = (id: string) => ({
  id,
  title: `Title ${id}`,
  artist: `Artist ${id}`,
  album: `Album ${id}`,
  year: 2000,
  secret: 'must-not-copy',
});

function fakeQueue() {
  const previous = { qid: 'previous', track: track('previous') };
  const current = { qid: 'current', track: track('current') };
  const next = { qid: 'next', track: track('next'), aiPicked: true };
  return {
    current,
    history: [previous],
    upcoming: [next],
    qidOf: (item: { qid?: string }) => item.qid,
  } as never;
}

const args = {
  show: { id: 'show-1', name: 'Show one', topic: 'A standing brief' },
  featureTopic: 'A local feature',
  angle: 'A grounded angle',
};

test('the programme packet carries current/previous/next and an allowlisted shape', () => {
  const packet = buildProgrammeFeatureEvidence(fakeQueue(), {} as never, args);
  assert.equal(packet.tracks.current?.id, 'current');
  assert.equal(packet.tracks.previous?.id, 'previous');
  assert.equal(packet.tracks.next?.id, 'next');
  assert.equal(packet.queue.nextOrigin, 'ai');
  assert.equal('secret' in (packet.tracks.current || {}), false);
});

test('a placed feature withholds the live track and names its queued target as next', async () => {
  const placement = newPlacement('next', 'segment');
  await withPlacement(placement, async () => {
    const packet = buildProgrammeFeatureEvidence(fakeQueue(), {} as never, args);
    assert.equal(packet.tracks.current, null);
    assert.equal(packet.tracks.next?.id, 'next');
  });
});

test('the empty packet is bounded and still carries no untrusted web payload', () => {
  const queue = { current: null, history: [], upcoming: [], qidOf: () => '' } as never;
  const packet = buildProgrammeFeatureEvidence(queue, {} as never, args);
  assert.equal(packet.tracks.current, null);
  assert.equal(packet.tracks.previous, null);
  assert.equal(packet.tracks.next, null);
  assert.equal(JSON.stringify(packet).includes('uncertainties'), false);
});

test('the programme packet contains only the speakable episode view', () => {
  const packet = buildProgrammeFeatureEvidence(fakeQueue(), {} as never, {
    ...args,
    episodeBrief: {
      version: 1, formatKind: 'bez-granits-dossier', topic: 'A topic',
      mainQuestion: 'A question?', blocks: ['one', 'two', 'three'],
      uncertainties: ['secret uncertainty'], openingHook: 'secret hook',
      closingCallback: 'secret callback', facts: [{ ref: 'show.name', text: 'Show name is safe' }],
      occurrenceId: null, preparationStamp: null,
    } as never,
  });
  const rendered = JSON.stringify(packet);
  assert.match(rendered, /Show name is safe/);
  assert.doesNotMatch(rendered, /show\.name|secret uncertainty|secret hook|secret callback|openingHook|uncertainties/i);
});
