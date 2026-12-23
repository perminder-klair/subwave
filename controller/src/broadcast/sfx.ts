// Short stingers the segment-director agent plays under its voice via the
// sfx_queue. Files at <stateDir>/sfx/<name>.mp3, sidecar at <stateDir>/sfx.json
// (name → { name, description, prompt, durationSec, file, builtin, createdAt }).
// No .m3u unlike jingles: effects play on demand via sfx.txt, never rotate.
//
// durationSec is always a measurement of the file, never the length asked of
// the generator or declared in DEFAULT_SFX (#2517): a console draws a pressed
// effect as a block that long. Every writer measures (measureSec), and list()
// measures a row that has none once per file. An unmeasurable effect has no
// length: the key is absent, never 0 and never a guess.

import { readFile, writeFile, unlink, mkdir, stat, copyFile } from 'node:fs/promises';
import { STATE_DIR, SOUNDS_DIR } from '../config.js';
import { SFX_MAX_SEC } from '../schemas/imaging.js';
import { refreshBundled } from './bundled-refresh.js';
import { offeredField, offeredList, starterStep } from './starter-offer-policy.js';
import { generateSfx, isConfigured } from '../audio/sfx-gen.js';
import { transcodeAudio, hasFfmpeg, extOf, isAcceptedAudio, probeDurationSec } from '../audio/audio-import.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import { measuredClipDurationMs } from './queue/voice-io.js';
import { slugify } from '../util/slug.js';

// Hard ceiling on any effect, generated or uploaded: Liquidsoap mixes these at
// unity over only a light duck (the programme drops to 0.7), so a long clip
// drones on past the voice.
// Held in the shared imaging schema so the admin form can't disagree with this.
export const MAX_DURATION_SEC = SFX_MAX_SEC;

const DIR = `${STATE_DIR}/sfx`;
const META = `${STATE_DIR}/sfx.json`;
// Repo-bundled defaults, copied in by ensureDefaults() so a fresh boot needs
// no ElevenLabs key.
const BUNDLE_DIR = `${SOUNDS_DIR}/sfx`;

// `starter` effects can be deleted, and each one reaches every station once, new
// or running (starter-offer-policy.ts).
const DEFAULT_SFX: { name: string; description: string; prompt: string; durationSec: number; starter?: boolean }[] = [
  {
    name: 'record-scratch',
    description: 'abrupt vinyl record scratch — punctuates a hard cut, a joke, or a sudden change of subject',
    prompt: 'One fast DJ vinyl scratch, back and forth. Dry, close, clean ending, no music.',
    durationSec: 1,
  },
  {
    name: 'airhorn',
    description: 'a single short airhorn blast — celebratory; use very sparingly, only for a genuinely big moment',
    prompt: 'Dancehall airhorn, one quick triple blast. Dry, close, clean ending, no music.',
    durationSec: 1.5,
  },
  {
    name: 'applause',
    description: 'a brief burst of crowd applause — for a triumphant or warm beat',
    prompt: 'Small club audience, warm applause, fading naturally. Dry, close, clean ending, no music.',
    durationSec: 3,
  },
  {
    name: 'whoosh',
    description: 'a quick transitional whoosh — smooths a scene change or a fast aside',
    prompt: 'Soft airy whoosh passing left to right. Dry, close, clean ending, no music.',
    durationSec: 1,
  },
  {
    name: 'drum-roll',
    description: 'a short drum roll — builds anticipation before a reveal',
    prompt: 'Tight snare roll ending on one cymbal hit. Dry, close, clean ending, no music.',
    durationSec: 2.5,
  },
  {
    name: 'vinyl-stop',
    description: 'a turntable power-down — a dramatic dead stop on a thought',
    prompt: 'Turntable switched off, pitch sliding down to silence. Dry, close, clean ending, no music.',
    durationSec: 1.8,
  },
  {
    name: 'soft-chime',
    description: 'two warm rising mallet notes — a gentle marker before a calm announcement',
    prompt: 'Two warm mallet notes, rising, short tail.',
    durationSec: 1.5,
    starter: true,
  },
  {
    name: 'radio-tune',
    description: 'an old radio dial sweeping across stations — opens a segment or a change of scene',
    prompt: 'Analogue radio dial sweeping through static and faint stations.',
    durationSec: 2,
    starter: true,
  },
];

