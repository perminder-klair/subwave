// Pins the programme-only local evidence adapter: it may carry observed local
// facts, never arbitrary web/source payloads or a placed feature's stale
// now-playing track.

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = await mkdtemp(join(tmpdir(), 'subwave-programme-feature-context-'));
process.env.STATE_DIR = root;
const {
  buildProgrammeFeatureEvidence,
  hasProgrammeFeatureEvidence,
  programmeFeatureSourceData,
} = await import('../src/broadcast/programme-feature-context.js');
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
  assert.equal(hasProgrammeFeatureEvidence(packet), true);
});

test('a placed feature withholds the live track and names its queued target as next', async () => {
  const placement = newPlacement('next', 'segment');
  await withPlacement(placement, async () => {
    const packet = buildProgrammeFeatureEvidence(fakeQueue(), {} as never, args);
    assert.equal(packet.tracks.current, null);
    assert.equal(packet.tracks.next?.id, 'next');
  });
});

test('skill-local metadata is bounded and raw web payload is not copied', () => {
  const base = buildProgrammeFeatureEvidence(fakeQueue(), {} as never, args);
  const packet = programmeFeatureSourceData(base, {
    found: false,
    clubMeta: { year: 2000, nested: { note: 'local'.repeat(200) } },
    webAnswer: 'must not become local evidence',
    webSources: [{ title: 'must not become local evidence' }],
  });
  assert.ok(packet?.skillLocal?.clubMeta);
  assert.equal(JSON.stringify(packet).includes('must not become local evidence'), false);
  assert.ok(String((packet!.skillLocal!.clubMeta as any).nested.note).length <= 600);
});

test('show metadata alone does not claim that usable local evidence exists', () => {
  const queue = { current: null, history: [], upcoming: [], qidOf: () => '' } as never;
  const packet = buildProgrammeFeatureEvidence(queue, {} as never, args);
  assert.equal(hasProgrammeFeatureEvidence(packet), false);
  assert.equal(programmeFeatureSourceData(packet, { found: false }), null);
  assert.equal(
    programmeFeatureSourceData(packet, { found: false, metadata: { fetchedSnippet: 'external text' } }),
    null,
    'a generic web response metadata field is never treated as station-local evidence',
  );
});
