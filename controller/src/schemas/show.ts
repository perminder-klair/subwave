// Shared show schema — run by validateShowsStrict (the update() chokepoint),
// normalizeShows (the lenient load path), the POST /shows route middleware and
// the mirrored browser copy.
//
// A FACTORY because a show cannot be validated against itself: personaId must
// name a real persona, moods a live mood, themeId an installed theme, and the
// two track-length fields clear a crossfade-derived floor. Those four travel as
// ONE ShowSchemaContext, never unpacked into separate arguments.
//
// Impure rules (id minting, cross-row dedupe) live in show-server.ts, which is
// not mirrored.
import { z } from 'zod';

// Entity id: shows, personas and skills share this pattern, re-declared per
// module (zod-only imports). settings/vocab.ts re-exports it as ID_RE.
export const SHOW_ID_RE = /^[a-z0-9_]{3,32}$/;

export const SHOWS_LIMIT = 64;
export const SHOW_NAME_MAX = 60;
export const SHOW_TOPIC_MAX = 2000;
// Listener-facing blurb (#2358): plain text, the show's twin of a persona's
// tagline. `topic` stays the DJ's brief; this one never reaches a prompt.
export const SHOW_DESCRIPTION_MAX = 300;
export const GUESTS_PER_SHOW = 3;
// Keep this in step with schemas/persona.ts's PERSONA_LIMIT. A show may choose
// from the full roster, but the stored candidate list still needs a hard cap.
export const SHOW_GENERATION_CANDIDATES_MAX = 48;
export const SUB_SHOW_SKILLS_MAX = 128;
export const SHOW_GENERATION_PROMPT_MAX = SHOW_TOPIC_MAX;
export const SHOW_GENERATION_TEMPLATES = ['dj-choice', 'common-ground', 'deep-discovery', 'outside-comfort-zone', 'time-capsule'] as const;
export const SHOW_GENERATION_MODES = ['fixed', 'generated'] as const;
export const PLAYLISTS_PER_SHOW = 10;
export const EXCLUDED_PLAYLISTS_PER_SHOW = 10;
// Per-show jingle filenames / bed names the automatic draws may use (#1875, #1188).
export const SHOW_IMAGING_ALLOWLIST_MAX = 64;
const SHOW_IMAGING_ITEM_MAX = 128;
// Per-attribute ceiling on the multi-value music filters (#929).
export const SHOW_FILTER_VALUES_MAX = 15;
export const SHOW_GENRE_MAX = 64;
export const SHOW_SEGMENT_SKILL_MAX = 64;
export const SHOW_THEME_ID_MAX = 64;

// Freeform organisation tags, the twin of skill.ts's SKILL_TAG_RE (re-declared
// for the same zod-only reason).
export const SHOW_TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const SHOW_TAG_MAX = 24;
export const TAGS_PER_SHOW_LIMIT = 8;
export const SHOW_YEAR_MIN = 1900;
export const SHOW_YEAR_MAX = 2100;
// Also the STATION-wide cap's ceiling; settings/defaults.ts BOUNDS reads it
// from here so the two cannot drift.
export const SHOW_MAX_TRACK_SECONDS = 36000;
// Ceiling on the per-show minimum-track-length FLOOR (#1573). Far below
// SHOW_MAX_TRACK_SECONDS on purpose: a ten-hour cap is a harmless "no cap", a
// ten-hour floor is a show that can never pick anything. Twinned with
// schemas/settings.ts's PICKER_MIN_TRACK_LENGTH_BOUNDS.max — separate
// declarations of one number, so they must move together.
export const SHOW_MIN_TRACK_LENGTH_MAX = 3600;

export const SHOW_ENERGY = ['low', 'medium', 'high'] as const;
export const SHOW_VOCALS = ['instrumental', 'vocal'] as const;

// DJ Hot Mix (music/hot-mix-policy.ts owns what the switch does): the show's
// seams are beat-matched by the controller's planner (music/hot-mix-seam.ts)
// on a mixer that built its tempo stretch, and the safe transition airs where
// they cannot be. The step is the widest tempo gap, in %, the planner syncs
// by moving the incoming track alone; up to twice it the gap is split between
// the two tracks, past that the seam takes the safe transition. The default
// is the gap a DJ closes by syncing the incoming track alone. The same step
// bounds the picks: each track the DJ picks for the show sits at most this far
// (octave-safe) from its anchor, the curve's tempo where it airs, or the track
// before it when the show has no curve.
export const HOT_MIX_STEP_PCT_DEFAULT = 3;
export const HOT_MIX_STEP_PCT_MIN = 1;
export const HOT_MIX_STEP_PCT_MAX = 20;
// The curve: a few (position % of the show's running time, BPM) points.
export const HOT_MIX_CURVE_POINTS_MAX = 8;
export const HOT_MIX_BPM_MIN = 40;
export const HOT_MIX_BPM_MAX = 220;
export type HotMixCurvePoint = { at: number; bpm: number };
// `closeRequests` is the block's own toggle, on by default: a listener's ask is
// a tempo jump or an unmixable pair by nature, so a mixed show starts closed
// and the operator may open it (util/requests-open.ts).
// `phraseBars` is how many bars two tracks overlap at a beat mix. `phraseMix`
// places that overlap on the tracks' measured hard kicks instead of searching
// for a window (music/phrase-mix-policy.ts), and `preferPhraseReady`
// (meaningful only with it) offers the DJ the tracks it can place first
// (music/phrase-ready-policy.ts). A show that turns Hot Mix on gets the whole
// feature: both are on, and an absent key reads as on. A transition whose
// tracks have no usable structure is searched for instead.
// `stemMixes` lets a stem mix join a pair the show can't beat-match, instead of
// its safe transition (broadcast/regular-stem-mode.ts stemMixesAllowedIn). Off
// by default and stored only when on, so an earlier block keeps its bytes.
export const HOT_MIX_PHRASE_BARS = [8, 16, 24, 32] as const;
export const HOT_MIX_PHRASE_BARS_DEFAULT = 16;
export type HotMixConfig = {
  enabled: boolean; maxStepPct: number; curve: HotMixCurvePoint[]; closeRequests: boolean;
  phraseBars: number; phraseMix: boolean; preferPhraseReady: boolean;
  stemMixes?: true;
};