async function loadMeta(): Promise<any> {
  try {
    return JSON.parse(await readFile(META, 'utf8'));
  } catch {
    return { items: {} };
  }
}

async function saveMeta(meta: any) {
  // Atomic: getPath can read this concurrently with an admin save.
  await writeFileAtomic(META, JSON.stringify(meta, null, 2));
}

async function statOrNull(p: string) {
  try { return await stat(p); } catch { return null; }
}

// A file's length in seconds, to the tenth: its own header first (RIFF, or a
// whole MP3 frame walk), then ffprobe for any other container. null when
// neither can read it.
export async function measureSec(path: string): Promise<number | null> {
  const ms = measuredClipDurationMs(path);
  if (ms && ms > 0) return Math.round(ms / 100) / 10;
  return probeDurationSec(path);
}

// A stored length, or nothing: a non-positive or non-numeric value is unknown.
function knownSec(v: unknown): number | null {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n > 0 ? n : null;
}

// list()'s measurement of a row with no stored length, once per file: keyed by
// path, and remeasured only when the file's size or mtime moves. A file that
// cannot be measured is remembered as unmeasured too, so the read path never
// spawns ffprobe twice for it.
const measuredOnRead = new Map<string, { size: number; mtimeMs: number; sec: number | null }>();

async function lengthFor(info: { durationSec?: unknown }, path: string, s: { size: number; mtimeMs: number }): Promise<number | null> {
  const stored = knownSec(info.durationSec);
  if (stored != null) return stored;
  const hit = measuredOnRead.get(path);
  if (hit && hit.size === s.size && hit.mtimeMs === s.mtimeMs) return hit.sec;
  const sec = await measureSec(path);
  measuredOnRead.set(path, { size: s.size, mtimeMs: s.mtimeMs, sec });
  return sec;
}

// The meta row's durationSec field: present only when measured.
const withLength = (sec: number | null) => (sec != null ? { durationSec: sec } : {});

export async function list() {
  const meta = await loadMeta();
  const out: any[] = [];
  for (const [name, info] of Object.entries(meta.items) as [string, any][]) {
    const path = `${DIR}/${info.file}`;
    const s = await statOrNull(path);
    if (!s) continue;
    out.push({
      name,
      description: info.description || '',
      prompt: info.prompt || '',
      ...withLength(await lengthFor(info, path, s)),
      builtin: !!info.builtin,
      source: info.source || (info.builtin ? 'builtin' : 'generated'),
      createdAt: info.createdAt,
      size: s.size,
    });
  }
  out.sort((a: any, b: any) => {
    if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
    return (a.name || '').localeCompare(b.name || '');
  });
  return out;
}

// The slim view the segment agent reads. Duration rides along so the prompt can
// show how long a clip will sit under the voice.
export async function catalog() {
  return (await list()).map((s: any) => ({ name: s.name, description: s.description, durationSec: s.durationSec }));
}

export async function getPath(name: string) {
  const meta = await loadMeta();
  const info = meta.items[name];
  if (!info) return null;
  const filePath = `${DIR}/${info.file}`;
  return (await statOrNull(filePath)) ? filePath : null;
}

