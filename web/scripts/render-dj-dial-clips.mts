// Voices every "Turn a dial" line on the landing page with ElevenLabs, so a
// visitor can hear the DJ say what the dials wrote (DjDials.tsx).
//
//   cd web && npx tsx scripts/render-dj-dial-clips.mts
//
// The key is ELEVENLABS_API_KEY, from the environment or else web/.env.local
// (git-ignored; Next.js keeps a variable without NEXT_PUBLIC_ off the browser).
//
// The lines come from components/landing/djDialLines.ts. Each clip lands in
// public/audio/dj-dials/<key>-<hash>.mp3 and is recorded in
// components/landing/djDialClips.json with the text it says; the page plays a
// clip only while that text still matches the line. A rerun renders only the
// lines that changed (or every line with --force, or with a new voice or
// model), and deletes the files it replaced. ELEVENLABS_VOICE_ID and
// ELEVENLABS_MODEL_ID override the voice and model.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allSettings, clipKey, lineFor } from '../components/landing/djDialLines.ts';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(WEB, 'public/audio/dj-dials');
const MANIFEST = join(WEB, 'components/landing/djDialClips.json');
const PUBLIC_PREFIX = '/audio/dj-dials/';

const LOCAL_ENV = join(WEB, '.env.local');
if (!process.env.ELEVENLABS_API_KEY && existsSync(LOCAL_ENV)) process.loadEnvFile(LOCAL_ENV);

// George: a warm, low British voice, which suits a 3am link about the ring road.
const VOICE = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const MODEL = process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2';
const KEY = process.env.ELEVENLABS_API_KEY;
const FORCE = process.argv.includes('--force');

interface Manifest {
  voice: string | null;
  model: string | null;
  clips: Record<string, { text: string; file: string }>;
}

if (!KEY) {
  console.error('ELEVENLABS_API_KEY is not set: add it to web/.env.local or the environment.');
  process.exit(1);
}

const manifest: Manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const sameVoice = manifest.voice === VOICE && manifest.model === MODEL;
mkdirSync(OUT_DIR, { recursive: true });

async function render(text: string): Promise<Buffer> {
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: { 'xi-api-key': KEY!, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({
        text,
        model_id: MODEL,
        voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true },
      }),
    },
  );
  if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return Buffer.from(await res.arrayBuffer());
}

const next: Manifest = { voice: VOICE, model: MODEL, clips: {} };
let rendered = 0;

for (const levels of allSettings()) {
  const key = clipKey(levels);
  const text = lineFor(levels);
  const had = manifest.clips[key];
  if (
    !FORCE &&
    sameVoice &&
    had?.text === text &&
    existsSync(join(OUT_DIR, had.file.slice(PUBLIC_PREFIX.length)))
  ) {
    next.clips[key] = had;
    continue;
  }
  const hash = createHash('sha256').update(`${VOICE}\n${MODEL}\n${text}`).digest('hex').slice(0, 8);
  const name = `${key}-${hash}.mp3`;
  process.stdout.write(`${key}  ${text}\n`);
  writeFileSync(join(OUT_DIR, name), await render(text));
  next.clips[key] = { text, file: PUBLIC_PREFIX + name };
  rendered += 1;
  // Save as we go, so a failure halfway keeps the clips already paid for.
  writeFileSync(MANIFEST, `${JSON.stringify({ ...next, clips: { ...manifest.clips, ...next.clips } }, null, 2)}\n`);
}

writeFileSync(MANIFEST, `${JSON.stringify(next, null, 2)}\n`);

// Delete the clips this run replaced: only our own <key>-<hash>.mp3 names.
const keep = new Set(Object.values(next.clips).map((c) => c.file.slice(PUBLIC_PREFIX.length)));
for (const f of readdirSync(OUT_DIR)) {
  if (/^\d-\d-\d-[0-9a-f]{8}\.mp3$/.test(f) && !keep.has(f)) rmSync(join(OUT_DIR, f));
}

console.log(`Rendered ${rendered} clip(s); ${Object.keys(next.clips).length} on file.`);