// What an era-suspect album IS, set (or confirmed) by the operator in Library →
// Era and pre-filled from the title (music/album-kind.ts). Declared here, not
// there, because a show can leave out whole kinds (`excludedAlbumKinds`) and
// schema modules import only zod. Order is the admin dropdown's.
export const ALBUM_KINDS = [
  'best-of', 'themed', 'label', 'dj-mix', 'dj-choice', 'original-album', 'reissue',
  'soundtrack', 'tribute', 'chart', 'live', 'box-set', 'sampler',
] as const;
export type AlbumKind = (typeof ALBUM_KINDS)[number];
export const ALBUM_KIND_LABELS: Record<AlbumKind, string> = {
  'best-of': 'Best Of',
  themed: 'Themed Compilation',
  label: 'Label Compilation',
  'dj-mix': 'DJ Mix',
  'dj-choice': 'DJ Choice',
  'original-album': 'Original Album',
  reissue: 'Reissue or Remaster',
  soundtrack: 'Soundtrack',
  tribute: 'Tribute or Covers',
  chart: 'Chart or Dated Hits',
  live: 'Live or Festival',
  'box-set': 'Box Set',
  sampler: 'Sampler or Promo',
};

export type EraWindow = { fromYear: number | null; toYear: number | null };

/**
 * Everything a show can only be judged against from outside itself. Four fields
 * are NULLABLE and null always means "this caller cannot check that rule", which
 * is how the lenient load path and the strict save path share one schema:
 *
 *   - `moodNames: null` — load runs before the mood cache exists.
 *   - `themeIds: null` — load has no theme registry; a stale id is harmless.
 *   - `minTrackSeconds: null` — the crossfade-derived floor under BOTH
 *     maxTrackSeconds and minTrackLengthSeconds; load clamps to hard bounds.
 *   - `personaIds: null` — a shape-only caller cannot know the effective roster
 *     when the same patch may replace it. The strict save path supplies the
 *     resolved roster and remains the membership chokepoint.
 */
export interface ShowSchemaContext {
  personaIds: string[] | null;
  moodNames: string[] | null;
  themeIds: string[] | null;
  minTrackSeconds: number | null;
}

// `=== true` rather than z.boolean(): both paths read these that way, so
// tightening only the schema would make load and save disagree.
const showBool = () => z.unknown().optional().transform((v) => v === true);

// Explicit null reads as "absent" on every OPTIONAL field. zod's `.default()`
// fires only on undefined, and update() re-validates the whole array, so one
// null field on one show would otherwise fail the entire shows/schedule save.
const nullToUndefined = (v: unknown) => (v == null ? undefined : v);

// Trimmed, non-empty, capped, de-duplicated, in first-seen order — the shape
// every one of a show's list filters takes. `key` is what dedup compares, so
// genres can be case-insensitive while ids are exact.
function showStringList(opts: {
  max: number;
  itemMax?: number;
  itemError?: string;
  values?: readonly string[];
  key?: (v: string) => string;
  overflowError: string;
}) {
  let item = z.string({ error: opts.itemError ?? 'must be a string' }).trim();
  if (opts.itemMax) item = item.max(opts.itemMax, opts.itemError ?? `must be ${opts.itemMax} characters or fewer`);
  const base = opts.values
    ? z.enum(opts.values as [string, ...string[]], {
        error: `must be one of: ${(opts.values as readonly string[]).join(', ')}`,
      })
    : item;
  return z.preprocess(
    nullToUndefined,
    z
      .array(base)
      .max(opts.max, opts.overflowError)
      .default([])
      .transform((xs) => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const v of xs) {
          if (!v) continue;
          const k = opts.key ? opts.key(v) : v;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(v);
        }
        return out;
      }),
  );
}

// Per-show jingle filenames / bed names: same shape on save and on load.
const IMAGING_ALLOWLIST_REPAIR = { max: SHOW_IMAGING_ALLOWLIST_MAX, itemMax: SHOW_IMAGING_ITEM_MAX };
const imagingAllowlist = () => showStringList({
  ...IMAGING_ALLOWLIST_REPAIR,
  overflowError: `must have at most ${SHOW_IMAGING_ALLOWLIST_MAX} entries`,
});

// One era-window year bound, shared by showYear and the load path's
// repairEraWindow. null / '' means "open end"; a numeric string is accepted
// (<input type=number>). `validEraYear` is exported for the admin editor (#1599)
// and owns only the integer-and-range test — eraYearOf deliberately does not
// trim, so the editor keeps its own.
const eraYearOf = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));
export const validEraYear = (n: number | null): boolean =>
  n == null || (Number.isInteger(n) && n >= SHOW_YEAR_MIN && n <= SHOW_YEAR_MAX);

