// Shared tagging primitives. tagOne (one call per track, used by /library/retag)
// and tagBatch (one call per N tracks, positional, used by tag-library.ts) both
// yield the same per-track shape, validated against the live mood vocabulary.

import { z } from 'zod';
import { moodVocab } from '../settings.js';
import { djObject } from '../llm/sdk.js';
import { songGenres } from './subsonic.js';
import type { TaggerAcoustics } from './sound-line.js';
import { formatEvidence } from './tagger-evidence.js';
import { MANUAL_TAG_ENERGIES } from '../schemas/library.js';

// The schema is the contract on a native structured-output leg, so it says what
// the prompts say: both fields required and energy one of three, never null
// (#2488). A nullable, defaulted energy told the model null was a valid answer,
// and one model returned it for every track while naming moods.
//
// One TOP-LEVEL preprocess (the placement modelTolerant and clipText use) keeps
// the wire schema strict and repairs only what is not a real miss:
//   - energy: case and padding are forgiven ("Medium ");
//   - moods: omitted parses as [] (the old default);
//   - a "can't tell" answer (no moods) with no usable energy gets "medium", the
//     prompts' own can't-tell answer, so it still reaches recordTagAnswer as
//     untaggable and is remembered (#2283) instead of failing the batch on a
//     forced-tool leg, where the arguments are not held to the schema.
// An answer that names moods but no valid energy still fails the parse, and the
// batch salvages per track.
const TagShape = z.object({
  moods: z.array(z.string()),
  energy: z.enum(MANUAL_TAG_ENERGIES),
});

function repairTagAnswer(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (out.moods === undefined) out.moods = [];
  if (typeof out.energy === 'string') out.energy = out.energy.trim().toLowerCase();
  const cantTell = Array.isArray(out.moods) && out.moods.length === 0;
  if (cantTell && !(MANUAL_TAG_ENERGIES as readonly unknown[]).includes(out.energy)) out.energy = 'medium';
  return out;
}

export const TagSchema = z.preprocess(repairTagAnswer, TagShape);

export const BatchTagSchema = z.object({
  results: z.array(TagSchema),
});

// BUMP THIS when you change what the prompts below ASK FOR (mood guidance,
// energy scale, untaggable fallback, result shape, batch order). The re-tagging
// stamp keys off this number plus the live vocabulary, never the prompt text
// (#1548): a semantic change is invisible without a bump, a reword costs a full
// library re-tag with one.
//   1  title/artist/album/year/genre only
//   2  + the Sound:/Last.fm: evidence line, which outranks album reputation (#2281)
export const TAGGER_CONTRACT_VERSION = 2;

// How the prompts read the evidence line (formatEvidence). Shared so the two
// prompts can't drift on what outranks what.
function evidenceGuidance(): string {
  return `Some tracks carry an evidence line. "Sound:" was measured from that track's own audio: its tempo (a tempo marked "or half-time" may have been read at twice the pulse you hear), its key mode, and whether it is sung or instrumental. "Last.fm:" is what listeners tag the song or its artist with. This is evidence about the track, and it outranks what you know of the album or artist: a slow minor-key song is not "high" energy because the album around it is loud.`;
}

// Functions, not consts: the mood list is operator-editable and read live.
// Both prompts describe the RESULT and never the output channel — djObject picks
// the channel per leg, so channel wording here contradicts it (#1536).
export function taggerSystem(): string {
  return `You tag music tracks with mood and energy for a personal radio station.

For each track, the required result has this shape:
{
  "moods": [1-3 strings, each from this exact list: ${moodVocab().join(', ')}],
  "energy": "low" | "medium" | "high"
}

Choose moods that reflect how the track FEELS to listen to, not just its genre.
A spiritual Punjabi devotional is "spiritual" and "reflective" — not "cultural".
A high-BPM dance track is "energetic" and "workout" — not "celebratory" unless it sounds festive.
A slow rainy-day instrumental is "calm" and "rainy" — not "evening" just because it's chill.

${evidenceGuidance()}

If there is no evidence line and you genuinely cannot tell from the title/artist/album, the result is {"moods":[],"energy":"medium"}. Do not invent.`;
}

export function taggerBatchSystem(): string {
  return `You tag music tracks with mood and energy for a personal radio station.

You will be given a numbered list of tracks. The required result has this shape:
{
  "results": [
    { "moods": [...], "energy": "low" | "medium" | "high" },
    ...
  ]
}

The results array MUST have exactly one entry per input track, in the same order as the numbered list. Entry 1 in results corresponds to track 1, entry 2 to track 2, and so on.

For each entry:
- moods: 1-3 strings, each from this exact list: ${moodVocab().join(', ')}
- energy: "low" | "medium" | "high"

Choose moods that reflect how the track FEELS to listen to, not just its genre.
A spiritual Punjabi devotional is "spiritual" and "reflective" — not "cultural".
A high-BPM dance track is "energetic" and "workout" — not "celebratory" unless it sounds festive.
A slow rainy-day instrumental is "calm" and "rainy" — not "evening" just because it's chill.

${evidenceGuidance()}

If a track has no evidence line and you genuinely cannot tell from the title/artist/album, use {"moods":[],"energy":"medium"} for that entry. Do not invent.`;
}

