import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'subwave-pocket-preview-'));
process.env.STATE_DIR = root;
process.env.POCKET_TTS_MULTILINGUAL = '1';
const requests: Array<Record<string, unknown>> = [];
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || '{}') as Record<string, unknown>;
}

const server = createServer(async (req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, engines: ['pocket-tts'] }));
    return;
  }
  const request = await readBody(req);
  requests.push(request);
  await writeSilentWav(String(request.out), 250);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, path: request.out }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
process.env.TTS_HEAVY_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const settings = await import('../src/settings.js');
const tts = await import('../src/audio/tts.js');
const pocketTts = await import('../src/audio/pocketTts.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const update = settings.update as unknown as (patch: Record<string, unknown>) => Promise<unknown>;

after(async () => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

test('a persona PocketTTS preview sends its selected official language, not the station override', async () => {
  await update({ tts: { pocketTts: { profile: 'community-multilingual', lang: 'hindi' } } });
  await tts.synthesizeSample({
    engine: 'pocket-tts',
    voice: 'giovanni',
    modelProfile: 'official',
    lang: 'italian',
    language: 'English',
  });
  const request = requests.at(-1)!;
  assert.equal(request.model_profile, 'official');
  assert.equal(request.model_language, 'italian');
});

test('natural official preview follows its selected voice and ignores a station force', async () => {
  await tts.synthesizeSample({
    engine: 'pocket-tts',
    voice: 'giovanni',
    modelProfile: 'official',
    lang: '',
    language: 'English',
  });
  const request = requests.at(-1)!;
  assert.equal(request.model_profile, 'official');
  assert.equal(request.model_language, 'italian');
});

test('community preview sends its selected model language', async () => {
  await tts.synthesizeSample({
    engine: 'pocket-tts',
    voice: 'alba',
    modelProfile: 'community-multilingual',
    lang: 'marathi',
    language: 'English',
  });
  const request = requests.at(-1)!;
  assert.equal(request.model_profile, 'community-multilingual');
  assert.equal(request.model_language, 'marathi');
});

test('station fallback saves its own PocketTTS model and language', async () => {
  await update({ tts: { fallback: {
    enabled: true,
    engine: 'pocket-tts',
    voice: 'alba',
    cloudProvider: 'openai',
    pocketTtsProfile: 'community-multilingual',
    pocketTtsLang: 'marathi',
  } } });
  const fallback = settings.get().tts.fallback;
  assert.equal(fallback.pocketTtsProfile, 'community-multilingual');
  assert.equal(fallback.pocketTtsLang, 'marathi');
});

test('on-air persona PocketTTS uses its saved model and language instead of station defaults', async () => {
  await update({
    tts: { pocketTts: { profile: 'community-multilingual', lang: 'hindi' } },
    personas: [{
      ...settings.get().personas[0],
      id: 'p_pocket_test',
      name: 'Pocket test',
      tts: {
        ...settings.get().personas[0].tts,
        engine: 'pocket-tts',
        voice: 'giovanni',
        pocketTtsProfile: 'official',
        pocketTtsLang: 'italian',
      },
    }],
  });
  for (let i = 0; i < 100 && !pocketTts.isAvailable(); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(pocketTts.isAvailable(), true);
  await tts.speak('Un campione in italiano.', {
    kind: 'link',
    persona: settings.get().personas[0],
  });
  const request = requests.at(-1)!;
  assert.equal(request.model_profile, 'official');
  assert.equal(request.model_language, 'italian');
  assert.equal(request.voice, 'giovanni');
});