const showYear = z
  .union([z.null(), z.literal(''), z.number(), z.string()])
  .optional()
  .transform((v) => eraYearOf(v))
  .refine(validEraYear, `must be an integer between ${SHOW_YEAR_MIN} and ${SHOW_YEAR_MAX}`);

const showEra = z
  .object({ fromYear: showYear, toYear: showYear })
  .refine(
    (w) => w.fromYear == null || w.toYear == null || w.fromYear <= w.toYear,
    'fromYear must be less than or equal to toYear',
  );

/**
 * The legacy singular fields #929 replaced with plural lists. BOTH paths migrate
 * them, and the migration runs INSIDE the schema (the preprocess in showSchema)
 * because z.object strips unknown keys: parsing the object directly would drop a
 * legacy `mood` and report success.
 */
export const LEGACY_SHOW_FIELDS = [
  'mood',
  'genre',
  'energy',
  'fromYear',
  'toYear',
  'maxTrackMinutes',
] as const;

/** Fill the plural fields from any legacy singular ones. `genre` splits on
 *  commas — operators crammed several into the one free-text field. */
export function migrateLegacyShowFields(raw: unknown): Record<string, unknown> {
  const rec = { ...(raw as Record<string, unknown>) };
  if (!Array.isArray(rec.moods) && rec.mood != null && rec.mood !== '') rec.moods = [rec.mood];
  if (!Array.isArray(rec.genres) && typeof rec.genre === 'string' && rec.genre.trim()) {
    rec.genres = rec.genre.split(',');
  }
  if (!Array.isArray(rec.energies) && rec.energy != null && rec.energy !== '') {
    rec.energies = [rec.energy];
  }
  if (!Array.isArray(rec.eras) && (rec.fromYear != null || rec.toYear != null)) {
    rec.eras = [{ fromYear: rec.fromYear ?? null, toYear: rec.toYear ?? null }];
  }
  if ((rec.maxTrackSeconds == null || rec.maxTrackSeconds === '') &&
      rec.maxTrackMinutes != null && rec.maxTrackMinutes !== '') {
    rec.maxTrackSeconds = Number(rec.maxTrackMinutes) * 60;
  }
  for (const k of LEGACY_SHOW_FIELDS) delete rec[k];
  return rec;
}

// Array or comma string — the two wire shapes every tag surface takes. Trimmed,
// lowercased, empties dropped, deduped in first-seen order.
function showTagList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return list.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean);
}

const showTags = z
  .union([z.null(), z.array(z.unknown()), z.string()])
  .optional()
  .transform((v) => (v == null ? [] : showTagList(v)))
  .check((c) => {
    for (const tag of c.value) {
      if (!SHOW_TAG_RE.test(tag)) {
        c.issues.push({
          code: 'custom',
          input: c.value,
          message: `invalid tag "${tag}" — lowercase slugs (a-z, 0-9, hyphens), max ${SHOW_TAG_MAX} chars`,
        });
      }
    }
    if (new Set(c.value).size > TAGS_PER_SHOW_LIMIT) {
      c.issues.push({
        code: 'custom',
        input: c.value,
        message: `must have at most ${TAGS_PER_SHOW_LIMIT} entries`,
      });
    }
  })
  .transform((toks) => [...new Set(toks)]);

export function showSchema(ctx: ShowSchemaContext) {
  // Migration must run BEFORE the object parse: z.object strips unknown keys, so
  // by the time a field schema sees the value the legacy keys are gone.
  return z.preprocess(
    (raw) => (raw && typeof raw === 'object' ? migrateLegacyShowFields(raw) : raw),
    showObjectSchema(ctx),
  );
}

