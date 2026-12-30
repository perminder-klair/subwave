// What the wizard does with the saved station (#2787): it is read once, never
// written over an answer, and a re-run saves only what was changed in it.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mountHook, settle, until, type HookRoot } from '../../scripts/test-utils/hook-root';
import type { WizardController } from './useWizard';

const g = globalThis as unknown as Record<string, unknown>;
const stored = new Map<string, string>([['subwave_admin_auth', 'token']]);
g.btoa ??= (s: string) => Buffer.from(s).toString('base64');
// What this tab keeps across a reload.
const tab = new Map<string, string>();
for (const [name, store] of [['localStorage', stored], ['sessionStorage', tab]] as const) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
}

const SAVED = {
  station: 'SUB/WAVE',
  timezone: '',
  activePersonaId: 'marlowe',
  weather: { locationName: 'Punjab', lat: 30.7333, lng: 76.7794 },
  llm: { provider: 'ollama', model: 'saved-model' },
  tts: { defaultEngine: 'piper' },
  personas: [],
};

let hits: Record<string, number> = {};
// Replaced by a test that needs /settings to answer late, or to refuse.
let answerSettings: () => Promise<Response>;
let musicSource: Record<string, unknown>;
// What either Navidrome test answers.
let navidromeTest: Record<string, unknown> = {};
// The last POST /onboarding/save, and what it answers.
interface SaveBody {
  station?: string;
  llm?: { provider: string; model: string };
  tts?: unknown;
  apiKeys?: Record<string, string>;
}
let sent: SaveBody | null = null;
let answerSave: () => Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const path = String(url).replace(/^.*\/api/, '');
  hits[path] = (hits[path] ?? 0) + 1;
  if (path === '/settings') return answerSettings();
  if (path === '/settings/music-source') return json(musicSource);
  if (path.includes('navidrome')) return json(navidromeTest);
  if (path === '/onboarding/save') {
    sent = JSON.parse(String(init?.body));
    return answerSave();
  }
  return json({});
}) as typeof fetch;

// The hook's answer from its latest render.
let w: WizardController;
let root: HookRoot<boolean>;

async function open(fresh: boolean): Promise<void> {
  const { useWizard } = await import('./useWizard');
  root = await mountHook((f) => { w = useWizard(false, f); }, fresh);
}

// What DjStep's Next does.
const answerStation = () => {
  w.patch((d) => ({
    dj: { ...d.dj, stationName: 'Inkwell FM', locationName: 'Leeds', lat: '53.8', lng: '-1.55', personaId: 'wren', personaName: 'Wren' },
  }));
  w.next();
};
const station = () => {
  const { stationName, locationName, personaId, personaName } = w.data.dj;
  return { stationName, locationName, personaId, personaName };
};
const INKWELL = { stationName: 'Inkwell FM', locationName: 'Leeds', personaId: 'wren', personaName: 'Wren' };

beforeEach(() => {
  tab.clear();
  hits = {};
  answerSettings = async () => json({ values: SAVED });
  musicSource = { mode: 'navidrome', merge: false, sources: [], router: null };
  sent = null;
  answerSave = async () => json({ ok: true });
});
afterEach(async () => {
  await root.unmount();
});

test('the saved station is read once, not after every render', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead);
  await settle();
  assert.deepEqual(hits, { '/settings': 1, '/settings/music-source': 1 });
});

test('Next then Back keeps the name, the place and the DJ', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead);
  answerStation();
  await until('the music step', () => w.step === 'navidrome');
  await settle();
  assert.deepEqual(station(), INKWELL);
  w.back();
  await until('the station step', () => w.step === 'dj');
  await settle();
  assert.deepEqual(station(), INKWELL);
});

test('a re-run keeps a newly chosen brain and voice', async () => {
  await open(false);
  await until('the saved station', () => w.stationRead);
  assert.equal(w.data.llm.model, 'saved-model');
  w.patch((d) => ({ llm: { ...d.llm, provider: 'openai', model: 'picked' }, tts: { ...d.tts, defaultEngine: 'kokoro' } }));
  await settle();
  assert.equal(w.data.llm.provider, 'openai');
  assert.equal(w.data.llm.model, 'picked');
  assert.equal(w.data.tts.defaultEngine, 'kokoro');
});

test('stationRead waits for a slow read, and holds the saved values when it turns', async () => {
  let release: (r: Response) => void = () => {};
  answerSettings = () => new Promise((r) => { release = r; });
  await open(false);
  await until('the request', () => hits['/settings'] === 1);
  await settle();
  assert.equal(w.stationRead, false);
  release(json({ values: { ...SAVED, station: 'Night Drive' } }));
  await until('the saved station', () => w.stationRead);
  assert.equal(w.data.dj.stationName, 'Night Drive');
});

test('a station that cannot be read still opens the wizard, on its defaults', async () => {
  answerSettings = async () => json({ error: 'boom' }, 500);
  await open(true);
  await until('the failed read', () => w.stationRead);
  assert.equal(w.data.dj.stationName, 'SUB/WAVE');
  assert.equal(hits['/settings'], 1);
});

