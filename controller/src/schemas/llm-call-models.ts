// A per-call model on an LLM leg. Each kind of call the station makes
// (the `kind` every djText / djObject / djAgent call carries, shown in the
// telemetry as `[djAgentPick] provider:model`) can name its own model on the
// primary and on the backup leg, served by that leg's provider, while that
// leg's `callRouting` switch is on: a tool-capable
// model for the picks, a stronger writer for the DJ's speech. A kind with no
// entry, and any kind not in the catalogue, uses the leg's own model, so an
// empty map is the station as before. Mirrored to the web by
// `npm run gen:schemas`, so it imports nothing.

// `aliases`: other telemetry kinds that ride this row's model (they must run
// on one model, e.g. tagging's batch and one-track calls share row stamps).
export interface LlmCallKind { id: string; label: string; group: LlmCallGroup; description: string; aliases?: readonly string[] }
export type LlmCallGroup = 'picks' | 'speech' | 'programme' | 'library' | 'builders';

// The areas, in the order the Settings table shows them: a bold heading each.
export const LLM_CALL_GROUPS: ReadonlyArray<{ id: LlmCallGroup; label: string; hint: string }> = [
  { id: 'picks', label: 'Track selection', hint: 'tool calls and structured answers: a model good at tools' },
  { id: 'speech', label: 'DJ speech', hint: 'free text read on air: a model good at language' },
  { id: 'programme', label: 'Programmes and skills', hint: 'segments, features and their plans' },
  { id: 'library', label: 'Library', hint: 'tagging and playlists' },
  { id: 'builders', label: 'Admin helpers', hint: 'operator tools: builders, suggestions, the Doctor review' },
];

const K = (id: string, group: LlmCallGroup, label: string, description: string, aliases?: string[]): LlmCallKind => ({ id, label, group, description, ...(aliases ? { aliases } : {}) });

export const LLM_CALL_KINDS: readonly LlmCallKind[] = [
  K('djAgentPick', 'picks', 'Agentic pick', 'The DJ agent searches the library with its tools and commits the next track.'),
  K('djAgentRepick', 'picks', 'Agentic re-pick', 'Picks again when the first answer named an unknown track, or the artist guard wants a different artist.'),
  K('djAgentLeaningsReview', 'picks', 'Agentic leanings review', 'Weighs the pick against the host\'s Musical Leanings and may swap it for a close, verified challenger.'),
  K('djAgentRequest', 'picks', 'Request agent', 'Searches the library with its tools for the track a listener asked for.'),
  K('djAgentRequestRepick', 'picks', 'Request re-pick', 'Finds another track when a listener\'s request cannot air as asked.'),
  K('djShortlistPick', 'picks', 'Shortlist pick', 'Chooses the next track from a prepared shortlist (Track Shortlist mode).'),
  K('djShortlistRepick', 'picks', 'Shortlist re-pick', 'Chooses again from the shortlist after a refused pick.'),
  K('djShortlistLeaningsReview', 'picks', 'Shortlist leanings review', 'The Musical Leanings review for Track Shortlist mode.'),
  K('djShortlistSearchPreparation', 'picks', 'Shortlist search preparation', 'Writes the library searches a show\'s shortlists are built from, ahead of its airing.'),
  K('djShortlistSearchVerification', 'picks', 'Shortlist search verification', 'Independently checks those prepared searches before they are used.'),
  K('pickNextTrack', 'picks', 'Pool pick', 'One-shot pick from a candidate pool: the fallback when the agent route fails.'),
  K('matchRequest', 'picks', 'Request match', 'Matches a listener\'s request text to tracks in the library.'),
  K('identifyRequest', 'picks', 'Request identification', 'Works out which song, artist or album a listener means.'),
  K('generateLink', 'speech', 'Link between tracks', 'The DJ\'s talk over the seam between two tracks.'),
  K('generateIntro', 'speech', 'Track intro', 'Introduces the next track over its opening.'),
  K('generateStationId', 'speech', 'Station ID', 'A short spoken station identification.'),
  K('generateHourlyTime', 'speech', 'Hourly time check', 'The top-of-the-hour time and context line.'),
  K('generateBanter', 'speech', 'Co-host banter', 'An exchange between two hosts on a co-hosted show.'),
  K('generateAdLib', 'speech', 'Ad-lib', 'Performs the operator\'s Say instruction in character (styled mode).'),
  K('generateSignoff', 'speech', 'Show sign-off', 'The outgoing host\'s goodbye at a show change.'),
  K('generateHandoffGreeting', 'speech', 'Show greeting', 'The incoming host\'s hello at a show change.'),
  K('generateAnnounceLinkFallback', 'speech', 'Announce-only link', '"This is / Next up, <artist>" in the host\'s language, when announce-only links cannot compose it.'),
  K('djAgentRequestSpeech', 'speech', 'Request reply', 'What the DJ says on air about a listener\'s request.'),
  K('generateSegment', 'programme', 'Skill segment', 'A skill\'s spoken segment (news, weather, …) from its data.'),
  K('djAgentSegment', 'programme', 'Skill segment (agent)', 'A skill segment the agent writes using the skill\'s tools.'),
  K('generateCohostedSkill', 'programme', 'Co-hosted skill', 'A skill segment shared between two hosts.'),
  K('generateProgrammePlan', 'programme', 'Programme plan', 'Plans a programme episode\'s beats before it airs.'),
  K('generateProgrammeIntro', 'programme', 'Programme intro', 'Opens a programme episode.'),
  K('generateProgrammeIntroExchange', 'programme', 'Programme intro (co-hosted)', 'Opens a programme episode as an exchange between hosts.'),
  K('generateProgrammeFeature', 'programme', 'Programme feature', 'A feature beat inside a programme episode.'),
  K('generateProgrammeOutro', 'programme', 'Programme outro', 'Closes a programme episode.'),
  K('generateProgrammeOutroExchange', 'programme', 'Programme outro (co-hosted)', 'Closes a programme episode as an exchange between hosts.'),
  K('tag-library', 'library', 'Mood tagging', 'Tags moods and energy: the library run\'s batches and a one-track Retag (one model, as rows are stamped with it).', ['tag-library-batch']),
  K('playlistCurate', 'library', 'Playlist curation', 'Selects and orders the tracks of a generated playlist.'),
  K('generateShow', 'builders', 'Show builder', 'Drafts a show from a description in the Shows editor.'),
  K('generatePersona', 'builders', 'Persona builder', 'Drafts a DJ persona from a description.'),
  K('generateTheme', 'builders', 'Theme builder', 'Drafts a player theme from a description.'),
  K('generateSaySuggestions', 'builders', 'Say suggestions', 'Suggests six ideas for the operator\'s Say box.'),
  K('doctor:review', 'builders', 'Doctor review', 'The Doctor page\'s AI reading of the station health report.'),
  K('doctor:chat', 'builders', 'DJ Doc chat', 'Answers you in the admin chat, looking things up with its tools: a model good at tools.'),
];

