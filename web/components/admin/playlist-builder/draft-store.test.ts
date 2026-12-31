import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRAFT_KEY, clearDraft, loadDraft, parseDraft, saveDraft } from './draft-store';
import type { DraftStorage, StoredDraft } from './draft-store';
import { RECIPE_DEFAULTS } from './recipe';

function memory(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: k => { data.delete(k); },
  };
}

const draft: StoredDraft = {
  name: 'Late Drive',
  description: 'night roads',
  tracks: [{
    id: 't1', title: 'One', artist: 'Act', album: 'Record', durationSec: 200, year: 1999, genre: 'house',
    energy: 'low', moods: ['warm'], instrumental: true, bpm: 122, key: '8A', blocked: null,
  }],
  existingId: 'pl-1',
  isPublic: false,
  keepInSync: true,
  perSyncCap: 10,
  recipe: { ...RECIPE_DEFAULTS, prompt: 'night roads', moods: ['warm'] },
  seedArtist: 'Act',
  savedSig: 'Late Drive\nt1',
  at: '2026-12-14T10:00:00.000Z',
};

test('a draft survives the trip through storage', () => {
  const storage = memory();
  assert.equal(loadDraft(storage), null);
  assert.equal(saveDraft(draft, storage), true);
  assert.deepEqual(loadDraft(storage), draft);
  clearDraft(storage);
  assert.equal(loadDraft(storage), null);
});

test('anything unreadable is no draft, never a broken page', () => {
  for (const raw of [null, '', 'not json', '42', '[]', '{}', '{"tracks":"many"}', '{"tracks":[]}', '{"tracks":[{"title":"no id"}]}']) {
    assert.equal(parseDraft(raw), null, String(raw));
  }
});

test('a draft from an older build reads with the rail\'s defaults underneath', () => {
  const old = parseDraft(JSON.stringify({ tracks: [{ id: 't1' }, null, { id: '' }], recipe: { prompt: 'x' }, isPublic: 'yes' }));
  assert.ok(old);
  assert.equal(old.tracks.length, 1, 'rows without an id are dropped');
  assert.deepEqual(old.tracks[0], {
    id: 't1', title: '', artist: '', album: undefined, durationSec: 0, year: null, genre: null,
    energy: null, moods: [], instrumental: null, bpm: null, key: null, blocked: null,
  });
  assert.equal(old.recipe.prompt, 'x');
  assert.equal(old.recipe.lengthUnit, 'tracks', 'a field the rail gained since');
  assert.equal(old.name, '');
  assert.equal(old.isPublic, true);
  assert.equal(old.keepInSync, false);
  assert.equal(old.perSyncCap, 25);
  assert.equal(old.savedSig, null);
  assert.equal(old.existingId, undefined);
});

test('a browser that refuses the write loses the draft, not the page', () => {
  const full: DraftStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('quota'); },
    removeItem: () => { throw new Error('blocked'); },
  };
  assert.equal(saveDraft(draft, full), false);
  assert.equal(loadDraft(full), null);
  assert.doesNotThrow(() => clearDraft(full));
  assert.equal(saveDraft(draft, null), false);
  const storage = memory();
  assert.equal(saveDraft({ ...draft, tracks: Array.from({ length: 2001 }, () => draft.tracks[0]!) }, storage), false);
  assert.equal(storage.data.has(DRAFT_KEY), false);
});
