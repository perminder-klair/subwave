// Jingle store: WAVs under <stateDir>/jingles/, absolute paths listed one per
// line in <stateDir>/jingles.m3u, metadata in the <stateDir>/jingles.json
// sidecar (filename → { text, createdAt, builtin, source }).
//
// jingles.m3u is the mixer-counted rotate's draw list, so it holds the ON-AIR
// SHOW's jingles (#2367): broadcast/jingle-show-sync.ts tells this module the
// list when the show changes, and rewritePlaylist, the file's one writer, applies
// it to every write (broadcast/jingle-playlist-policy.ts). With no list on any
// show the file is byte-for-byte what it always was.

import { readFile, readdir, writeFile, unlink, mkdir, stat, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import crypto from 'node:crypto';
import { basename as pathBasename } from 'node:path';
import { speak } from '../audio/tts.js';
import type { TtsVoiceSlot } from '../schemas/persona.js';
import { STATE_DIR, SOUNDS_DIR } from '../config.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import { refreshBundled } from './bundled-refresh.js';
import { offeredField, offeredList, starterStep } from './starter-offer-policy.js';
import { reloadJinglesPlaylist } from './liquidsoap-control.js';
import { rotatePlaylistFilenames, rotatePlaylistText, rotatePlaylistView } from './jingle-playlist-policy.js';
import {
  transcodeAudio, hasFfmpeg, extOf, baseName, isAcceptedAudio,
} from '../audio/audio-import.js';
import { JINGLE_FILENAME_RE, JINGLE_NAME_MAX, uniqueFilename } from '../personas/bundle-pure.js';

const DIR = `${STATE_DIR}/jingles`;
const PLAYLIST = `${STATE_DIR}/jingles.m3u`;
const META = `${STATE_DIR}/jingles.json`;
// radio.liq mixes at 44.1 kHz; its MP3/FLAC/AAC outputs use that rate too.
const JINGLE_SAMPLE_RATE = 44_100;

const DEFAULT_IDENT = {
  filename: 'station_ident_default.wav',
  text: "You're listening to Sub Wave.",
  builtin: true,
};

// Repo-bundled default ident, installed verbatim at boot so every install gets
// the same stinger whatever its TTS engine. Falls back to a TTS render if absent.
const PREBAKED_IDENT = `${SOUNDS_DIR}/station_ident_default.wav`;

// Voiceless stingers, so they suit a station of any name. Deletable, and each one
// reaches every station once, new or running, and joins its rotate
// (starter-offer-policy.ts).
const STARTER_JINGLES = [
  { filename: 'jingle_three_note.wav', text: 'Three-note logo (no voice)' },
  { filename: 'jingle_signal_lock.wav', text: 'Radio dial locking onto a chord (no voice)' },
];

async function loadMeta(): Promise<any> {
  try {
    return JSON.parse(await readFile(META, 'utf8'));
  } catch {
    return { items: {} };
  }
}

async function saveMeta(meta: any) {
  await writeFileAtomic(META, JSON.stringify(meta, null, 2));
}

// How long jingles.m3u must sit unchanged before the mixer is told to re-read
// it. A batch upload is one importAudio, and so one rewrite, per file, sent one
// after another; each new write restarts the wait, so the batch costs one
// reload, not one per file.
export const RELOAD_SETTLE_MS = 2000;
let reloadTimer: NodeJS.Timeout | null = null;

// The on-air show's jingle list; undefined is every jingle. Set only through
// setShowList/applyShowList, by jingle-show-sync.ts, so this module never reads
// the session (which would close an import cycle through the queue).
let showList: readonly string[] | undefined;

// Writes run one at a time, so a library edit and a show swap landing together
// cannot leave the older of the two on disk.
let writeChain: Promise<unknown> = Promise.resolve();
function serialWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

// Atomic, so the mixer never reads a half-written playlist. That rename is what
// a Liquidsoap 2.4.5 file watch stops seeing (#2008), so every write is followed
// by a telnet reload. Never awaited: no write waits on the mixer, and a mixer
// that is down or has no rotate changes nothing here.
async function rewritePlaylist(filenames: string[]) {
  await serialWrite(async () => {
    await writeFileAtomic(PLAYLIST, rotatePlaylistText(DIR, rotatePlaylistFilenames(filenames, showList)));
    scheduleReload();
  });
}

function scheduleReload() {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    void reloadJinglesPlaylist();
  }, RELOAD_SETTLE_MS);
  reloadTimer.unref?.();
}