function showObjectSchema(ctx: ShowSchemaContext) {
  return z
    .object({
      // Optional (a new show has no id yet) and a MALFORMED one is re-minted
      // rather than rejected, unlike a webhook id: a show id is what every
      // weekly-grid slot points at, so rejecting one would refuse the restore.
      id: z
        .string()
        .regex(SHOW_ID_RE, 'id must be 3-32 characters: lowercase letters, digits or underscores')
        .optional()
        .catch(undefined),
      name: z
        .string({ error: 'name must be 1-60 chars' })
        .trim()
        .min(1, 'name must be 1-60 chars')
        .max(SHOW_NAME_MAX, `name must be 1-${SHOW_NAME_MAX} chars`),
      topic: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_TOPIC_MAX, `topic must be 0-${SHOW_TOPIC_MAX} chars`)
          .default(''),
      ),
      personaId: z
        .string({ error: 'Pick a host persona' })
        .refine((v) => ctx.personaIds == null || ctx.personaIds.includes(v), 'must reference an existing persona'),
      // Host exclusion and dedupe happen in the object transform below.
      guestPersonaIds: z.preprocess(
        nullToUndefined,
        z
          .array(
            z
              .string()
              .refine(
                (v) => ctx.personaIds == null || ctx.personaIds.includes(v),
                'must reference existing personas',
              ),
          )
          .max(GUESTS_PER_SHOW, `must have at most ${GUESTS_PER_SHOW} entries`)
          .default([]),
      ),
      banter: showBool(),
      // Long skill segments may take a genuine music-free break. This is a
      // show-level opt-in: unscheduled/autonomous programming keeps ducking.
      pauseTalk: showBool(),
      programme: showBool(),
      // Free text, resolved against the live skill catalog at air time.
      segmentSkill: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_SEGMENT_SKILL_MAX, `must be ${SHOW_SEGMENT_SKILL_MAX} characters or fewer`)
          .default(''),
      ),
      preparationSkill: z.preprocess(nullToUndefined, z.string().trim().max(SHOW_SEGMENT_SKILL_MAX).default('')),
      generation: showGenerationSchema().optional(),
      // Empty means "Any": the autonomous dominantMood chain applies on air.
      moods: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        values: ctx.moodNames ?? undefined,
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      // A stale id is DROPPED to '' rather than rejected (#917): update()
      // re-validates the whole array, so throwing would brick every shows and
      // schedule save. The caller reports the drop; this module stays pure.
      themeId: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_THEME_ID_MAX)
          .default('')
          .transform((v) => (!v || !ctx.themeIds || ctx.themeIds.includes(v) ? v : '')),
      ),
      // Resolved fuzzily against the live library at pick time. Case-insensitive
      // dedupe.
      genres: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        itemMax: SHOW_GENRE_MAX,
        itemError: `genres entries must be ${SHOW_GENRE_MAX} characters or fewer`,
        key: (v) => v.toLowerCase(),
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      energies: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        values: SHOW_ENERGY,
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      // Windows with no bound are dropped; the rest dedupe on the pair.
      eras: z.preprocess(
        nullToUndefined,
        z
          .array(showEra)
          .max(SHOW_FILTER_VALUES_MAX, `must have at most ${SHOW_FILTER_VALUES_MAX} entries`)
          .default([])
          .transform((xs) => {
            const seen = new Set<string>();
            const out: EraWindow[] = [];
            for (const w of xs) {
              if (w.fromYear == null && w.toYear == null) continue;
              const k = `${w.fromYear ?? ''}:${w.toYear ?? ''}`;
              if (seen.has(k)) continue;
              seen.add(k);
              out.push({ fromYear: w.fromYear, toYear: w.toYear });
            }
            return out;
          }),
      ),
      // One value, not a list: wanting both is wanting neither. '' is no
      // constraint, so a show predating the field round-trips unchanged.
      vocals: z
        .union([z.null(), z.literal(''), z.enum(SHOW_VOCALS)])
        .optional()
        .transform((v) => v ?? ''),
      // Opt-in hard filter across every set music constraint. The legacy
      // genre-only `genreStrict` is NOT migrated: this toggle now spans
      // mood/genre/era/energy and would harden filters a show never opted into.
      filtersStrict: showBool(),
      // null = inherit the station default, 0 = unlimited, >0 = this show's cap.
      maxTrackSeconds: z
        .union([z.null(), z.literal(''), z.number(), z.string()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : Number(v)))
        .refine(
          (n) =>
            n == null ||
            (Number.isInteger(n) && n >= 0 && n <= SHOW_MAX_TRACK_SECONDS),
          `must be an integer between 0 and ${SHOW_MAX_TRACK_SECONDS}`,
        )
        // Shows have no crossfade of their own, so the floor is the station's;
        // 0 (inherit/unlimited) stays allowed.
        .refine(
          (n) => n == null || n === 0 || ctx.minTrackSeconds == null || n >= ctx.minTrackSeconds,
          `must be 0 (inherit/unlimited) or at least the station's minimum track length`,
        ),
      // Minimum track length (#1573): null = inherit picker.minTrackLengthSeconds,
      // 0 = no floor, >0 = this show's floor. Unlike the cap this is a SELECTION
      // filter — a short interlude cannot be lengthened on air — and it carries
      // the same crossfade-derived lower bound. 0 always stays allowed.
      minTrackLengthSeconds: z
        .union([z.null(), z.literal(''), z.number(), z.string()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : Number(v)))
        .refine(
          (n) =>
            n == null ||
            (Number.isInteger(n) && n >= 0 && n <= SHOW_MIN_TRACK_LENGTH_MAX),
          `must be an integer between 0 and ${SHOW_MIN_TRACK_LENGTH_MAX}`,
        )
        .refine(
          (n) => n == null || n === 0 || ctx.minTrackSeconds == null || n >= ctx.minTrackSeconds,
          `must be 0 (inherit/no floor) or at least the station's minimum track length`,
        ),
      // Show-boundary fade (#1574). TRI-STATE like maxTrackSeconds: null =
      // inherit. A plain showBool() would read an untouched show as an explicit
      // false and opt it out of a station default just turned on.
      fadeAtShowEnd: z
        .union([z.null(), z.literal(''), z.boolean()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : v)),
      // Shape-checked only: ids resolve against live Navidrome at pick time.
      playlistIds: showStringList({
        max: PLAYLISTS_PER_SHOW,
        overflowError: `must have at most ${PLAYLISTS_PER_SHOW} entries`,
      }),
      playlistStrict: showBool(),
      // Full rotation (#1612): every track in the anchor playlist airs once
      // before any repeats, the no-repeat window becoming the resolved
      // playlist's size (recomputed per pick). A NO-OP without `playlistStrict`
      // rather than a validation error, so a half-configured show still saves.
      // The window is counted AFTER strict locks and excluded playlists, in
      // music/show-recency.ts.
      playlistExhaust: showBool(),
      // Play in order: picks walk the anchor top to bottom (several playlists
      // back to back, in playlistIds order), resume where the last airing left
      // off and wrap at the end. A NO-OP without `playlistStrict`, for the same
      // reason as playlistExhaust: a soft anchor mixes other tracks in, so a
      // running order has nothing to be true of. Supersedes playlistExhaust
      // when on. The walk and its position live in music/playlist-order.ts.
      playlistInOrder: showBool(),
      excludedPlaylistIds: showStringList({
        max: EXCLUDED_PLAYLISTS_PER_SHOW,
        overflowError: `must have at most ${EXCLUDED_PLAYLISTS_PER_SHOW} entries`,
      }),
      // A clean show: tracks tagged explicit stay off air (music/explicit-policy.ts).
      // Stands alone, not one of the filters filtersStrict governs.
      excludeExplicit: showBool(),
      // Album kinds this show never plays (Library → Era sets a kind per album),
      // e.g. 'dj-mix': a track cut out of a continuous mix starts and ends
      // mid-blend. Hard-dropped with the excluded playlists
      // (show-playlist.resolveExcludedPlaylistIds). [] = no constraint.
      excludedAlbumKinds: showStringList({
        max: ALBUM_KINDS.length,
        values: ALBUM_KINDS,
        overflowError: `must have at most ${ALBUM_KINDS.length} entries`,
      }),
      // Organisation only, declared LAST so persisted key order is unchanged.
      // Unlike every other list here a bad entry is REFUSED rather than dropped:
      // a tag is typed by hand and must not vanish on save. The load twin
      // (repairShowTags) drops instead.
      tags: showTags,
      // Imaging allowlists: jingle filenames and bed names the automatic draws
      // may use while this show is on air. Empty = every one. Shape-checked
      // only, like playlistIds: a deleted entry matches nothing at pick time.
      allowedJingles: imagingAllowlist(),
      allowedBeds: imagingAllowlist(),
      // What listeners read on the schedule and the On Now card (#2358). ''
      // means "not set": listener surfaces fall back to `topic`. Never read by
      // a model path; `topic` alone is the DJ's brief. Declared last so the
      // persisted key order is otherwise unchanged.
      description: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_DESCRIPTION_MAX, `description must be 0-${SHOW_DESCRIPTION_MAX} chars`)
          .default(''),
      ),
      // Listener requests closed while this show is on air (a live set, an
      // album played start to finish). Off by default, and off is requests as
      // they always were. The decision is util/requests-open.ts; operator
      // pushes never pass through it. Declared last for the key order.
      closeRequests: showBool(),
    })
    // Needs two fields at once, so it cannot live on guestPersonaIds.
    .check((c) => {
      if (c.value.preparationSkill && c.value.preparationSkill === c.value.segmentSkill) {
        c.issues.push({ code: 'custom', input: c.value.segmentSkill, path: ['segmentSkill'], message: 'must differ from the show preparation skill' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.preparationSkill) {
        c.issues.push({ code: 'custom', input: c.value.preparationSkill, path: ['preparationSkill'], message: 'cannot be combined with generated show planning yet' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.generation.template === 'outside-comfort-zone' && c.value.guestPersonaIds.length) {
        c.issues.push({ code: 'custom', input: c.value.guestPersonaIds, path: ['guestPersonaIds'], message: 'Outside the Comfort Zone does not use guests' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.generation.template === 'common-ground'
        && c.value.generation.guestMode === 'fixed' && c.value.guestPersonaIds.length !== 1) {
        c.issues.push({ code: 'custom', input: c.value.guestPersonaIds, path: ['guestPersonaIds'], message: 'Common Ground requires exactly one selected guest' });
      }
      if (c.value.guestPersonaIds.includes(c.value.personaId)
        && !(c.value.generation?.mode === 'generated' && c.value.generation.hostMode === 'random')) {
        c.issues.push({
          code: 'custom',
          input: c.value.guestPersonaIds,
          path: ['guestPersonaIds'],
          message: "must not include the show's host persona",
        });
      }
    })
    .transform((s) => ({
      ...s,
      programme: s.generation?.mode === 'generated' ? false : s.programme,
      guestPersonaIds: [...new Set(s.guestPersonaIds)].filter((id) =>
        (s.generation?.mode === 'generated' && s.generation.hostMode === 'random') || id !== s.personaId),
    }));
}

const generationGuestCountSchema = z.object({
  min: z.number().int().min(0).max(GUESTS_PER_SHOW).default(0),
  max: z.number().int().min(0).max(GUESTS_PER_SHOW).default(0),
}).check((c) => {
  if (c.value.min > c.value.max) {
    c.issues.push({ code: 'custom', input: c.value.min, path: ['min'], message: 'must be less than or equal to max' });
  }
});

function showGenerationSchema() {
  const schema = z.object({
    // Missing generation config is a legacy/ordinary fixed show.
    mode: z.enum(SHOW_GENERATION_MODES).default('fixed'),
    template: z.enum(SHOW_GENERATION_TEMPLATES).default('dj-choice'),
    // Episode titles are generated by default; custom titles are reused for
    // each airing of this saved variant.
    nameMode: z.enum(['random', 'custom']).default('random'),
    customName: z.preprocess(
      nullToUndefined,
      z.string().trim().max(SHOW_NAME_MAX, `must be ${SHOW_NAME_MAX} characters or fewer`).default(''),
    ),
    planningPrompt: z.preprocess(
      nullToUndefined,
      z.string().trim().max(SHOW_GENERATION_PROMPT_MAX, `must be ${SHOW_GENERATION_PROMPT_MAX} characters or fewer`).default(''),
    ),
    // Fixed uses personaId; random draws from the station-wide Sub/Shows pool.
    hostMode: z.enum(['fixed', 'random']).default('fixed'),
    // Fixed uses guestPersonaIds; random draws a bounded count from the station-wide pool.
    guestMode: z.enum(['none', 'fixed', 'random']).default('fixed'),
    guestCount: generationGuestCountSchema.default({ min: 0, max: 0 }),
    // null means no minimum. No numeric default was agreed in the proposal.
    minimumCoverage: z.preprocess(
      nullToUndefined,
      z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    ),
  }).check((c) => {
    if (c.value.mode !== 'generated') return;
    if (c.value.template === 'outside-comfort-zone' && (c.value.guestMode !== 'none' || c.value.guestCount.min !== 0 || c.value.guestCount.max !== 0)) {
      c.issues.push({ code: 'custom', input: c.value.guestMode, path: ['guestMode'], message: 'Outside the Comfort Zone requires a solo host' });
    }
    if (c.value.template === 'common-ground' && (c.value.guestMode === 'none'
      || (c.value.guestMode === 'random' && (c.value.guestCount.min !== 1 || c.value.guestCount.max !== 1)))) {
      c.issues.push({ code: 'custom', input: c.value.guestMode, path: ['guestMode'], message: 'Common Ground requires one random guest or one selected guest' });
    }
    if (c.value.nameMode === 'custom' && !c.value.customName) {
      c.issues.push({ code: 'custom', input: c.value.customName, path: ['customName'], message: 'enter a custom episode name' });
    }
  });
  return z.preprocess(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const value = raw as Record<string, unknown>;
    if (value.template === 'outside-comfort-zone') return { ...value, guestMode: value.guestMode ?? 'none', guestCount: value.guestCount ?? { min: 0, max: 0 } };
    return value.template === 'common-ground' ? {
      ...value, guestMode: value.guestMode ?? 'random', guestCount: value.guestCount ?? { min: 1, max: 1 },
    } : raw;
  }, schema);
}

/** Station-wide pools used by generated Sub/Shows. null means all options. */
export function subShowsSettingsSchema(personaIds: string[] | null = null) {
  const personaPool = z.array(z.string().regex(SHOW_ID_RE, 'must be a valid persona id'))
    .max(SHOW_GENERATION_CANDIDATES_MAX, `must have at most ${SHOW_GENERATION_CANDIDATES_MAX} entries`)
    .transform(ids => [...new Set(ids)])
    .nullable()
    .default(null)
    .check(c => {
      if (c.value && personaIds && c.value.some(id => !personaIds.includes(id))) {
        c.issues.push({ code: 'custom', input: c.value, message: 'must reference existing personas' });
      }
    });
  return z.object({
    eligibleHostPersonaIds: personaPool,
    eligibleGuestPersonaIds: personaPool,
    eligibleSkillNames: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,48}$/, 'must be a valid DJ Skill name'))
      .max(SUB_SHOW_SKILLS_MAX, `must have at most ${SUB_SHOW_SKILLS_MAX} entries`)
      .transform(names => [...new Set(names)])
      .nullable()
      .default(null),
  });
}

export type SubShowsSettings = z.output<ReturnType<typeof subShowsSettingsSchema>>;
export function repairSubShowsSettings(raw: unknown, personaIds: string[]): SubShowsSettings {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const repairList = (items: unknown, valid: (item: string) => boolean, max: number): string[] | null => {
    if (items === null) return null;
    if (!Array.isArray(items)) return null;
    return [...new Set(items.filter((item): item is string => typeof item === 'string' && valid(item)))].slice(0, max);
  };
  const parsed = subShowsSettingsSchema(null).safeParse({
    eligibleHostPersonaIds: repairList(value.eligibleHostPersonaIds, id => SHOW_ID_RE.test(id) && personaIds.includes(id), SHOW_GENERATION_CANDIDATES_MAX),
    eligibleGuestPersonaIds: repairList(value.eligibleGuestPersonaIds, id => SHOW_ID_RE.test(id) && personaIds.includes(id), SHOW_GENERATION_CANDIDATES_MAX),
    eligibleSkillNames: repairList(value.eligibleSkillNames, name => /^[a-z0-9][a-z0-9-]{0,48}$/.test(name), SUB_SHOW_SKILLS_MAX),
  });
  return parsed.success ? parsed.data : { eligibleHostPersonaIds: null, eligibleGuestPersonaIds: null, eligibleSkillNames: null };
}

export type ShowParsed = z.output<ReturnType<typeof showSchema>>;
export type Show = ShowParsed & { id: string };
export type ShowGenerationConfig = z.output<ReturnType<typeof showGenerationSchema>>;

export function showsSchema(ctx: ShowSchemaContext) {
  // Explicit array-level error, phrased WITHOUT the key because both callers
  // root this schema at 'shows'.
  return z
    .array(showSchema(ctx), { error: 'must be an array' })
    .max(SHOWS_LIMIT, `must be at most ${SHOWS_LIMIT} entries`);
}

// POST /shows submits ONE show under a `show` key and merges it server-side.
export function showPostSchema(ctx: ShowSchemaContext) {
  return z.object({ show: showSchema(ctx) });
}

// Lenient per-field repairs (the LOAD path). normalizeShows repairs a stored
// show field-by-field BEFORE running the schema, so a stale value costs the show
// that value, not the show. They live here, beside the rules they repair
// against: a repair that drifts from the schema drops the row at boot.

/** One era window, repaired: numeric-string years accepted, out-of-range or
 *  backwards windows dropped as null rather than failing the show. */
export function repairEraWindow(raw: unknown): EraWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { fromYear?: unknown; toYear?: unknown };
  const fromYear = eraYearOf(rec.fromYear);
  const toYear = eraYearOf(rec.toYear);
  if (!validEraYear(fromYear) || !validEraYear(toYear)) return null;
  if (fromYear == null && toYear == null) return null;
  if (fromYear != null && toYear != null && fromYear > toYear) return null;
  return { fromYear, toYear };
}