const KIND_IDS: ReadonlySet<string> = new Set(LLM_CALL_KINDS.map((k) => k.id));
const ROUTE_OF: ReadonlyMap<string, string> = new Map(
  LLM_CALL_KINDS.flatMap((k) => [[k.id, k.id] as [string, string], ...(k.aliases ?? []).map((a) => [a, k.id] as [string, string])]),
);

/** The catalogue row a telemetry kind is routed by (itself, or the row that
 *  lists it as an alias); undefined for a kind outside the catalogue. */
export function callRouteOf(kind: string | undefined): string | undefined {
  return kind ? ROUTE_OF.get(kind) : undefined;
}

/** The call kind a track pick runs as on a Music selection route: what the
 *  status surfaces (Doctor, /stats) read to name the model picks run on. */
export function pickCallKind(trackSelection: unknown): string {
  return trackSelection === 'shortlist' ? 'djShortlistPick' : 'djAgentPick';
}

/** The tagging row: the tagger's probes and row stamps read its model. */
export const TAG_CALL_KIND = 'tag-library';

/** The longest model id any model field stores: both LLM legs, the per-call map
 *  below, embeddings and cloud TTS. One limit, so an id that saves in one saves
 *  in all of them. Sized for a full Hugging Face GGUF path,
 *  `hf:<owner>/<repo>/<file>.gguf` (#2738). */
export const MODEL_ID_MAX = 256;

export function isLlmCallKind(v: unknown): v is string {
  return typeof v === 'string' && KIND_IDS.has(v);
}

// One row of a map: its model id, trimmed ('' clears the row), or the
// problem with it. The one rule both readers below apply: the normaliser drops
// a row with a problem, the validator refuses it with the problem's message.
type CallModelRow = { model: string; problem?: undefined } | { model?: undefined; problem: (label: string) => string };

function callModelRow(kind: string, model: unknown): CallModelRow {
  if (!isLlmCallKind(kind)) return { problem: (label) => `${label}: unknown call kind "${kind}"` };
  if (typeof model !== 'string') return { problem: (label) => `${label}.${kind} must be a model id` };
  const id = model.trim();
  if (id.length > MODEL_ID_MAX) return { problem: (label) => `${label}.${kind} is longer than ${MODEL_ID_MAX} characters` };
  return { model: id };
}

function isCallModelMap(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Stored value → the map: known kinds with a non-empty model id, trimmed.
 *  Anything else is dropped, so a malformed file reads as "no overrides". */
export function normalizeCallModels(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isCallModelMap(v)) return out;
  for (const [k, m] of Object.entries(v)) {
    const row = callModelRow(k, m);
    if (row.model) out[k] = row.model;
  }
  return out;
}

/** A PATCH value → the map, or the first problem as a message. An empty
 *  string clears that kind; the editor always sends the whole map. */
export function validateCallModels(v: unknown, label: string): Record<string, string> {
  if (!isCallModelMap(v)) throw new Error(`${label} must be an object of call kind → model id`);
  const out: Record<string, string> = {};
  for (const [k, m] of Object.entries(v)) {
    const row = callModelRow(k, m);
    if (row.problem) throw new Error(row.problem(label));
    if (row.model) out[k] = row.model;
  }
  return out;
}

/** The model the leg's map names for a call of `kind`, or undefined when
 *  the call keeps the leg's own model. */
export function callModelFor(callModels: Record<string, string> | undefined, kind: string | undefined): string | undefined {
  const route = callRouteOf(kind);
  const m = route ? callModels?.[route] : undefined;
  return m && m.trim() ? m.trim() : undefined;
}