export async function create({ name, description, prompt, durationSec, builtin = false }: any = {}) {
  const slug = slugify(name);
  if (!slug) throw new Error('Sound effect name is required');
  if (!prompt || !prompt.trim()) throw new Error('Sound effect prompt is required');
  const requestedSec = Number(durationSec) || null;
  if (requestedSec && requestedSec > MAX_DURATION_SEC) {
    throw new Error(`sound effects are capped at ${MAX_DURATION_SEC}s — shorter stingers sit better under the voice`);
  }
  await mkdir(DIR, { recursive: true });

  // Same guard as importAudio: regenerating into an existing name would clobber
  // its audio and flip a built-in to deletable (`builtin` defaults false here).
  const meta = await loadMeta();
  if (meta.items[slug]) throw new Error(`a sound effect named "${slug}" already exists`);

  const file = `${slug}.mp3`;
  await generateSfx(prompt, { durationSec: requestedSec ?? undefined, outPath: `${DIR}/${file}` });
  // ElevenLabs picks its own length when none was requested, and need not hit
  // the one asked for: record the real one, or none.
  const measured = await measureSec(`${DIR}/${file}`);

  meta.items[slug] = {
    name: slug,
    description: (description || '').trim(),
    prompt: prompt.trim(),
    ...withLength(measured),
    file,
    builtin,
    createdAt: new Date().toISOString(),
  };
  await saveMeta(meta);
  return meta.items[slug];
}

// Transcoded to MP3 when ffmpeg is available, otherwise stored as-is. No
// loudnorm: a one-pass loudness pass on a short transient is unreliable and the
// broadcast limiter catches peaks. Rejects an existing name.
export async function importAudio(
  buffer: Buffer,
  { name, description = '', originalName = '' }: { name: string; description?: string; originalName?: string },
) {
  const slug = slugify(name);
  if (!slug) throw new Error('Sound effect name is required');
  if (!buffer?.length) throw new Error('Empty audio file');
  if (originalName && !isAcceptedAudio(originalName)) {
    throw new Error(`Unsupported audio type: ${originalName}`);
  }
  await mkdir(DIR, { recursive: true });

  const meta = await loadMeta();
  if (meta.items[slug]) throw new Error(`a sound effect named "${slug}" already exists`);

  let file: string;
  if (await hasFfmpeg()) {
    file = `${slug}.mp3`;
    await transcodeAudio(buffer, { outPath: `${DIR}/${file}`, format: 'mp3' });
  } else {
    file = `${slug}.${extOf(originalName) || 'mp3'}`;
    await writeFile(`${DIR}/${file}`, buffer);
  }

  // Length gate. Unknown duration (no ffprobe) is accepted rather than blocking.
  const measured = await measureSec(`${DIR}/${file}`);
  if (measured && measured > MAX_DURATION_SEC) {
    await unlink(`${DIR}/${file}`).catch(() => {});
    throw new Error(`"${originalName || slug}" is ${measured}s long — sound effects are capped at ${MAX_DURATION_SEC}s`);
  }

  meta.items[slug] = {
    name: slug,
    description: (description || '').trim(),
    prompt: '',
    ...withLength(measured),
    file,
    builtin: false,
    source: 'upload',
    createdAt: new Date().toISOString(),
  };
  await saveMeta(meta);
  return meta.items[slug];
}

export async function remove(name) {
  const meta = await loadMeta();
  const info = meta.items[name];
  if (!info) throw new Error(`unknown sound effect: ${name}`);
  if (info.builtin) throw new Error('cannot delete a built-in sound effect');

  try { await unlink(`${DIR}/${info.file}`); } catch {}
  delete meta.items[name];
  await saveMeta(meta);
  return { ok: true };
}

// Prefers the repo-bundled audio (a plain copy, no API call), falling back to
// ElevenLabs generation only when no bundled file exists.
async function installDefault(def, meta) {
  const file = `${def.name}.mp3`;
  const bundled = `${BUNDLE_DIR}/${file}`;

  if (await statOrNull(bundled)) {
    await copyFile(bundled, `${DIR}/${file}`);
    console.log(`[sfx] installed bundled default effect → ${def.name}`);
  } else if (isConfigured()) {
    await generateSfx(def.prompt, { durationSec: def.durationSec, outPath: `${DIR}/${file}` });
    console.log(`[sfx] generated default effect → ${def.name}`);
  } else {
    return false;
  }

  meta.items[def.name] = {
    name: def.name,
    description: (def.description || '').trim(),
    prompt: (def.prompt || '').trim(),
    // The file's own length: the bundled copy or the generator's answer,
    // never the definition's requested durationSec.
    ...withLength(await measureSec(`${DIR}/${file}`)),
    file,
    builtin: !def.starter,
    ...(def.starter ? { source: 'bundled' } : {}),
    createdAt: new Date().toISOString(),
  };
  return true;
}