// The lenient twin of showStringList: where the schema REJECTS a non-string or
// over-cap entry, this drops or truncates.
export function repairShowStringList(
  raw: unknown,
  opts: { max: number; itemMax?: number; values?: readonly string[]; key?: (v: string) => string },
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const v = opts.itemMax ? item.trim().slice(0, opts.itemMax) : item.trim();
    if (!v) continue;
    if (opts.values && !opts.values.includes(v)) continue;
    const k = opts.key ? opts.key(v) : v;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
    if (out.length >= opts.max) break;
  }
  return out;
}

/** Tags, repaired. The cap applies AFTER the validity filter so a list padded
 *  with junk still yields the operator's real tags. */
export function repairShowTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().toLowerCase();
    if (!SHOW_TAG_RE.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= TAGS_PER_SHOW_LIMIT) break;
  }
  return out;
}

/** Repair generated-show settings without losing the ordinary show on load. */
function repairShowGeneration(raw: unknown, hasPreparationSkill: boolean): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const hostMode = value.hostMode === 'random' ? 'random' : 'fixed';
  const rawCount = value.guestCount && typeof value.guestCount === 'object'
    ? value.guestCount as Record<string, unknown>
    : {};
  const min = rawCount.min;
  const max = rawCount.max;
  const validCount = Number.isInteger(min) && Number.isInteger(max)
    && Number(min) >= 0 && Number(max) <= GUESTS_PER_SHOW && Number(min) <= Number(max);
  const minimumCoverage = value.minimumCoverage;
  const guestMode = value.guestMode === 'none' || value.guestMode === 'random' ? value.guestMode : 'fixed';
  return {
    // Artist preparation is not composable with generated planning yet, so a
    // malformed stored combination keeps the show in its ordinary mode.
    mode: hasPreparationSkill ? 'fixed' : SHOW_GENERATION_MODES.includes(value.mode as typeof SHOW_GENERATION_MODES[number]) ? value.mode : 'fixed',
    template: SHOW_GENERATION_TEMPLATES.includes(value.template as typeof SHOW_GENERATION_TEMPLATES[number]) ? value.template : 'dj-choice',
    nameMode: value.nameMode === 'custom' && typeof value.customName === 'string' && value.customName.trim() ? 'custom' : 'random',
    customName: typeof value.customName === 'string' ? value.customName.trim().slice(0, SHOW_NAME_MAX) : '',
    planningPrompt: typeof value.planningPrompt === 'string' ? value.planningPrompt.slice(0, SHOW_GENERATION_PROMPT_MAX) : '',
    hostMode,
    guestMode: value.template === 'outside-comfort-zone' ? 'none' : value.template === 'common-ground' ? value.guestMode === 'fixed' ? 'fixed' : 'random' : guestMode,
    guestCount: value.template === 'outside-comfort-zone' ? { min: 0, max: 0 } : value.template === 'common-ground' ? { min: 1, max: 1 } : validCount ? { min: Number(min), max: Number(max) } : { min: 0, max: 0 },
    minimumCoverage: Number.isSafeInteger(minimumCoverage) && Number(minimumCoverage) >= 0 ? Number(minimumCoverage) : null,
  };
}