// A show swap reloads at once: it lands while the outgoing show's final track
// plays, and the mixer must hold the new list before the seam that ends it.
// This reload reads the newest file, so it also covers a pending library one.
function reloadNow() {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = null;
  void reloadJinglesPlaylist();
}

const normalizeList = (list: readonly string[] | null | undefined) =>
  (Array.isArray(list) && list.length ? [...list] : undefined);

// Boot: the list the first write uses (ensureDefaultIdent's), with no write here.
export function setShowList(list: readonly string[] | null | undefined) {
  showList = normalizeList(list);
}

export function currentShowList(): readonly string[] | undefined {
  return showList;
}

// A show change. Rewrites the file and reloads the mixer at once, but only when
// the bytes change: a roll between two shows with the same list (or none) writes
// nothing and sends nothing, so a station without lists sees no new traffic.
// Resolves to whether it wrote.
export async function applyShowList(list: readonly string[] | null | undefined): Promise<boolean> {
  // This call's own list, not `showList` read at its turn: a settings save can
  // leave a write queued ahead of a boundary's, and that one would take the
  // newer list, so the boundary's found nothing to write and said so.
  const requestedList = normalizeList(list);
  setShowList(list);
  return serialWrite(async () => {
    const library = Object.keys((await loadMeta()).items);
    const text = rotatePlaylistText(DIR, rotatePlaylistFilenames(library, requestedList));
    const onDisk = await readFile(PLAYLIST, 'utf8').catch(() => null);
    if (onDisk === text) return false;
    await writeFileAtomic(PLAYLIST, text);
    reloadNow();
    return true;
  });
}

// For doctor: the library against what the on-air show's list leaves of it.
export async function playlistView() {
  return rotatePlaylistView(Object.keys((await loadMeta()).items), showList);
}

async function statOrNull(p: string) {
  try { return await stat(p); } catch { return null; }
}