// Called from server.js startup; idempotent. A built-in still on an older bundled
// version is moved to this release's (bundled-refresh.ts), and a starter goes in once per
// station (starter-offer-policy.ts). With neither a bundled file nor a key the library stays
// empty and the feature is invisible to the agent.
export async function ensureDefaults() {
  await mkdir(DIR, { recursive: true });
  const meta = await loadMeta();
  const offered = offeredList(meta.offered);
  let changed = 0;
  for (const def of DEFAULT_SFX) {
    if (def.starter) {
      const step = starterStep(def.name, offered, !!(await statOrNull(`${DIR}/${def.name}.mp3`)));
      if (step === 'skip') continue;
      if (step === 'adopt') { offered.push(def.name); changed++; continue; }
    }
    const existing = meta.items[def.name];
    if (existing && (await statOrNull(`${DIR}/${existing.file}`))) {
      const path = `${DIR}/${existing.file}`;
      if (await refreshBundled(path, `${BUNDLE_DIR}/${def.name}.mp3`)) {
        const { durationSec: _old, ...kept } = existing;
        meta.items[def.name] = { ...kept, description: def.description, prompt: def.prompt, ...withLength(await measureSec(path)) };
        changed++;
        console.log(`[sfx] updated bundled default effect → ${def.name}`);
      }
      continue;
    }
    try {
      if (await installDefault(def, meta)) {
        if (def.starter) offered.push(def.name);
        changed++;
      }
    } catch (err) {
      console.error(`[sfx] default "${def.name}" install failed:`, err.message);
    }
  }
  if (changed) await saveMeta({ ...meta, ...offeredField(offered) });
  if (!Object.keys(meta.items).length) {
    console.log('[sfx] no default sound effects available (no bundled files, no ElevenLabs key)');
  }
}

// What a stored effect's `file` may be: `<slug>.<audio ext>`, the only shape
// create/importAudio/installDefault ever write. getPath and remove join it onto
// the sfx folder, so this is the check that keeps a sidecar row inside it.
function isStoredFileName(file: unknown): file is string {
  if (typeof file !== 'string') return false;
  const dot = file.lastIndexOf('.');
  if (dot <= 0) return false;
  const stem = file.slice(0, dot);
  return slugify(stem) === stem && isAcceptedAudio(file) && /^[a-z0-9]+$/i.test(file.slice(dot + 1));
}

/**
 * Replace the sidecar with the one a station backup carried. Backs the restore
 * in routes/backup.ts, which used to write sfx.json verbatim. Each row answers
 * to the rules the writers above apply — the key is a slug, `file` is
 * `<slug>.<audio ext>` — and a row that fails is dropped and named.
 */
export async function restoreMeta(raw: unknown): Promise<{ kept: number; dropped: string[] }> {
  const items = (raw as any)?.items;
  if (!items || typeof items !== 'object' || Array.isArray(items)) {
    throw new Error('sfx.json is not a sound-effect sidecar');
  }
  const next: Record<string, any> = {};
  const dropped: string[] = [];
  for (const [name, info] of Object.entries(items as Record<string, any>)) {
    if (!name || slugify(name) !== name || !info || typeof info !== 'object' || !isStoredFileName(info.file)) {
      dropped.push(name);
      continue;
    }
    next[name] = {
      name,
      description: typeof info.description === 'string' ? info.description : '',
      prompt: typeof info.prompt === 'string' ? info.prompt : '',
      ...withLength(knownSec(info.durationSec)),
      file: info.file,
      builtin: info.builtin === true,
      ...(typeof info.source === 'string' ? { source: info.source } : {}),
      ...(typeof info.createdAt === 'string' ? { createdAt: info.createdAt } : {}),
    };
  }
  await mkdir(DIR, { recursive: true });
  // The backup's offered list too, so a starter it had deleted is not offered again.
  await saveMeta({ items: next, ...offeredField(offeredList((raw as any)?.offered)) });
  return { kept: Object.keys(next).length, dropped };
}