test('signing in again part-way keeps the answers', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead);
  answerStation();
  await settle();
  w.auth.signOut();
  await until('signed out', () => !w.auth.auth);
  await w.auth.signIn('admin', 'pass');
  await until('signed in', () => !!w.auth.auth);
  await settle();
  assert.deepEqual(station(), INKWELL);
});

test('a refused password is not a read: the station is read after signing in', async () => {
  answerSettings = async () => json({ error: 'no' }, 401);
  await open(false);
  await until('signed out', () => w.auth.hydrated && !w.auth.auth);
  await settle();
  assert.equal(w.stationRead, false);
  answerSettings = async () => json({ values: { ...SAVED, station: 'Night Drive' } });
  await w.auth.signIn('admin', 'pass');
  await until('the saved station', () => w.stationRead);
  assert.equal(w.data.dj.stationName, 'Night Drive');
});

// ── A re-run on a station that is already set up ──

const RUNNING = {
  values: {
    ...SAVED,
    llm: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '', ollamaUrl: '' },
    tts: { defaultEngine: 'cloud', heavyEnabled: false, cloud: { enabled: true, provider: 'elevenlabs', model: 'eleven_turbo_v2_5', voice: 'abc123' } },
  },
  ollama: { url: 'http://ollama:11434', model: 'llama3.2' },
  navidrome: { url: 'http://nd:4533', user: 'radio', passSet: true },
};

async function reopen(answer: unknown, fresh = false): Promise<void> {
  answerSettings = async () => json(answer);
  await open(fresh);
  await until('the saved station', () => w.stationRead && w.musicRead);
}

async function save(): Promise<SaveBody> {
  assert.deepEqual(await w.save(), { ok: true, error: undefined });
  assert.ok(sent);
  return sent;
}

test('a re-run that changes nothing leaves the music, the brain and the voice out of the save', async () => {
  await reopen(RUNNING);
  assert.equal(w.data.llm.model, 'gpt-4o-mini');
  assert.equal(w.data.tts.cloud.provider, 'elevenlabs');
  assert.deepEqual(w.data.navidrome, { url: 'http://nd:4533', user: 'radio', pass: '' });
  const body = await save();
  for (const block of ['llm', 'tts', 'music', 'navidrome']) assert.equal(block in body, false, `${block} was sent`);
  assert.equal(body.station, 'SUB/WAVE');
});

test('changing the voice engine keeps the cloud voice, and sends no brain', async () => {
  await reopen(RUNNING);
  w.patch((d) => ({ tts: { ...d.tts, defaultEngine: 'kokoro' } }));
  await settle();
  const body = await save();
  assert.deepEqual(body.tts, { defaultEngine: 'kokoro', heavyEnabled: false, cloud: { enabled: true, provider: 'elevenlabs' } });
  assert.equal('llm' in body, false);
});

test('a new key for the same brain is a change', async () => {
  await reopen(RUNNING);
  w.patch((d) => ({ llm: { ...d.llm, apiKey: 'sk-new' } }));
  await settle();
  const body = await save();
  assert.equal(body.llm?.provider, 'openai');
  assert.equal(body.apiKeys?.OPENAI_API_KEY, 'sk-new');
});

test('a combined station is still combined after a re-run', async () => {
  musicSource = {
    mode: 'router', merge: true, router: null,
    sources: [{ plugin: 'jellyfin', config: {}, secretsSet: ['url'] }, { plugin: 'plex', config: {}, secretsSet: ['url'] }],
  };
  await reopen(RUNNING);
  assert.equal(w.data.music.merge, true);
  assert.equal('music' in await save(), false);
});

test('a brain chosen before the wizard ever ran is kept, even on a first run', async () => {
  await reopen(RUNNING, true);
  assert.equal(w.data.llm.provider, 'openai');
  assert.equal('llm' in await save(), false);
});

test('with no model ever chosen, a first run offers the wizard\'s own and a re-run keeps the environment\'s', async () => {
  const stock = { ...RUNNING, values: { ...RUNNING.values, llm: { provider: 'ollama', model: '', baseUrl: '', ollamaUrl: '' } } };
  await reopen(stock, true);
  assert.equal(w.data.llm.model, 'glm-5.1:cloud');
  assert.equal((await save()).llm?.model, 'glm-5.1:cloud');
  await root.unmount();
  await reopen(stock);
  assert.equal(w.data.llm.model, 'llama3.2');
  assert.equal(w.data.llm.ollamaUrl, 'http://ollama:11434');
  assert.equal('llm' in await save(), false);
});