export async function list() {
  const meta = await loadMeta();
  const out: any[] = [];
  for (const [filename, info] of Object.entries(meta.items) as [string, any][]) {
    const filePath = `${DIR}/${filename}`;
    const s = await statOrNull(filePath);
    if (!s) continue;
    out.push({
      filename,
      text: info.text,
      createdAt: info.createdAt,
      builtin: !!info.builtin,
      source: info.source || (info.builtin ? 'builtin' : 'tts'),
      size: s.size,
    });
  }
  out.sort((a: any, b: any) => {
    if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
  return out;
}

// Resolving through the sidecar keys rather than joining DIR + the raw param is
// what makes path traversal a non-issue: `..` slugs match no key.
export async function getPath(filename: string): Promise<string | null> {
  const meta = await loadMeta();
  if (!meta.items[filename]) return null;
  const filePath = `${DIR}/${filename}`;
  return (await statOrNull(filePath)) ? filePath : null;
}

// annotate: URI for a one-off airing via the priority jingle_now_queue
// (queue.playJingle), not the automatic rotate. That queue sits outside
// music_meta, so retained ID3 tags never reach now-playing or ICY. No
// cue_out/cross overrides unlike beds.bedUri: a jingle plays in full.
export function jingleUri(path: string): string {
  return `annotate:subwave_kind="jingle":${path}`;
}

export async function create(text: string, { builtin = false, tts }: { builtin?: boolean; tts?: TtsVoiceSlot } = {}) {
  if (!text || !text.trim()) throw new Error('Empty jingle text');
  await mkdir(DIR, { recursive: true });

  const id = crypto.randomBytes(4).toString('hex');
  const filename = builtin ? DEFAULT_IDENT.filename : `jingle_${id}.wav`;
  const outPath = `${DIR}/${filename}`;

  await speak(text, { kind: 'jingle', outPath, persona: tts ? { tts } : undefined });

  // Levelled like an uploaded jingle. A TTS stinger renders well under the
  // normalised tracks it plays between (9 dB on one cloud voice), and this is
  // the one step both rotates share. A failed pass keeps the file as rendered.
  if (await hasFfmpeg()) {
    try {
      await transcodeAudio(await readFile(outPath), {
        outPath, format: 'wav', loudnorm: true,
        sampleRate: JINGLE_SAMPLE_RATE, channels: 2,
      });
    } catch (err: any) {
      console.warn(`[jingles] could not level ${filename}: ${err?.message || err}`);
    }
  }

  const meta = await loadMeta();
  meta.items[filename] = {
    text: text.trim(),
    createdAt: new Date().toISOString(),
    builtin,
  };
  await saveMeta(meta);
  await rewritePlaylist(Object.keys(meta.items));
  return { filename, text: text.trim(), outPath };
}

// Import an operator-supplied audio file. Transcoded to 44.1 kHz stereo WAV + loudness-levelled
// when ffmpeg is available, otherwise stored as-is with its original extension.
export async function importAudio(
  buffer: Buffer,
  { label = '', originalName = '' }: { label?: string; originalName?: string } = {},
) {
  if (!buffer?.length) throw new Error('Empty audio file');
  if (originalName && !isAcceptedAudio(originalName)) {
    throw new Error(`Unsupported audio type: ${originalName}`);
  }
  await mkdir(DIR, { recursive: true });

  const id = crypto.randomBytes(4).toString('hex');
  let filename: string;
  if (await hasFfmpeg()) {
    filename = `jingle_${id}.wav`;
    await transcodeAudio(buffer, {
      outPath: `${DIR}/${filename}`, format: 'wav', loudnorm: true,
      sampleRate: JINGLE_SAMPLE_RATE, channels: 2,
    });
  } else {
    filename = `jingle_${id}.${extOf(originalName) || 'mp3'}`;
    await writeFile(`${DIR}/${filename}`, buffer);
  }

  const text = (label || '').trim() || baseName(originalName) || 'Imported jingle';
  const meta = await loadMeta();
  meta.items[filename] = {
    text,
    createdAt: new Date().toISOString(),
    builtin: false,
    source: 'upload',
  };
  await saveMeta(meta);
  await rewritePlaylist(Object.keys(meta.items));
  return { filename, text };
}

export async function remove(filename: string) {
  const meta = await loadMeta();
  if (!meta.items[filename]) throw new Error(`unknown jingle: ${filename}`);
  if (meta.items[filename].builtin) {
    throw new Error('cannot delete builtin station ident');
  }

  try { await unlink(`${DIR}/${filename}`); } catch {}
  delete meta.items[filename];
  await saveMeta(meta);
  await rewritePlaylist(Object.keys(meta.items));
  return { ok: true };
}

// Gives `meta` the starters this station has not been offered, and answers
// whether it changed. One that fails to copy is left unmarked for the next boot:
// the ident alone is a working rotate.
async function offerStarterJingles(meta: any): Promise<boolean> {
  const offered = offeredList(meta.offered);
  let changed = false;
  for (const { filename, text } of STARTER_JINGLES) {
    const step = starterStep(filename, offered, existsSync(`${DIR}/${filename}`));
    if (step === 'skip') continue;
    if (step === 'install') {
      try {
        await copyFile(`${SOUNDS_DIR}/jingles/${filename}`, `${DIR}/${filename}`);
        meta.items[filename] = { text, createdAt: new Date().toISOString(), builtin: false, source: 'bundled' };
        console.log(`[jingles] installed bundled starter jingle → ${filename}`);
      } catch (err) {
        console.warn(`[jingles] starter "${filename}" skipped: ${(err as Error).message}`);
        continue;
      }
    }
    offered.push(filename);
    changed = true;
  }
  Object.assign(meta, offeredField(offered));
  return changed;
}

// Called from server.js startup. Idempotent; upgrades an older TTS-rendered
// builtin to the bundled asset exactly once (keyed on `source: 'builtin'`), and an
// older bundled asset to this release's (bundled-refresh.ts). The starter jingles go
// in once per station, new or running (starter-offer-policy.ts).
export async function ensureDefaultIdent() {
  const filePath = `${DIR}/${DEFAULT_IDENT.filename}`;
  const meta = await loadMeta();
  const existing = meta.items[DEFAULT_IDENT.filename];
  const havePrebaked = existsSync(PREBAKED_IDENT);

  // Already the bundled asset, or a render with no asset to upgrade to.
  if (existsSync(filePath) && existing && (existing.source === 'builtin' || !havePrebaked)) {
    let changed = false;
    if (havePrebaked && await refreshBundled(filePath, PREBAKED_IDENT)) {
      existing.text = DEFAULT_IDENT.text;
      changed = true;
      console.log('[jingles] updated the default station ident');
    }
    if (await offerStarterJingles(meta)) changed = true;
    if (changed) await saveMeta(meta);
    // Rewrite the playlist anyway: entries are absolute paths under the active
    // station dir, and a multi-station move/copy leaves stale ones behind.
    await rewritePlaylist(Object.keys(meta.items));
    return;
  }

  if (havePrebaked) {
    await mkdir(DIR, { recursive: true });
    await copyFile(PREBAKED_IDENT, filePath);
    meta.items[DEFAULT_IDENT.filename] = {
      text: DEFAULT_IDENT.text,
      createdAt: existing?.createdAt || new Date().toISOString(),
      builtin: true,
      source: 'builtin',
    };
    await offerStarterJingles(meta);
    await saveMeta(meta);
    await rewritePlaylist(Object.keys(meta.items));
    console.log(`[jingles] installed default station ident from ${PREBAKED_IDENT}`);
    return;
  }

  await create(DEFAULT_IDENT.text, { builtin: true });
  console.log(`[jingles] generated default station ident → ${filePath}`);
  const rendered = await loadMeta();
  if (await offerStarterJingles(rendered)) {
    await saveMeta(rendered);
    await rewritePlaylist(Object.keys(rendered.items));
  }
}

/**
 * Is `filename` something adopt() will accept? Pure, so a caller can ask BEFORE
 * it has written anything (personas/bundle.ts asks for every member up front).
 *
 * The character-class half is the one that matters. A filename here becomes a
 * LINE of jingles.m3u, which the mixer re-reads after every write, so a
 * newline in a name adds a rotation entry nobody chose — see
 * JINGLE_FILENAME_RE. An extension test alone leaves the rest of the name
 * unchecked.
 */
export function isAdoptableName(filename: unknown): boolean {
  const raw = String(filename ?? '');
  const wanted = pathBasename(raw);
  if (!wanted || wanted !== raw) return false;
  return JINGLE_FILENAME_RE.test(wanted) && isAcceptedAudio(wanted);
}

/**
 * The names `adopt()` WOULD use for `desired`, without writing anything.
 *
 * Split out from adopt so an importer can settle every filename before its
 * first write and refuse cleanly if any of them is unusable — a refusal after
 * the first write leaves a stinger in the rotation for a DJ that was never
 * created. Reservations accumulate across the batch: two members that both
 * suffix onto the same free name must not both be handed it.
 *
 * Reserving is not locking. The caller has to write what it reserved without
 * awaiting another adopt in between; personas/bundle.ts serialises whole
 * imports for exactly that reason.
 */
export async function reserveNames(desired: readonly string[]): Promise<string[]> {
  const meta = await loadMeta();
  const onDisk = await readdir(DIR).catch(() => [] as string[]);
  const taken = new Set<string>([...Object.keys(meta.items), ...onDisk]);
  const out: string[] = [];
  for (const d of desired) {
    if (!isAdoptableName(d)) throw new Error(`Unsupported audio filename: ${d}`);
    const name = uniqueFilename(pathBasename(String(d)), taken, JINGLE_NAME_MAX);
    taken.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Adopt a jingle that arrived inside a persona bundle (#1620), keeping the
 * filename it had on the station that exported it.
 *
 * Distinct from importAudio, which mints `jingle_<hex>.wav` and transcodes: a
 * bundled jingle is already a rendered stinger from another copy of this very
 * folder, so it is stored verbatim (an import must not need ffmpeg) under its
 * own name — which is what makes re-importing the same bundle legible rather
 * than filling the folder with anonymous hashes. A name already in use gets a
 * `-2` suffix and NEVER an overwrite: the sidecar key is the only handle the
 * playlist, the delete route and the audition route have on a file.
 *
 * `reserved` is the name reserveNames() already handed back for this member.
 * Passing it is what lets an importer settle every name before its first write;
 * omitting it reserves one here, so a lone caller is still safe. Either way the
 * name is re-checked against the same predicate before it reaches disk.
 *
 * Still the same single writer of jingles.json + jingles.m3u as every other
 * path in here.
 */
export async function adopt(
  buffer: Buffer,
  { filename, text = '', reserved = '' }: { filename: string; text?: string; reserved?: string },
) {
  if (!buffer?.length) throw new Error('Empty audio file');
  if (!isAdoptableName(filename)) {
    throw new Error(`Unsupported audio filename: ${filename}`);
  }
  const wanted = pathBasename(String(filename));
  await mkdir(DIR, { recursive: true });
  const meta = await loadMeta();
  // The sidecar AND the directory: a file on disk with no sidecar entry is
  // invisible to list() but is still a file, and "never overwrite" has to mean
  // never, not "never one we have a record of".
  const onDisk = await readdir(DIR).catch(() => [] as string[]);
  const name = reserved || uniqueFilename(
    wanted, [...Object.keys(meta.items), ...onDisk], JINGLE_NAME_MAX,
  );
  // A reservation is still a filename, and it is the one that reaches the
  // playlist — so it answers to the same rule the desired name did.
  if (!isAdoptableName(name)) throw new Error(`Unsupported audio filename: ${name}`);
  await writeFile(`${DIR}/${name}`, buffer);
  meta.items[name] = {
    text: String(text || '').trim() || baseName(wanted) || 'Imported jingle',
    createdAt: new Date().toISOString(),
    builtin: false,
    source: 'upload',
  };
  await saveMeta(meta);
  await rewritePlaylist(Object.keys(meta.items));
  return { filename: name, text: meta.items[name].text };
}

/**
 * Replace the sidecar with the one a station backup carried, and regenerate
 * jingles.m3u from it. Backs the restore in routes/backup.ts, which used to
 * write both files verbatim.
 *
 * The playlist is never taken from the archive: every line of it is a request
 * the mixer re-reads after every write, and the only lines this module ever
 * writes are `<jingle dir>/<sidecar key>`. So the sidecar is the thing
 * restored, each key answers to the same isAdoptableName a bundled jingle
 * does, and the playlist is rebuilt from what survived — which also re-roots
 * the absolute paths at THIS station's state dir rather than the one the
 * backup was taken on.
 * A key that fails is dropped and named, never repaired.
 */
export async function restoreMeta(raw: unknown): Promise<{ kept: number; dropped: string[] }> {
  const items = (raw as any)?.items;
  if (!items || typeof items !== 'object' || Array.isArray(items)) {
    throw new Error('jingles.json is not a jingle sidecar');
  }
  const next: Record<string, any> = {};
  const dropped: string[] = [];
  for (const [name, info] of Object.entries(items as Record<string, any>)) {
    if (!isAdoptableName(name) || !info || typeof info !== 'object' || Array.isArray(info)) {
      dropped.push(name);
      continue;
    }
    next[name] = {
      text: typeof info.text === 'string' ? info.text : '',
      ...(typeof info.createdAt === 'string' ? { createdAt: info.createdAt } : {}),
      builtin: info.builtin === true,
      ...(typeof info.source === 'string' ? { source: info.source } : {}),
    };
  }
  // The backup's offered list too, so a starter it had deleted is not offered again.
  await saveMeta({ items: next, ...offeredField(offeredList((raw as any)?.offered)) });
  await rewritePlaylist(Object.keys(next));
  return { kept: Object.keys(next).length, dropped };
}
