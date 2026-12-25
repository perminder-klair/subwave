// The wizard's music step against the station's saved selection (#1827
// review): choosing Navidrome on a router station used to store credentials
// and leave the station on the router, while Review said "Navidrome". And a
// re-run that changed nothing switched a combined station to Navidrome alone.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasMusic, hasOwnCard, musicFailed, musicFromSaved, musicSaveBody, musicUnchanged, type WizardMusic } from './wizardMusic';

const unread: WizardMusic = { mode: 'navidrome', merge: false, sources: [], label: '', secretKeys: [], saved: null };
const creds = { url: 'http://nd:4533', user: 'u', pass: 'p' };
const blank = { url: '', user: '', pass: '' };
const onFile = { url: 'http://nd:4533', user: 'u' };
const jf = { plugin: 'jellyfin', config: { url: 'http://jf' }, secretsSet: ['apiKey'] };
const plex = { plugin: 'plex', config: { url: 'http://px' }, secretsSet: ['token'] };
const nd = { plugin: 'navidrome', config: { url: 'http://nd' }, secretsSet: ['password'] };

test('a station on one router source opens on it, and going through sends nothing', () => {
  const m = musicFromSaved({ mode: 'router', merge: false, sources: [jf] }, null);
  assert.equal(m.mode, 'router');
  assert.deepEqual(m.sources, [jf]);
  assert.equal(m.label, 'jellyfin');
  assert.deepEqual(musicSaveBody(m, blank, null), {});
  assert.equal(hasOwnCard(m.saved), false);
});

test('a changed setting or a typed secret is sent', () => {
  const m = musicFromSaved({ mode: 'router', merge: false, sources: [jf] }, null);
  const typed = { ...m, sources: [{ ...jf, config: { ...jf.config, apiKey: 'new' } }] };
  assert.deepEqual(musicSaveBody(typed, blank, null), {
    music: { mode: 'router', merge: false, sources: [{ plugin: 'jellyfin', config: { url: 'http://jf', apiKey: 'new' } }] },
  });
});

test('a combined station is kept by going through, and left by picking one source', () => {
  const m = musicFromSaved({ mode: 'router', merge: true, sources: [jf, plex] }, null);
  assert.equal(m.label, 'jellyfin + plex');
  assert.equal(hasOwnCard(m.saved), true);
  assert.deepEqual(musicSaveBody(m, blank, null), {});
  assert.deepEqual(musicSaveBody({ ...m, merge: false, sources: [jf] }, blank, null), {
    music: { mode: 'router', merge: false, sources: [{ plugin: 'jellyfin', config: { url: 'http://jf' } }] },
  });
});

test('Navidrome through the router is not the Navidrome card, which is the direct connection', () => {
  const m = musicFromSaved({ mode: 'router', merge: false, sources: [nd] }, null);
  assert.equal(hasOwnCard(m.saved), true);
  assert.deepEqual(musicSaveBody(m, blank, null), {});
});

test('choosing Navidrome on a router station switches it back', () => {
  const m = musicFromSaved({ mode: 'router', merge: false, sources: [jf] }, null);
  const chosen: WizardMusic = { ...m, mode: 'navidrome', label: '', secretKeys: [] };
  assert.deepEqual(musicSaveBody(chosen, creds, null), { navidrome: creds, music: { mode: 'navidrome' } });
  // On the login already on file, only the switch is news.
  assert.deepEqual(musicSaveBody(chosen, { ...onFile, pass: '' }, onFile), { music: { mode: 'navidrome' } });
});

test('a Navidrome station sends its credentials only when they changed', () => {
  const m = musicFromSaved({ mode: 'navidrome', merge: false, sources: [] }, null);
  assert.deepEqual(musicSaveBody(m, creds, null), { navidrome: creds });
  assert.deepEqual(musicSaveBody(m, { ...onFile, pass: '' }, onFile), {});
  assert.deepEqual(musicSaveBody(m, creds, onFile), { navidrome: creds });
  // And when the saved selection could not be read.
  assert.deepEqual(musicSaveBody(unread, creds, null), { navidrome: creds });
});

test('a station has music when its login is complete, the password on file included', () => {
  assert.equal(hasMusic(unread, blank, null), false);
  assert.equal(hasMusic(unread, { ...creds, pass: '' }, null), false);
  assert.equal(hasMusic(unread, creds, null), true);
  assert.equal(hasMusic(unread, { ...onFile, pass: '' }, onFile), true);
  assert.equal(hasMusic({ ...unread, mode: 'router', sources: [jf] }, blank, null), true);
});

test('what the station plays from already is told apart from a change', () => {
  const direct = musicFromSaved({ mode: 'navidrome', merge: false, sources: [] }, null);
  const kept = { ...onFile, pass: '' };
  assert.equal(musicUnchanged(direct, kept, onFile), true);
  assert.equal(musicUnchanged(direct, { ...kept, url: 'http://other:4533' }, onFile), false);
  // The login on file, but the station plays from Jellyfin: going back to it is a change.
  const routed = musicFromSaved({ mode: 'router', merge: false, sources: [jf] }, null);
  assert.equal(musicUnchanged(routed, blank, null), true);
  assert.equal(musicUnchanged({ ...routed, mode: 'navidrome' }, kept, onFile), false);
});

test('a failed Navidrome test counts only while the station goes on with Navidrome', () => {
  assert.equal(musicFailed(unread, { ok: false }), true);
  assert.equal(musicFailed(unread, { ok: true }), false);
  assert.equal(musicFailed(unread, { ok: null }), false);
  assert.equal(musicFailed({ ...unread, mode: 'router', sources: [jf] }, { ok: false }), false);
});
