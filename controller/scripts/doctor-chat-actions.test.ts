// What DJ Doc can do to the station: the desk and one setting at a time (#2792).
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(path.join(tmpdir(), 'subwave-doctor-chat-actions-'));

const settings = await import('../src/settings.js');
await settings.load();
const { CHAT_ACTIONS, chatAction } = await import('../src/doctor/chat/actions.js');
const { StationRefused } = await import('../src/doctor/chat/station.js');
const { asTypeOf } = await import('../src/doctor/chat/settings-action.js');
const { SETTING_ROWS, readSetting } = await import('../src/doctor/chat/settings-map.js');

function station(gets: Record<string, unknown> = {}, onSend?: (path: string, body: any) => unknown) {
  const sent: Array<[string, any]> = [];
  return {
    sent,
    get: async (p: string) => gets[p.split('?')[0]] ?? {},
    send: async (_m: string, p: string, body?: any) => { sent.push([p, body]); return onSend?.(p, body) ?? { ok: true }; },
  };
}
const act = (name: string) => chatAction(name)!;

test('only queueing a track runs without a press', () => {
  assert.deepEqual(CHAT_ACTIONS.filter((a) => a.risk === 'now').map((a) => a.hint.name), ['queue_track', 'take_note']);
});

test('a track is queued only when the library knows that id, and never off the never-play list', async () => {
  const row = { id: 'a1', title: 'Teardrop', artist: 'Massive Attack', duration: 330 };
  const s = station({ '/dj/track/a1': { track: row }, '/dj/track/b2': { track: { id: 'b2', title: 'Teardrop', blockedBy: 'artist' } } },
    () => ({ track: row, queuePosition: 0 }));
  const p = await act('queue_track').propose({ id: 'a1', title: 'Teardrop' }, s);
  assert.match(await act('queue_track').run(p.params, s), /Teardrop.*Massive Attack.*in the queue/);
  assert.deepEqual(s.sent, [['/dj/queue-track', row]], 'the whole library row is sent, not what the model typed');
  await assert.rejects(act('queue_track').propose({ id: 'made-up', title: 'Teardrop' }, s), /Search the library again/);
  await assert.rejects(act('queue_track').propose({ id: 'b2', title: 'Teardrop' }, s), /never-play/);
});

test('a track is read by its id: a long title, a mixed-up one and a music server that is down', async () => {
  const long = `Suite ${'and movement '.repeat(20)}`;
  const s = station({ '/dj/track/l1': { track: { id: 'l1', title: long, artist: 'X' } }, '/dj/track/s1': { track: { id: 's1', title: '…', artist: 'X' } } });
  assert.match((await act('queue_track').propose({ id: 'l1', title: `${long.slice(0, 119)}…` }, s)).title, /Suite/);
  await act('queue_track').propose({ id: 's1', title: '…' }, s);
  await assert.rejects(act('queue_track').propose({ id: 'l1', title: 'Teardrop' }, s), /Search the library again/);
  const failing = (err: Error) => ({ ...s, get: async () => { throw err; } });
  await assert.rejects(act('queue_track').propose({ id: 'l1', title: 'x' }, failing(new StationRefused(404, 'gone'))), /Search the library again/);
  await assert.rejects(act('queue_track').propose({ id: 'l1', title: 'x' }, failing(new StationRefused(500, 'music server is down'))), /music server is down/);
});

test('a skip names the track on air, so it can never end a later one', async () => {
  const s = station({ '/state': { current: { subsonic_id: 'a1', title: 'Teardrop', artist: 'Massive Attack' } } });
  const p = await act('skip_track').propose({}, s);
  assert.match(p.title, /Teardrop/);
  await act('skip_track').run(p.params, s);
  assert.deepEqual(s.sent, [['/dj/skip', { expectId: 'a1' }]]);
  await assert.rejects(act('skip_track').propose({}, station()), /nothing to skip/);
});

test('the card for a spoken line shows the words that air', async () => {
  const s = station();
  const p = await act('say_on_air').propose({ text: 'Back in five', mode: 'exact' }, s);
  assert.match(p.detail, /“Back in five”/);
  await act('say_on_air').run(p.params, s);
  assert.deepEqual(s.sent, [['/dj/say', { text: 'Back in five', mode: 'raw' }]]);
});

test('a skill has to exist and be ready, and one with nothing to say is not called done', async () => {
  const s = station({ '/dj/skills': { skills: [{ name: 'news', label: 'News', ready: true }, { name: 'gigs', label: 'Gigs', ready: false }] } },
    () => ({ ok: true, aired: false, reason: 'no fresh headlines' }));
  const p = await act('run_skill').propose({ skill: 'News' }, s);
  await assert.rejects(act('run_skill').run(p.params, s), /no fresh headlines/);
  await assert.rejects(act('run_skill').propose({ skill: 'gigs' }, s), /Name one of these skills: news\./);
});

test('every setting he can see can be saved on its own, touching nothing it should not', async () => {
  const before = settings.get();
  for (const row of SETTING_ROWS) {
    const value = readSetting(before, row.key);
    if (value === undefined) continue;
    const patch = row.key.split('.').reduceRight<any>((inner, k) => ({ [k]: inner }), value);
    const { saved } = await settings.prepareUpdate(patch);
    assert.deepEqual(saved, JSON.parse(JSON.stringify(before)), `saving ${row.key} unchanged moved something`);
  }
});

test('a setting card shows before and after, and is refused once the setting has moved', async () => {
  const live = station({}, async (_p, body) => settings.update(body));
  const change = act('change_setting');
  const before = readSetting(settings.get(), 'llm.noRepeatWindow') as number;
  const p = await change.propose({ key: 'llm.noRepeatWindow', value: String(before + 5) }, live);
  assert.deepEqual(p.changes, [{ label: 'No-repeat window', before: String(before), after: String(before + 5) }]);
  assert.equal(readSetting(settings.get(), 'llm.noRepeatWindow'), before, 'a proposal saves nothing');
  await change.run(p.params, live);
  assert.equal(readSetting(settings.get(), 'llm.noRepeatWindow'), before + 5);
  await assert.rejects(change.run(p.params, live), /has changed since/);
});

test('a setting off the list, a refused value and a save the station drops are all said', async () => {
  const change = act('change_setting');
  await assert.rejects(change.propose({ key: 'llm.apiKey', value: 'x' }, station()), /not a setting you can change/);
  await assert.rejects(change.propose({ key: 'djBehaviour.releaseYearMentions', value: 'always' }, station()), /regular, occasional or rare/);
  await assert.rejects(change.propose({ key: 'tts.enabled', value: 7 }, station()), /on or off/);
  const p = await change.propose({ key: 'tts.enabled', value: 'off' }, station());
  await assert.rejects(change.run(p.params, station({}, () => ({ saved: settings.get() }))), /kept DJ speech as it was/);
});

test('values take the type the setting has', () => {
  assert.equal(asTypeOf(5, '7'), 7);
  assert.equal(asTypeOf(true, 'off'), false);
  assert.throws(() => asTypeOf(5, ''), /number/);
  assert.throws(() => asTypeOf(5, true), /number/);
});