// A number field the editor may send as a numeric string (<input type=number>).
const numberLike = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v);

function orderCurve(points: HotMixCurvePoint[]): HotMixCurvePoint[] {
  const byAt = new Map<number, number>();
  for (const p of points) byAt.set(p.at, p.bpm);
  return [...byAt.entries()].sort((a, b) => a[0] - b[0]).map(([at, bpm]) => ({ at, bpm }));
}

const isPhraseBars = (v: number): boolean => (HOT_MIX_PHRASE_BARS as readonly number[]).includes(v);

/** The Hot Mix block, repaired: anything malformed reads as off and an
 *  out-of-bounds or unreadable step or phrase length as the default. Also how the planner
 *  reads a resolved show (music/hot-mix-policy.ts), so the two can never
 *  disagree about what a saved show means. */
export function repairHotMix(raw: unknown): HotMixConfig {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as { [K in keyof HotMixConfig]?: unknown };
  const step = Number(numberLike(rec.maxStepPct));
  const phraseBars = Number(numberLike(rec.phraseBars));
  // A curve point out of bounds is dropped, never fatal.
  const points: HotMixCurvePoint[] = [];
  if (Array.isArray(rec.curve)) {
    for (const p of rec.curve) {
      const at = Number(numberLike((p as { at?: unknown })?.at));
      const bpm = Number(numberLike((p as { bpm?: unknown })?.bpm));
      if (!Number.isFinite(at) || at < 0 || at > 100) continue;
      if (!Number.isFinite(bpm) || bpm < HOT_MIX_BPM_MIN || bpm > HOT_MIX_BPM_MAX) continue;
      points.push({ at, bpm });
    }
  }
  return {
    enabled: rec.enabled === true,
    maxStepPct: rec.maxStepPct != null && Number.isFinite(step) && step >= HOT_MIX_STEP_PCT_MIN && step <= HOT_MIX_STEP_PCT_MAX
      ? step : HOT_MIX_STEP_PCT_DEFAULT,
    curve: orderCurve(points).slice(0, HOT_MIX_CURVE_POINTS_MAX),
    closeRequests: rec.closeRequests !== false,
    phraseBars: isPhraseBars(phraseBars) ? phraseBars : HOT_MIX_PHRASE_BARS_DEFAULT,
    phraseMix: rec.phraseMix !== false,
    preferPhraseReady: rec.preferPhraseReady !== false,
    ...(rec.stemMixes === true ? { stemMixes: true as const } : {}),
  };
}

