import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-recording-identity-'));
process.env.STATE_DIR = root;
const notes = await import('../src/sleeve-notes/db.js');
const repo = await import('../src/sleeve-notes/research-repository.js');
const { cacheConnectionLibraryTracks } = await import('../src/sleeve-notes/library-connections.js');
const { lookupCanonicalRecording } = await import('../src/music/musicbrainz.js');
const tagged = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const canonical = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const input = {localTrackId:'track',title:'Example',artist:'Example Band',releaseTitle:'Original',
  musicbrainzRecordingId:null,source:'queue' as const,priority:1};
function scan() {
  cacheConnectionLibraryTracks(notes.open(), [{id:'track',title:input.title,artist:input.artist,
    album:input.releaseTitle,musicbrainzId:tagged}], 'scan');
}
function admit() { repo.admitLocalEncounterInDatabase(notes.open(), input); }
beforeEach(() => {
  notes.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(notes.DB_PATH + suffix, {force:true});
});
after(async () => { notes.close(); await removeTempDir(root); });

test('catalogue-first and encounter-first both use the tagged recording', () => {
  scan(); admit();
  assert.equal(repo.localAttachmentForMatch('track')?.musicbrainzRecordingId, tagged);
  repo.retainCanonicalMusicBrainzMatchInDatabase(notes.open(), 'track',
    {id:canonical,title:input.title,artist:null,releases:[]});
  scan(); admit();
  assert.equal(repo.localAttachmentForMatch('track')?.musicbrainzRecordingId, tagged);
  repo.admitLocalEncounterInDatabase(notes.open(), {...input,localTrackId:'second'});
  cacheConnectionLibraryTracks(notes.open(), [{id:'second',title:input.title,artist:input.artist,
    album:input.releaseTitle,musicbrainzId:tagged}], 'scan');
  assert.equal(repo.localAttachmentForMatch('second')?.musicbrainzRecordingId, tagged);
});

test('unchanged catalogue scan invalidates a conflicting legacy attachment without deleting research', () => {
  scan(); admit();
  repo.retainCanonicalMusicBrainzMatchInDatabase(notes.open(), 'track',
    {id:other,title:input.title,artist:null,releases:[]});
  notes.open().prepare('UPDATE sleeve_local_attachments SET musicbrainz_recording_id=? WHERE local_track_id=?').run(other,'track');
  scan();
  const row = notes.open().prepare('SELECT recording_id,match_state,musicbrainz_recording_id FROM sleeve_local_attachments').get();
  assert.deepEqual(row, {recording_id:null,match_state:'unmatched',musicbrainz_recording_id:tagged});
  assert.equal((notes.open().prepare('SELECT COUNT(*) n FROM sleeve_recordings').get() as {n:number}).n, 1);
});

test('equal exact-name results are ambiguous and never selected by search order', async () => {
  const original = globalThis.fetch;
  const candidate = (id:string) => ({id,title:input.title,score:100,'artist-credit':[{name:input.artist}]});
  try {
    globalThis.fetch = async () => Response.json({recordings:[candidate(other),candidate(tagged)]});
    assert.equal(await lookupCanonicalRecording({title:input.title,artist:input.artist}), null);
  } finally { globalThis.fetch = original; }
});