test('a DJ Brain station keeps its studio voice, and one with a voice of its own keeps that', async () => {
  const url = 'https://my.getsubwave.com/v1';
  const llm = { provider: 'openai-compatible', model: 'dj-brain', baseUrl: url, ollamaUrl: '' };
  const cloud = { enabled: true, provider: 'openai-compatible', model: 'dj-brain-voice', voice: 'nova', baseUrl: url };
  await reopen({ ...RUNNING, values: { ...RUNNING.values, llm, tts: { defaultEngine: 'cloud', cloud } } });
  assert.equal(w.data.djBrainVoice, true);
  let body = await save();
  assert.equal('llm' in body || 'tts' in body, false);
  await root.unmount();
  await reopen({ ...RUNNING, values: { ...RUNNING.values, llm, tts: { defaultEngine: 'kokoro', cloud } } });
  assert.equal(w.data.djBrainVoice, false);
  body = await save();
  assert.equal('llm' in body || 'tts' in body, false);
});

test('a save that cannot reach the controller answers with a reason', async () => {
  await reopen(RUNNING);
  answerSave = async () => { throw new TypeError('Failed to fetch'); };
  const r = await w.save();
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /could not reach the controller/);
  answerSave = async () => new Response('gateway', { status: 502 });
  assert.match((await w.save()).error ?? '', /502/);
});

test('a blank password is tested as the one on file, a typed one as typed', async () => {
  await reopen(RUNNING);
  const login = { url: 'http://nd:4533', user: 'u' };
  hits = {};
  await w.testNavidrome({ ...login, pass: '' });
  await w.testNavidrome({ ...login, pass: 'typed' });
  assert.deepEqual(hits, { '/settings/navidrome/test': 1, '/onboarding/test-navidrome': 1 });
  // The answer belongs to the form until Next: Review speaks of what was kept.
  assert.equal(w.data.musicTest.ok, null);
});

test('a re-run asks again until the station can be read, never opening on defaults', async () => {
  answerSettings = async () => json({ error: 'boom' }, 502);
  await open(false);
  await until('the failed read', () => !!w.stationError);
  assert.equal(w.stationRead, false);
  answerSettings = async () => json({ values: { ...SAVED, station: 'Night Drive' } });
  await until('the next read', () => w.stationRead);
  assert.equal(w.data.dj.stationName, 'Night Drive');
});

// ── A reload of the page part-way ──

// A real reload runs no React cleanup, which is what clears the draft.
async function reload(fresh = true): Promise<void> {
  const kept = new Map(tab);
  await root.unmount();
  assert.equal(tab.size, 0, 'leaving the wizard forgets the draft');
  for (const [k, v] of kept) tab.set(k, v);
  await open(fresh);
  await until('the station and the draft', () => w.stationRead);
  await settle();
}

test('a reload keeps the answers and the step', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead && w.musicRead);
  answerStation();
  await until('the music step', () => w.step === 'navidrome');
  w.next();
  await until('the brain step', () => w.step === 'llm');
  await settle();
  await reload();
  assert.deepEqual(station(), INKWELL);
  assert.equal(w.step, 'llm');
  assert.deepEqual(w.retype, []);
  // A step not gone through still opens on the station as it is saved.
  assert.equal(w.data.llm.model, 'saved-model');
});

test('a reload after a password was typed goes back to ask for it, however often', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead && w.musicRead);
  answerStation();
  await until('the music step', () => w.step === 'navidrome');
  w.patch({ navidrome: { url: 'http://nd', user: 'u', pass: 'SECRET' } });
  w.next();
  await until('the brain step', () => w.step === 'llm');
  await settle();
  assert.doesNotMatch([...tab.values()].join(), /SECRET/);
  for (let i = 0; i < 2; i++) {
    await reload();
    assert.equal(w.step, 'navidrome');
    assert.deepEqual(w.retype, ['navidrome']);
    assert.equal(w.reached, 1);
    assert.deepEqual(w.data.navidrome, { url: 'http://nd', user: 'u', pass: '' });
  }
  w.next();
  await until('the brain step', () => w.step === 'llm');
  assert.deepEqual(w.retype, []);
});

test('nothing is kept before the first Next, or once setup is saved', async () => {
  await open(true);
  await until('the saved station', () => w.stationRead && w.musicRead);
  await settle();
  assert.equal(tab.size, 0);
  answerStation();
  await until('the draft', () => tab.size === 1);
  w.forgetDraft();
  w.patch({ djLine: 'later' });
  await settle();
  assert.equal(tab.size, 0);
});

test('a login that works but reaches no music is not a passed test', async () => {
  await reopen(RUNNING);
  const login = { url: 'http://nd:4533', user: 'u', pass: 'p' };
  navidromeTest = { ok: true, serverType: 'navidrome', empty: true };
  assert.deepEqual(await w.testNavidrome(login), { ok: false, empty: true, msg: 'connected, but no music found' });
  navidromeTest = { ok: true, serverType: 'navidrome', serverVersion: '1.16.1', tracks: 12 };
  assert.deepEqual(await w.testNavidrome(login), { ok: true, msg: 'navidrome v1.16.1 · 12 tracks' });
  // A server that doesn't say is taken at its word.
  navidromeTest = { ok: true, serverType: 'navidrome', serverVersion: '1.16.1' };
  assert.equal((await w.testNavidrome(login)).ok, true);
  navidromeTest = {};
});
