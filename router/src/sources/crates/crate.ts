// A crate: a list of tracks cleared for broadcast, published as one JSON file
// (<baseUrl>/<id>.json) whose audio lives wherever its URLs point. This file
// is the whole format, and the reader a station trusts it through.
//
// A crate is read leniently per track and strictly as a whole: a track the
// reader cannot use is dropped with a note, so one bad entry never takes the
// station's music away, but a file that is not a crate, or holds no usable
// track, is an error. The stricter gate belongs to whoever publishes the crate.

import { z } from 'zod';

export const CRATE_SCHEMA = 1;
export const CRATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
// Travels as `crate-<id>` (host/ids.ts), which must fit the 64-char id cap.
const TRACK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;

export const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
};

const text = (max: number) => z.string().trim().min(1).max(max);

const trackSchema = z.object({
  id: z.string().regex(TRACK_ID_RE),
  title: text(300),
  artist: text(300),
  album: text(300).optional(),
  track: z.number().int().min(0).max(999).optional(),
  year: z.number().int().min(1000).max(9999).optional(),
  genres: z.array(text(60)).max(12).optional(),
  /** Seconds. */
  duration: z.number().positive().max(86_400).optional(),
  /** Bytes, and the SHA-256 of them: a download is kept only when both match. */
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  url: z.string().url(),
  cover: z.string().url().optional(),
  /** The licence the track is broadcast under, as a name ("CC BY 4.0"). Required: a crate holds nothing uncleared. */
  license: text(80),
  licenseUrl: z.string().url().optional(),
  /** The track's own page, for attribution. */
  sourceUrl: z.string().url().optional(),
});

const crateSchema = z.object({
  schema: z.literal(CRATE_SCHEMA),
  id: z.string().regex(CRATE_ID_RE),
  name: text(80),
  description: z.string().max(500).optional(),
  tracks: z.array(z.unknown()).max(20_000),
});

export interface CrateTrack extends z.infer<typeof trackSchema> {
  suffix: string;
  contentType: string;
}

export interface Crate {
  id: string;
  name: string;
  description?: string;
  tracks: CrateTrack[];
  /** Why each dropped entry was dropped. */
  dropped: string[];
}

// Audio and art come over https, or from the same origin as the crate file
// itself: whoever serves the crate over plain http (a mirror on the LAN, a
// test) already chose that for everything in it.
function allowedUrl(url: string, origin: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.origin === origin;
  } catch {
    return false;
  }
}

function suffixOf(url: string): string | undefined {
  const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
  const ext = m?.[1]?.toLowerCase();
  return ext && AUDIO_TYPES[ext] ? ext : undefined;
}

/**
 * Read a crate file fetched from `crateUrl`. Throws when it is not a usable
 * crate, or, given `expectedId`, when the file names another crate: a mirror
 * that serves one crate under another's name is not that crate.
 */
export function parseCrate(raw: unknown, crateUrl: string, expectedId?: string): Crate {
  const head = crateSchema.safeParse(raw);
  if (!head.success) {
    const schema = (raw as { schema?: unknown } | null)?.schema;
    if (typeof schema === 'number' && schema !== CRATE_SCHEMA) throw new Error(`crate schema ${schema} is newer than this station reads (${CRATE_SCHEMA}); update SUB/WAVE`);
    throw new Error(`not a crate file: ${head.error.issues[0]?.path.join('.') || 'root'} ${head.error.issues[0]?.message ?? 'is invalid'}`);
  }
  if (expectedId !== undefined && head.data.id !== expectedId) throw new Error(`the file at ${crateUrl} is crate '${head.data.id}', not '${expectedId}'`);
  const origin = new URL(crateUrl).origin;
  const tracks: CrateTrack[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  head.data.tracks.forEach((entry, i) => {
    const parsed = trackSchema.safeParse(entry);
    const label = `track ${i + 1}${typeof (entry as { id?: unknown } | null)?.id === 'string' ? ` (${(entry as { id: string }).id})` : ''}`;
    if (!parsed.success) return void dropped.push(`${label}: ${parsed.error.issues[0]?.path.join('.') || 'entry'} ${parsed.error.issues[0]?.message ?? 'is invalid'}`);
    const t = parsed.data;
    if (seen.has(t.id)) return void dropped.push(`${label}: duplicate id`);
    if (!allowedUrl(t.url, origin)) return void dropped.push(`${label}: url must be https`);
    const suffix = suffixOf(t.url);
    if (!suffix) return void dropped.push(`${label}: url does not end in a known audio extension`);
    seen.add(t.id);
    tracks.push({ ...t, cover: t.cover && allowedUrl(t.cover, origin) ? t.cover : undefined, suffix, contentType: AUDIO_TYPES[suffix]! });
  });
  if (!tracks.length) throw new Error(`crate '${head.data.id}' holds no usable track${dropped.length ? ` (${dropped[0]})` : ''}`);
  return { id: head.data.id, name: head.data.name, description: head.data.description, tracks, dropped };
}

/** The crate ids an operator typed: comma or space separated, deduped, invalid ones reported. */
export function parseCrateList(value: unknown): { ids: string[]; invalid: string[] } {
  const ids: string[] = [];
  const invalid: string[] = [];
  for (const part of String(value ?? '').split(/[\s,]+/).filter(Boolean)) {
    const id = part.toLowerCase();
    if (!CRATE_ID_RE.test(id)) invalid.push(part);
    else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, invalid };
}