export interface TaggableSong {
  title?: string;
  artist?: string;
  album?: string;
  year?: number | string | null;
  // OpenSubsonic multi-value genres alongside the legacy scalar.
  genres?: Array<string | { name?: string }> | null;
  genre?: string | null;
  // The measured evidence (#2281): the row's acoustics through taggerAcoustics,
  // which carries tempo, key and vocal evidence and nothing else, and its stored
  // Last.fm tags. Absent or empty adds no line: the track is tagged from its
  // metadata alone, blind.
  acoustics?: TaggerAcoustics | null;
  lastfmTags?: string[] | null;
  // The album's Discogs styles and genres (opt-in), printed beside Last.fm's
  // under their own label (crowd-tags-policy.ts). Absent adds nothing.
  discogsTags?: string[] | null;
}

export interface TagResult {
  moods: string[];
  // null only when the answer named none of the three. recordTagAnswer never
  // stores that as a tag (#2488).
  energy: (typeof MANUAL_TAG_ENERGIES)[number] | null;
  // True when the model named moods and none were in the vocabulary, so an
  // empty `moods` was a miss rather than its "can't tell" answer (#2283).
  offVocab?: boolean;
  // The label of the LLM leg that gave this answer, as djObject reports it:
  // the backup's when an unpinned call failed over (#2929). tagOne and
  // tagBatch always set it; recordTagAnswer stores the answer under it.
  answeredBy?: string;
}

export function sanitizeTag(parsed: { moods?: unknown; energy?: unknown }): TagResult {
  const vocab = moodVocab();
  const named = Array.isArray(parsed.moods)
    ? (parsed.moods as unknown[]).filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    : [];
  const moods = named.filter(m => vocab.includes(m)).slice(0, 3);
  const energy = (MANUAL_TAG_ENERGIES as readonly unknown[]).includes(parsed.energy)
    ? (parsed.energy as TagResult['energy'])
    : null;
  return named.length > 0 && moods.length === 0 ? { moods, energy, offVocab: true } : { moods, energy };
}

// One numbered entry: the metadata line, then the evidence line indented under
// it when there is one.
function formatSong(song: TaggableSong): string {
  const head =
    `Title: ${song.title || '?'} | ` +
    `Artist: ${song.artist || '?'} | ` +
    `Album: ${song.album || '?'} | ` +
    `Year: ${song.year || '?'} | ` +
    `Genre: ${songGenres(song).join(', ') || '?'}`;
  const { sound, discogs, lastfm } = formatEvidence(song);
  const evidence = [sound, discogs, lastfm].filter(Boolean).join(' | ');
  return evidence ? `${head}\n   ${evidence}` : head;
}

// `leg` pins the call to one LLM leg with no cross-leg failover: the dual-LLM
// tagger runs a consumer per leg and manages failover itself. Omitted = normal
// primary then fallback.
export interface TagOpts {
  leg?: 'primary' | 'fallback';
}

export async function tagOne(song: TaggableSong, opts: TagOpts = {}): Promise<TagResult> {
  const userPrompt =
    `Title: ${song.title}\n` +
    `Artist: ${song.artist || '?'}\n` +
    `Album: ${song.album || '?'}\n` +
    `Year: ${song.year || '?'}\n` +
    `Genre: ${songGenres(song).join(', ') || '?'}`;
  const { sound, discogs, lastfm } = formatEvidence(song);
  const evidence = [sound, discogs, lastfm].filter(Boolean).join('\n');

  let answeredBy: string | undefined;
  const parsed = await djObject({
    system: taggerSystem(),
    prompt: evidence ? `${userPrompt}\n${evidence}` : userPrompt,
    schema: TagSchema,
    temperature: 0.2,
    kind: 'tag-library',
    leg: opts.leg,
    onAnsweredBy: (label: string) => { answeredBy = label; },
  });
  return { ...sanitizeTag(parsed), answeredBy };
}

export async function tagBatch(songs: TaggableSong[], opts: TagOpts = {}): Promise<TagResult[]> {
  if (songs.length === 0) return [];
  const lines = songs.map((s, i) => `${i + 1}. ${formatSong(s)}`).join('\n');
  const userPrompt =
    `Tag these ${songs.length} tracks. Return one entry per track in the same order.\n\n${lines}`;

  let answeredBy: string | undefined;
  const parsed = await djObject({
    system: taggerBatchSystem(),
    prompt: userPrompt,
    schema: BatchTagSchema,
    temperature: 0.2,
    kind: 'tag-library-batch',
    leg: opts.leg,
    onAnsweredBy: (label: string) => { answeredBy = label; },
  });
  const results = Array.isArray(parsed.results) ? parsed.results : [];
  if (results.length !== songs.length) {
    throw new Error(`batch length mismatch: expected ${songs.length}, got ${results.length}`);
  }
  return results.map(r => ({ ...sanitizeTag(r), answeredBy }));
}
