// What the wizard does with the saved station (#2787): it is read once, and
// never written over an answer. Runs the real hook through react-dom. `web/`
// has no DOM test environment, and the hook draws nothing, so the container
// and document here are the few members react-dom touches to mount it.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Root } from 'react-dom/client';
import type { WizardController } from './useWizard';

const g = globalThis as unknown as Record<string, unknown>;
const noop = () => {};
const doc: Record<string, unknown> = {
  nodeType: 9, nodeName: '#document', activeElement: null, addEventListener: noop, removeEventListener: noop, defaultView: globalThis,
};
const container = () => ({
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: doc, firstChild: null, lastChild: null, childNodes: [], textContent: '',
  addEventListener: noop, removeEventListener: noop,
}) as unknown as HTMLElement;

const stored = new Map<string, string>([['subwave_admin_auth', 'token']]);
g.document = doc;
g.window = globalThis;
g.addEventListener ??= noop;
g.removeEventListener ??= noop;
g.HTMLIFrameElement ??= class {};
g.btoa ??= (s: string) => Buffer.from(s).toString('base64');
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => { stored.set(k, v); },
    removeItem: (k: string) => { stored.delete(k); },
  },
});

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
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = (async (url: string | URL | Request) => {
  const path = String(url).replace(/^.*\/api/, '');
  hits[path] = (hits[path] ?? 0) + 1;
  if (path === '/settings') return answerSettings();
  if (path === '/settings/music-source') return json({ mode: 'navidrome', merge: false, sources: [], router: null });
  return json({});
}) as typeof fetch;

// The hook's answer from its latest render.
let w: WizardController;
let mounted = false;
let root: Root;

async function open(fresh: boolean): Promise<void> {
  const { createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { useWizard } = await import('./useWizard');
  function Probe() {
    w = useWizard(false, fresh);
    mounted = true;
    return null;
  }
  mounted = false;
  root = createRoot(container());
  root.render(createElement(Probe));
  await until('the first render', () => mounted);
}

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await settle(10);
  }
  assert.fail(`timed out waiting for ${what}`);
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
  hits = {};
  answerSettings = async () => json({ values: SAVED });
});
afterEach(async () => {
  root.unmount();
  await settle(10);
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
  let release: (r: Response) => void = noop;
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