/**
 * Every per-field repair the load path applies before parsing. `undefined` lets
 * the schema's own default apply; each repair lands on a value the strict path
 * accepts, and the schema is still run on the result.
 *
 * `personaIds: null` means this caller cannot check roster membership, so guests
 * are kept. maxTrackSeconds and minTrackLengthSeconds are deliberately NOT
 * repaired here — settings/defaults.ts owns their clamps.
 */
export function repairShowForLoad(
  raw: Record<string, unknown>,
  personaIds: string[] | null,
): Record<string, unknown> {
  const host = typeof raw.personaId === 'string' ? raw.personaId : '';
  const generation = repairShowGeneration(raw.generation,
    typeof raw.preparationSkill === 'string' && !!raw.preparationSkill.trim());
  return {
    ...raw,
    id: typeof raw.id === 'string' && SHOW_ID_RE.test(raw.id) ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name.trim().slice(0, SHOW_NAME_MAX) : undefined,
    topic: typeof raw.topic === 'string' ? raw.topic.slice(0, SHOW_TOPIC_MAX) : undefined,
    // Trimmed before the cut, unlike topic: the schema trims too, so an
    // untrimmed 300-char cut could still overflow after a leading space.
    description: typeof raw.description === 'string'
      ? raw.description.trim().slice(0, SHOW_DESCRIPTION_MAX)
      : undefined,
    segmentSkill: typeof raw.segmentSkill === 'string' && raw.segmentSkill.trim() !== (typeof raw.preparationSkill === 'string' ? raw.preparationSkill.trim() : '')
      ? raw.segmentSkill.trim().slice(0, SHOW_SEGMENT_SKILL_MAX)
      : undefined,
    preparationSkill: typeof raw.preparationSkill === 'string' ? raw.preparationSkill.trim().slice(0, SHOW_SEGMENT_SKILL_MAX) : undefined,
    generation,
    // Sub/Shows use the normal talk scheduler, including legacy saved slots
    // that were automatically created with Programme mode enabled.
    programme: generation?.mode === 'generated' ? false : raw.programme,
    themeId: typeof raw.themeId === 'string'
      ? raw.themeId.trim().slice(0, SHOW_THEME_ID_MAX)
      : undefined,
    // Anything unrecognised reads as no constraint: a steering field that stops
    // applying beats a show that stops playing music.
    vocals: typeof raw.vocals === 'string' && (SHOW_VOCALS as readonly string[]).includes(raw.vocals)
      ? raw.vocals
      : undefined,
    // Not filtered against a vocabulary here, for the same reason the load
    // context carries moodNames: null — the mood cache does not exist yet.
    moods: repairShowStringList(raw.moods, { max: SHOW_FILTER_VALUES_MAX }),
    genres: repairShowStringList(raw.genres, {
      max: SHOW_FILTER_VALUES_MAX,
      itemMax: SHOW_GENRE_MAX,
      key: (v) => v.toLowerCase(),
    }),
    energies: repairShowStringList(raw.energies, {
      max: SHOW_FILTER_VALUES_MAX,
      values: SHOW_ENERGY,
    }),
    eras: Array.isArray(raw.eras)
      ? raw.eras
          .map(repairEraWindow)
          .filter((w): w is EraWindow => w != null)
          .slice(0, SHOW_FILTER_VALUES_MAX)
      : undefined,
    guestPersonaIds: generation?.mode === 'generated' && generation.template === 'outside-comfort-zone' ? [] : Array.isArray(raw.guestPersonaIds)
      ? raw.guestPersonaIds
          .filter((g): g is string =>
            typeof g === 'string' && ((generation?.mode === 'generated' && generation.hostMode === 'random') || g !== host) && (personaIds == null || personaIds.includes(g)))
          .slice(0, GUESTS_PER_SHOW)
      : undefined,
    // Lenient twin of the strict `tags` field: an invalid tag is DROPPED rather
    // than failing the show. Non-array reads as absent (schema's [] default).
    tags: repairShowTags(raw.tags),
    playlistIds: repairShowStringList(raw.playlistIds, { max: PLAYLISTS_PER_SHOW }),
    // An unknown kind is dropped, never fatal: a show that stops leaving one
    // kind out beats a show that stops loading.
    excludedAlbumKinds: repairShowStringList(raw.excludedAlbumKinds, {
      max: ALBUM_KINDS.length,
      values: ALBUM_KINDS,
    }),
    excludedPlaylistIds: repairShowStringList(raw.excludedPlaylistIds, {
      max: EXCLUDED_PLAYLISTS_PER_SHOW,
    }),
    allowedJingles: repairShowStringList(raw.allowedJingles, IMAGING_ALLOWLIST_REPAIR),
    allowedBeds: repairShowStringList(raw.allowedBeds, IMAGING_ALLOWLIST_REPAIR),
  };
}
