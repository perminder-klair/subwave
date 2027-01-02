// Run pick and request agents over the session. Disabled or failed agents fall back to the
// stateless picker and link generator; both paths update the session.

import * as subFlows from '../music/sub-flow.js';
import { selectionFlows } from '../music/sub-flow-selection.js';
import { z } from 'zod';
import * as settings from '../settings.js';
import { episodeUnderSteer, withSteer } from '../music/steer.js';
import { steerClause } from '../schemas/steer.js';
import * as session from './session.js';
import * as picker from '../music/picker.js';
import { resolveShowPlaylistPool, resolveExcludedPlaylistIds } from '../music/show-playlist.js';
import * as library from '../music/library.js';
import * as subsonic from '../music/subsonic.js';
import * as dj from '../llm/dj.js';
import { clockDaylight, energyForDaypart, getClockContext, getDateContext, getTimeContext } from '../context.js';
import { linkClockAt, linkClockStampFor } from './queue/pure.js';
import { djObject, nearestId, modelTolerant, withDeadline } from '../llm/sdk.js';
import * as budget from './dj-budget.js';
import type { RequestDedication } from './request-ledger.js';
import type { AlexaVerifiedCandidate } from '../alexa/listener-features.js';
import { dedicationSpeech } from '../alexa/dedications.js';
import { withTrace, logEvent, timePhase } from '../observability/events.js';
import { artistRootKey, recencyWindowsForLibrary, type CandidateLike } from '../music/recency.js';
import { hardRecentFor, pickFilters, showNoRepeatGuard, strictShowCatalogueSliced } from '../music/show-recency.js';
import { excludesExplicit } from '../music/explicit-policy.js';
import { describeTempoWindow, hotMixOf, hotMixRankTarget, tempoWindowFor } from '../music/hot-mix-policy.js';
import { phraseReadyBarsOf } from '../music/phrase-ready-policy.js';
import { showRunPosition } from './show-boundary.js';
import { isInOrderShow } from '../music/playlist-order.js';
import { commitInOrderPick, resolveInOrderNext } from '../music/playlist-order-next.js';
import { EXPLORE_SEED_PROBABILITY } from '../music/airing.js';
import { leanBpmOf } from '../music/tempo-lean.js';
import { ARTIST_VARIETY_WINDOW, artistGuardCause, freshRescueStandDown, recentArtistsClause, requestRepickCandidates, runArtistGuard } from './dj-agent/artist-guard.js';
import { albumGuardAnchorRoot, runAlbumGuard } from './dj-agent/album-guard.js';
import { genreGuardApplies, runGenreGuard, withGenreRepick } from './dj-agent/genre-guard.js';
import { ownsPickDirection } from '../music/discovery-policy.js';
import { genreKeysFor } from '../music/genre-facts.js';
import { albumKeyFor } from '../music/album-facts.js';
import { hasEraBound, genreResolutionWarningOnce } from '../music/show-filter.js';
import type { TransitionEffect } from '../settings/vocab.js';
import { djCallsAllowed } from './listeners.js';
import { autoVoiceAllowed } from './voice-policy.js';
import { speakClockAllowed } from './clock-policy.js';
import { pickTempoLeanEnabled } from './regular-stem-mode.js';
import { pickerAgent, requestAgent } from './dj-agent/agents.js';
import { exactRequestIn, buildPickerTools, pickerScope, PICKER_TOOL_TIMEOUT_MS, seedCandidatesOutside, waypointCandidatesOutside, type PickerScope } from '../llm/tools.js';
import {
  HANDOFF_MAX_AGE_MS,
  agentDeadline,
  breakerFailure,
  breakerOpen,
  breakerSuccess,
  requestBreakerFailure,
  requestBreakerOpen,
  requestBreakerSuccess,
  RequestIdentificationMiss,
} from './dj-agent/breaker.js';
import { dropEchoedLink, enqueuePick, generatePickLink, trackFields, trimLinkToIntro } from './dj-agent/enqueue.js';
import { promptHandover } from './host-name-guard.js';
import { advanceRun, notePickShow, runActive } from './dj-agent/runs.js';
import { prepareEpisodeContext, preparationOpening, showPreparation } from './show-preparation.js';
import { prepareShortlistSearches } from './shortlist-search-preparation.js';
import { pickSchemaBase, pickSystem, requestSchema, requestSystem, resolveEditorialLeanings, transitionChoiceNudge, type EditorialLeaningsContext } from './dj-agent/schemas.js';
import { agenticDiscoverySelectionReason, agenticSelectionReason, agenticTrackRef, plainAgenticSelectionReason, resolveAgenticLeaningsUsage, verifiedAgenticReason, type AgenticPickResolution } from './dj-agent/leanings-review.js';
import { runLeaningsReview } from './dj-agent/leanings-pass.js';
import { guardIntro, screenAck, isNamedRequester } from '../util/request-guard.js';
import { claimEarnsRepick, claimLookupQuery, lookedUpListenerWords, misnamedRequestLines, plainRequestAck, plainRequestIntro, requestLookups, requestStandIn, type MisnamedLine } from '../util/request-claim.js';
import { admitsNamedMiss, standInForNamedAsk } from './dj-agent/named-miss-policy.js';
import * as likes from './likes.js';
import { classifyPickFailure, SEED_NOT_A_PICK_CLAUSE, type PickFailure } from '../util/pick-seed.js';
import { buildShortlist, journeyCompanions } from '../music/shortlist.js';
import { genreRun } from '../music/genre-run.js';
import { djPick, FAVOURITES_INSIDE_SHOW, shortlistClauseSelectionReason, shortlistConversation, shortlistPickPrompt, shortlistPickSchema, shortlistReasonForLeanings, shortlistSituation, type ShortlistPickResolution, type ShortlistSelectionContext } from './dj-agent/shortlist-pick.js';
import { shortlistOffers } from '../music/shortlist-offers.js';
import { SHORTLIST_PASSES_DEFAULT } from '../schemas/settings.js';
import { shortlistSourceHint } from '../music/shortlist-presentation.js';
import type { Persona } from './queue/types.js';
import { recordShortlistPick } from '../stats.js';
import { predecessorContext, predecessorPrompt } from './dj-agent/pick-context.js';
import { groundPickNote, onAirPickNoteLanguage, pickNoteReferences, pickNoteWithoutScriptLeak, stationClaimNames } from './dj-agent/pick-note.js';
import { selectedPickNote, type PickNoteLanguage } from './dj-agent/pick-reason-language.js';
import { soleCandidatePick, type SoleCandidateRule } from './dj-agent/sole-candidate.js';

// Re-exported so every existing `from './dj-agent.js'` import keeps working,
// scripts/llm-bench and the tests included.
export { runActive } from './dj-agent/runs.js';
export {
  pickSchema, pickSystem, requestSchema, requestSystem,
} from './dj-agent/schemas.js';
export { pickerAgent, requestAgent } from './dj-agent/agents.js';

// ---------------------------------------------------------------------------
// Track event — a track started; pick the next one and maybe air a link.
// ---------------------------------------------------------------------------

// A corrective re-pick's answer held to its own candidate set: an exact id
// passes, a near-miss is repaired as the first answer's would be (#939), and
// anything else is no salvage at all. Both re-picks type the id as a plain
// string, so this is where membership is decided.
export function resolveRepickId<T extends { id?: unknown }>(
  outcome: T | null | undefined,
  seen: Map<string, unknown>,
  agent: 'repick' | 'request-repick',
): (T & { id: string }) | null {
  if (!outcome) return null;
  if (typeof outcome.id !== 'string') return null;
  if (seen.has(outcome.id)) return outcome as T & { id: string };
  const fixed = nearestId(outcome.id, seen.keys());
  if (!fixed) return null;
  logEvent('pick.repaired', { agent, from: outcome.id, to: fixed });
  return { ...outcome, id: fixed };
}

// Stage-2 salvage for an agent run whose final id no tool surfaced (see the
// cascade in pickViaSelectionRoute): one djObject call over the run's OWN accumulated
// candidates (`seen`). The id is a plain string checked against that set
// afterwards, with the same near-miss repair as the first call — the closing
// move pickNextTrack already uses. An enum here never reached the decoder on
// the forced-tool providers and only turned a 2–3 character slip into a lost
// salvage (#939). Returns a full pick object (id/reason/transition) whose id is
// in `seen`, or null; never throws, so a salvage failure falls through to the
// caller's pick.rejected path unchanged.
// `reason`, when given, replaces the default "you returned a bad id" framing —
// the pick-anchor artist guard (#1124) reuses this same constrained re-pick
// but for a valid pick it wants to swap off the anchor artist, so the bad-id
// wording would be false and confuse the model.
async function repickFromSeen({ seen, badId, predecessor, showAt = null, playlistResolved = true, reason = null, telemetryKind = 'djAgentRepick', selectionContext = {}, shortlistResolution = null, health, log, noteLanguage = null }: { log: (kind: string, line: string) => void; health?: { modelFailed: boolean }; seen: Map<string, any>; badId: string | null; predecessor?: ReturnType<typeof predecessorContext>; showAt?: Date | null; playlistResolved?: boolean; reason?: string | null; telemetryKind?: 'djAgentRepick' | 'djShortlistRepick'; selectionContext?: ShortlistSelectionContext; shortlistResolution?: ShortlistPickResolution | null; noteLanguage?: PickNoteLanguage }) {
  const ids = [...seen.keys()];
  if (ids.length === 0) return null;
  const shortlistRepick = telemetryKind === 'djShortlistRepick';
  // The corrective call's eligible subset retains shortlist fit order. Never
  // reopen discovery or return the rejected artist/album when the model fails.
  const fallback = (error: string) => shortlistRepick
    ? guardedShortlistFallback(seen.values(), { health, log, stage: 'repick', error, noteLanguage }) : null;
  // The failed run's show (showAt), so the effects field matches its prompt.
  const pickShow = settings.resolvePickShow(showAt ?? new Date());
  const schema = shortlistRepick
    ? shortlistPickSchema(ids, pickShow)
    : modelTolerant(pickSchemaBase(pickShow).omit({ usedMusicalLeanings: true, leaningsTieBreak: true }).extend({
      id: z.string().describe('the exact id of one candidate'),
    }));
  const why = reason
    ?? `You explored the library and then answered with ${badId ? `the id "${badId}", which matches none of the tracks your tools returned` : 'no usable track id'}. Only ids from the candidates above are real. Choose the best next track from them.`;
  try {
    const repickSteer = steerClause(settings.activeSteer((showAt ?? new Date()).getTime())?.prompt);
    // djObject records this nested object by reference. Fill it after the
    // structured reply is known so Debug can show the controller-resolved
    // selection beside the raw model response (which may name another track).
    let outcome: any = await djObject({
      // Same show snapshot as the failed run (showAt) and the same playlist-
      // resolved gate — a tool-less salvage call must NOT reinstate "call
      // showPlaylistTracks first / every pick MUST come from the playlist" when
      // the anchor never resolved (no such tool exists here) or resolve a
      // different show than the run whose candidates we're re-picking from.
      // Two knowing mismatches with the real pick call: pickSystem's discovery
      // paragraph talks tools this tool-less call doesn't have (the "only ids
      // from the candidates" framing below overrides it), and the Agentic
      // re-pick has no listener favourites clause (it rides the pick EVENT
      // turn, not this system prompt) — acceptable because `seen` was
      // discovered under the favourites-aware run this salvages. The Shortlist
      // re-pick reads them from selectionContext, like its first call.
      // Corrective re-picks are always Leanings-blind. A previous review can
      // count only when its exact replacement survives these guards.
      system: shortlistRepick
        ? pickSystem(showAt, playlistResolved, true, { host: null, guest: null, promptValue: null }, null, noteLanguage)
        : pickSystem(showAt, playlistResolved, false, { host: null, guest: null, promptValue: null }, null, noteLanguage),
      // Both routes see the recent transition ledger (present only while
      // effects are active), so a corrective re-pick chooses a fresh transition
      // for its new track instead of settling into one effect.
      // A salvage pick is still under the operator's steer, like the call it repairs.
      prompt: shortlistRepick
        ? shortlistPickPrompt([...seen.values()], selectionContext, { showOnAir: !!settings.resolveActiveShow(showAt ?? undefined) }) + `\n\n${why}${repickSteer}`
        : JSON.stringify({
          ...(Array.isArray(selectionContext.recentTransitions) ? { context: { recentTransitions: selectionContext.recentTransitions } } : {}),
          ...(predecessor ? { predecessor } : {}),
          candidates: [...seen.values()],
        }, null, 2)
          + (predecessor ? `\n\n${SEED_NOT_A_PICK_CLAUSE}` : '')
          + `\n\n${why}${transitionChoiceNudge(selectionContext.recentTransitions)}${repickSteer}`,
      schema,
      temperature: 0.5,
      kind: telemetryKind,
      ...(shortlistRepick && shortlistResolution ? { telemetry: { shortlistResolution } } : {}),
    });
    outcome = resolveRepickId(outcome, seen, 'repick');
    if (!outcome) return fallback('the corrective choice had no eligible ID');
    if (!shortlistRepick) return outcome;

    const track = seen.get(outcome.id);
    const selectionReason = shortlistClauseSelectionReason(track, outcome.musicalReason, noteLanguage);
    return { ...outcome, selectionReason, reason: selectionReason };
  } catch (err: any) {
    return fallback(String(err?.message || err));
  }
}

// What an unsigned request's prompt adds after the listener's words (#2644):
// "an unnamed listener asked" alone never said not to invent a name, while the
// system prompt says to greet a requester by name and the run's window carries
// other listeners' named requests (`Listener "…" requests`) and the DJ's lines
// greeting them. One rule for every request-agent call that writes lines (the
// run's own answer, the corrective re-pick, the exact recording's speech), on
// its per-request text, never the shared requestSystem(), which is the same
// for every listener. Empty for a named request, whose prompt is unchanged. A
// leading space, to follow the sentence before it.
function unnamedRequesterRule(requester: string): string {
  return isNamedRequester(requester) ? '' : ` ${dj.UNNAMED_REQUESTER_CLAUSE}`;
}

// Request-flavoured corrective re-pick (D1): mirrors repickFromSeen above, for
// when the request agent returns an id outside its own discovery trail. Seen
// live as the SAME hallucinated id recurring across independent requests hours
// apart, which looks like the model copying an id out of a session event turn
// (every pick event tags its expected predecessor `[id: …]`) rather than fabricating
// one — the idInSessionWindow diagnostic on the pick.rejected event is what
// turns that hunch into a number.
//
// One djObject call over the run's own candidates salvages the run instead of
// discarding it to the caller's stateless matcher cascade, which still runs
// when this misses too. The id is a plain string checked against `seen`
// afterwards, with the same near-miss repair as the first answer — an enum
// never reached the decoder on the forced-tool providers and only turned a 2–3
// character slip into a lost salvage (#939). Reuses requestSystem()/
// requestSchema()'s own wording and the same autoVoiceAllowed() gate for
// `intro`, so a re-picked request is consistent with a first-try one. Returns
// a result whose id is in `seen`, or null. Never throws.
// `reason`, when given, replaces the bad-id framing — the claim guard (#1918)
// reuses this call for a VALID id whose lines named another track.
async function repickRequestFromSeen({ seen, badId, requester, text, persona, reason = null, signal }:
  { seen: Map<string, any>; badId: string | null; requester: string; text: string; persona?: Persona | null; reason?: string | null; signal?: AbortSignal }) {
  if (seen.size === 0) return null;
  const wantIntro = autoVoiceAllowed();
  const schema = modelTolerant(z.object({
    id: z.string().describe('the exact id of one candidate'),
    ack: z.string().describe('short on-air acknowledgement of the listener, in character — max 20 words; no "thank you for listening" or self-intros'),
    ...(wantIntro ? {
      intro: z.string().describe(`a natural DJ intro for the track in the DJ voice; weave in what the listener asked for without reading the request back verbatim. It airs over the track's opening seconds, so write it in the present tense — never "next" or "coming up". ${dj.lengthPhrase('intro', persona)}`),
    } : {}),
  }));
  try {
    const outcome: any = await djObject({
      system: requestSystem(persona),
      prompt: JSON.stringify({ candidates: [...seen.values()] }, null, 2)
        + `\n\n${isNamedRequester(requester) ? `Listener "${requester}" asked` : 'An unnamed listener asked'}: "${text}".${unnamedRequesterRule(requester)} ${reason ?? `The id you returned (${badId ?? 'none'}) matches none of the candidates above. If no candidate is what they asked for, say so and introduce the closest one as a stand-in — never present it as what they asked for.`} Choose the best candidate id from the list for this request, and write "ack"${wantIntro ? ' and "intro"' : ''} to match.`,
      schema,
      temperature: 0.3,
      kind: 'djAgentRequestRepick',
      signal,
    });
    return resolveRepickId(outcome, seen, 'request-repick');
  } catch {
    return null;
  }
}

async function repickRequestWithinDeadline(args: Omit<Parameters<typeof repickRequestFromSeen>[0], 'signal'>, deadlineMs?: () => number, parentSignal?: AbortSignal) {
  const remaining = deadlineMs?.();
  if (remaining !== undefined && remaining <= 0) return null;
  if (remaining === undefined) {
    return repickRequestFromSeen({ ...args, ...(parentSignal ? { signal: parentSignal } : {}) });
  }
  return withDeadline(remaining, 'request corrective re-pick', signal => repickRequestFromSeen({
    ...args,
    signal: parentSignal ? AbortSignal.any([parentSignal, signal!]) : signal,
  }));
}

// The claim guard's corrective framing (#1918). Names the chosen track from
// library metadata and never the claim itself: a request claim is the
// listener's own words, and listener text reaches a prompt only as data.
function misnamedRepickReason(song: any, misnamed: MisnamedLine[]): string {
  const fields = misnamed.map((m) => `"${m.field}"`).join(' and ');
  return `You chose "${song.title}" by ${song.artist}, but your ${fields} named a different artist or title as the one playing. `
    + 'Whatever you write must name the track you choose by its real title and artist. If no candidate is what they asked for, say so and introduce the closest one as a stand-in — never present it as what they asked for.';
}

// The library lookup a request run skipped (#1918): the searchLibrary tool
// itself, under the run's own scope, so its hits went through the same
// recency/blocklist filtering and slim projection as every other candidate.
// Bounded by the tool deadline; any failure only means no extra candidates.
// A fresh tool set would look the listener's words up again, so requestText
// stays out: this is one search, for the name the lines claimed.
async function lookupRequestClaim(query: string, scope: PickerScope): Promise<Map<string, any>> {
  const { tools, seen } = buildPickerTools({ ...scope, requestText: null });
  const search = (tools as Record<string, any>).searchLibrary;
  try {
    await search?.execute?.({ query }, {
      toolCallId: 'request-claim-lookup', messages: [], abortSignal: AbortSignal.timeout(PICKER_TOOL_TIMEOUT_MS),
    });
  } catch { /* no extra candidates */ }
  return seen;
}

// The genre guard's extra discovery (#1897): a sound-alike lookup seeded from
// the pick anchor (the mood and lyric index when there is no audio index), or
// during a sonic journey the waypoint's neighbours outside the run (#2441),
// and under a strict playlist lock a sample of the locked playlist as well
// (#2426), all through the picker's own scope and `collect()`, so recency,
// show locks (the playlist lock included), the blocklist and the track-length
// floor all apply. No model call. The sound-alike and waypoint reads apply the
// guard's rule before their cap. Under a strict playlist lock the sound-alike
// and playlist reads keep their caps BEFORE the guard drops the run's genre.
// New tracks join `seen` so later note grounding can resolve them.
async function steerAwayCandidates<T>(
  scope: PickerScope, seed: CandidateLike | null, seen: Map<string, T>, outsideRun: (song: CandidateLike) => boolean,
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  const seedId = seed?.id ?? null;
  const journey = !!scope.audioWaypoint?.length;
  if (!seedId && !journey) return found;
  const { tools, seen: fresh } = buildPickerTools(scope);
  // Read as the Shortlist reads its sources: only `execute` is called here.
  const t = tools as Record<string, { execute?: (args: Record<string, unknown>, options: unknown) => Promise<unknown> } | undefined>;
  const execOpts = () => ({
    toolCallId: 'genre-guard-steer', messages: [], abortSignal: AbortSignal.timeout(PICKER_TOOL_TIMEOUT_MS),
  });
  if (journey) {
    // During a sonic journey the search reads the waypoint, not the anchor, so
    // the way out of the run still heads where the journey is going (#2441).
    // The guard's rule applies before the cap: a journey inside a dense genre
    // has that genre all around its waypoint.
    try {
      for (const [id, song] of await waypointCandidatesOutside(scope, outsideRun)) if (!fresh.has(id)) fresh.set(id, song);
    } catch { /* no extra candidates */ }
  } else if (scope.playlistLock) {
    // The playlist sample below reads this list's fresh tracks, in the run or
    // not, to decide whether recency may relax. So a locked show keeps the
    // tool's own read.
    try {
      await (t.tracksThatSoundLikeThis ?? t.tracksLikeThis)?.execute?.({ songId: seedId }, execOpts());
    } catch { /* no extra candidates */ }
  } else {
    try {
      for (const [id, song] of await seedCandidatesOutside(scope, seedId!, outsideRun)) if (!fresh.has(id)) fresh.set(id, song);
    } catch { /* no extra candidates */ }
  }
  // Under a strict playlist lock the sound-alike neighbours may all fall
  // outside the playlist or share the run's genre, so also sample the locked
  // playlist itself: an off-genre track in it can then break the run (#2426).
  if (scope.playlistLock && t.showPlaylistTracks) {
    try {
      await t.showPlaylistTracks.execute?.({}, execOpts());
    } catch { /* no extra candidates */ }
  }
  for (const [id, song] of fresh) {
    if (id === seedId) continue;
    // A second check only: `collect()` already intersects every tool result
    // with the lock, and is what keeps an outside neighbour out.
    if (scope.playlistLock && !scope.playlistLock.has(id)) continue;
    found.set(id, song);
    if (!seen.has(id)) seen.set(id, song);
  }
  return found;
}

// Build the exact discovery scope used by a live next-track pick. Diagnostics
// call this too, so a tool run sees the same recency, show and playlist policy
// as the DJ rather than a convenient-but-different approximation.
// `pickAnchor` is the track this pick follows, the one a Hot Mix tempo step is
// measured from when the show draws no curve; absent, the track on air.
// `readOnly` is for a read that must leave no trace (broadcast/next-tracks.ts):
// an episode is used as far as it is already prepared, never prepared here
// (that can run a skill and writes the session), nothing reaches the booth
// log, and a once-only genre warning is left for the pick that can print it.
export async function livePickerScope(queue: any, { audioWaypoint = null, showAt = null, context = null, pickAnchor, readOnly = false }: { audioWaypoint?: number[] | null; showAt?: Date | null; context?: any; pickAnchor?: any; readOnly?: boolean } = {}) {
  if (readOnly) queue = Object.create(queue, { log: { value: () => {} } });
  const preparedContext = context && !readOnly ? await prepareEpisodeContext(context) : context;
  // A steered playlist sets the prepared episode aside, with its brief.
  const { episodeSource, context: pickContext } = preparedContext
    ? episodeUnderSteer(preparedContext, settings.activeSteer((showAt ?? new Date()).getTime()),
      (c) => showPreparation.read({ context: c }).music)
    : { episodeSource: null, context: null };
  await library.load();
  // Narrow, long-cached counts (#1723): the dashboard's stats() cost every
  // pick ~4.6 s of blocked thread on a 76k-track library.
  const stats = timePhase('pick.libraryStats', () => library.pickStats());
  // Sized off the MIRROR, not `stats.total` (TAGGED tracks only) — see the same
  // note in music/picker.ts. Both paths must agree on how big the library is.
  const librarySize = stats.mirrorTotal || stats.total;
  const windows = recencyWindowsForLibrary(stats.distinctArtists, librarySize);
  // Scale the track-recency window to the tagged library's artist diversity:
  // dense catalogues keep the long anti-repeat guard, while small-artist
  // libraries don't exclude every real candidate before the picker sees it.
  // Artist-recency is intentionally NOT applied at the agent-tool layer — see
  // the buildPickerTools note (the similarity tools cluster on the just-played
  // artist, so an artist strip starved them).
  const { ids: recentIds, keys: recentKeys } = timePhase('pick.recentlyPlayed', () => queue.recentlyPlayed(windows.trackHours));
  // Queued-but-not-yet-aired ids belong in the RELAXABLE set — they're not
  // "recently played", just in-flight, and shouldn't tighten the hard guard.
  for (const id of queue.queuedIds()) recentIds.add(id);

  // Show playlist anchor: resolve the union here (async Navidrome fetch) and
  // thread it into the agent's tools. Strict → a hard lock set so every tool's
  // results are intersected with the playlist (the agent can only pick in-set);
  // soft → just the tracks, exposed via showPlaylistTracks for a strong prompt
  // preference, no lock. Null when the show pins no playlists. Resolved at the
  // pick's look-ahead moment (showAt) so the anchored playlist is the show's
  // that will be on air when the pick plays — same clock as pickSystem's brief
  // and buildTools' locks.
  const activeShow = settings.resolvePickShow(showAt ?? new Date());
  const playlistPool = activeShow ? await timePhase('pick.playlistPool', () => resolveShowPlaylistPool(activeShow)) : null;
  const playlistLock = playlistPool && activeShow?.playlistStrict ? playlistPool.ids : null;
  const playlistTracks = playlistPool?.tracks ?? null;
  const excludedIds = activeShow ? await timePhase('pick.excludedPlaylists', () => resolveExcludedPlaylistIds(activeShow)) : null;

  // Strict music locks for the discovery tools (filtersStrict). Resolved HERE,
  // once, off the same show snapshot as the playlist pool — the async work the
  // sync buildTools can't do — then threaded through run() alongside the
  // playlist artifacts so prompt-brief and tool-locks agree across a boundary.
  // Each lock is an any-of list (#929); the locks AND across attributes.
  const strict = !!activeShow?.filtersStrict;
  // Genre: resolve free text → the library's exact tags, dropping any that
  // don't resolve (a misspelled / library-absent genre → no genre lock, not a
  // starved-to-empty tool). This mirrors the pool path (music/picker.ts) so the
  // two paths agree.
  let genreLock: string[] | null = null;
  if (strict && activeShow?.genres?.length) {
    const resolved: string[] = [];
    for (const g of activeShow.genres) {
      try {
        const r = await subsonic.resolveGenreName(g);
        const warning = readOnly ? null : genreResolutionWarningOnce(g, r);
        if (warning) queue.log('picker', `Show "${activeShow?.name ?? 'auto'}": ${warning}`);
        if (r) resolved.push(r);
      } catch {}
    }
    genreLock = resolved.length ? resolved : null;
  }
  const eraLock = strict && hasEraBound(activeShow?.eras) ? activeShow!.eras : null;
  // The show's own minimum track length (#1573) — resolved here rather than at
  // the pickerScope call below because the guard counts the rotation this floor
  // has already thinned; the scope reads the same value further down.
  const minTrackSec = settings.effectiveMinTrackSec(activeShow);
  const maxTrackSec = settings.effectiveTrackLengthLimits(activeShow).selectionMaxSec;

  // Count-based HARD no-repeat guard: the last N distinct plays can't re-air,
  // and (unlike recentIds/recentKeys above) this survives the tool-level
  // starvation cascade. A resolved strict playlist is its own catalogue, so
  // clamp to its real identity count using the same resolved genre lock as the
  // tools; 0 leaves the relaxable window in charge.
  // A strict-filter show's own catalogue, read once: it sizes the hard window
  // below, decides the locks and, when small, becomes the showPoolTracks source.
  const showCatalogue = await timePhase('pick.showLibraryPool', () => strictShowCatalogueSliced(library.candidateFilterTrackBatches(), {
    show: activeShow, playlistTracks, excludedIds, resolvedGenres: genreLock ?? [], minTrackSec, maxTrackSec,
  }, library.candidateFilterTracks));
  const showLibraryPool = showCatalogue?.pool ?? null;
  // Mood, energy and vocal locks bite only when enough of the tracks the show can
  // draw from carry the data (music/filter-coverage-policy.ts, #2701):
  // otherwise a hard lock empties every tool for the whole show and trips the
  // breaker with a misleading "model can't handle tools" diagnosis. A covered
  // show whose moods match nothing still filters hard; the pool fallback
  // (never-starve per dimension) is the dead-air backstop behind it. While a
  // prepared episode steers, its own decision is the pick's (#2709).
  const enforced = pickFilters(episodeSource, showCatalogue);
  const moodLock = enforced?.moods.length ? enforced.moods : null;
  const energyLock = enforced?.energies.length ? enforced.energies : null;
  const vocalLock = enforced?.vocals || null;
  const noRepeat = timePhase('pick.noRepeatGuard', () => showNoRepeatGuard(
    settings.get().llm?.noRepeatWindow ?? 0,
    librarySize,
    {
      show: activeShow && { ...activeShow, ...enforced },
      playlistTracks,
      episodeTracks: episodeSource?.tracks,
      episodeAiringStartedAt: episodeSource?.airingStartedAt,
      excludedIds,
      resolvedGenres: genreLock ?? [],
      minTrackSec,
      maxTrackSec,
      showLibraryPool,
    },
  ));
  // A full rotation is measured over its own tracks' airings (#1919), every
  // other show over the station's last N distinct plays.
  const { ids: hardRecentIds, keys: hardRecentKeys } = timePhase('pick.recentlyPlayedByCount', () => hardRecentFor(noRepeat, queue));
  // A pinned anchor that resolves to nothing (deleted/recreated playlist →
  // stale id, or a Navidrome error — resolveShowPlaylistPool swallows both)
  // silently un-anchors the show: no lock, no showPlaylistTracks tool. Say so,
  // loudly — a strict show playing 100% off-playlist with zero log output is
  // undiagnosable from the operator's side.
  if (activeShow?.playlistIds?.length && !playlistPool) {
    queue.log('picker', `show "${activeShow.name}" pins ${activeShow.playlistIds.length} playlist(s) but none resolved to tracks — anchor ignored${activeShow.playlistStrict ? ' (STRICT toggle has no effect)' : ''}. Stale playlist id (deleted/recreated in Navidrome?) or a Navidrome error; re-select the playlists in the show editor.`);
  }

  // DJ Hot Mix: the tempo window around the show curve's tempo at the pick's
  // own air time, or, for a show without a curve, around the track this pick
  // follows (its tempo through the Hot Mix resolver, library.mixTempoFor). The
  // position scan runs only for a show that draws a curve.
  const hotMix = hotMixOf(activeShow);
  const anchorTrack = pickAnchor !== undefined ? pickAnchor : (queue.current?.track ?? null);
  const tempoWindow = hotMix
    ? tempoWindowFor(
      activeShow,
      anchorTrack ? library.mixTempoFor(anchorTrack) : null,
      hotMix.curve.length ? showRunPosition((showAt ?? new Date()).getTime()) : null,
    )
    : null;

  // Listener favourites (#991): the same opt-in list the Agentic pick event
  // names, resolved once so the tool, the Shortlist plan and its selection
  // context all read one snapshot.
  const favourites = likes.djFavourites(settings.get()?.likes);

  // One scope value carries every constraint this pick runs under, and travels
  // to the discovery tools without being unpacked on the way (see PickerRunArgs
  // in dj-agent/agents.ts for why that matters).
  const scope = pickerScope({
    automaticFlows: true,
    flowUnavailable: !!queue.current?.flow || !!queue.upcoming?.some(item => item.flow),
    flowStartMs: showAt?.getTime() ?? Date.now(),
    flowMaxTrackSec: settings.effectiveMaxTrackSec(activeShow),
    flowAvoidArtistRoots: episodeSource ? new Set() : queue.neighbourArtistRoots(settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW),
    flowRecentAlbums: queue.recentAlbumKeys(settings.get().picker.albumHours),
    flowAllowAboveMax: activeShow?.flowAllowAboveMax ?? settings.get().picker.flowAllowAboveMax,
    sonicSimilarity: await subsonic.supportsSonicSimilarity(),
    episodeSource,
    recentIds,
    recentKeys,
    hardRecentIds,
    hardRecentKeys,
    // Sonic journey (Phase 2): registers the tracksTowardJourney tool, closed
    // over the run's current waypoint, so the agent path drifts the sound the
    // same way the pool path does. The event text tells the agent to use it.
    audioWaypoint,
    // The predecessor's own tempo, never a mix run's target: the target sits
    // about 6 BPM away, which is already too far to blend.
    tempoAnchorBpm: pickAnchor && pickTempoLeanEnabled() ? leanBpmOf(pickAnchor, 'tail') : null,
    genreLock,
    eraLock,
    moodLock,
    energyLock,
    vocalLock,
    // Minimum track length (#1573) — the show's own floor when it sets one,
    // else the station default. NOT gated on `strict`, unlike the five locks
    // above: this is the twin of the max-track-length cap, which every show
    // gets whether or not it opted into strict filters. The pool picker
    // resolves the identical figure from the identical show object, so the two
    // paths cannot disagree about how short is too short.
    minTrackSec,
    maxTrackSec,
    // A clean show. Like the floor, not gated on `strict`.
    excludeExplicit: excludesExplicit(activeShow),
    // Hot Mix. Like the clean show, not gated on `strict`.
    tempoWindow,
    // Its phrase-ready preference, a ranking only (music/phrase-ready-policy.ts).
    phraseReadyBars: phraseReadyBarsOf(activeShow),
    playlistLock,
    playlistTracks,
    // A strict playlist or a prepared episode already names its own source.
    showPool: playlistLock || episodeSource ? null : showLibraryPool,
    hasPlaylistAnchor: !!activeShow?.playlistIds?.length,
    hasPinnedMoods: !!activeShow?.moods?.length,
    excludedIds,
    listenerFavourites: favourites.length ? favourites : null,
  });

  return { scope, playlistTracks, activeShow, episodeSource, context: pickContext };
}

// All controller choices use their already-guarded, fit-ordered subset. Every
// stage has the same breaker attribution, neutral reason and Events/Booth log.
function guardedShortlistFallback(candidates: Iterable<any>, { health, log, stage, error, noteLanguage = null }: {
  health?: { modelFailed: boolean }; log: (kind: string, line: string) => void;
  stage: 'pick' | 'repick' | 'guard'; error: string; noteLanguage?: PickNoteLanguage;
}) {
  const tracks = [...candidates];
  const track = tracks[0];
  if (!track) return null;
  if (health) health.modelFailed = true;
  log('shortlist', `Track Shortlist ${stage} fallback: ${error} — taking the best-fitting eligible shortlist track without another model call`);
  logEvent('shortlist.modelFallback', { stage, error, candidates: tracks.length, id: track.id });
  const selectionReason = shortlistClauseSelectionReason(track, '', noteLanguage);
  return { id: String(track.id), musicalReason: '', transition: null, selectionReason, reason: selectionReason };
}

// What a Track Shortlist call needs that the Agentic route reads from its
// session window and pick event: the set's arc (the pool prompt's recentPlays),
// the listener favourites that event names, and a DJ-mode run's target (the
// pool ranks on the same rankTarget). Shared with the Discovery Bench, so a
// comparison sees what a live Shortlist pick sees. Each key is absent when
// empty, so a station without the signal keeps the prompt it had.
export function shortlistSignals(
  queue: any,
  scope: PickerScope,
  rankTarget: { bpm: number | null; key: string | null } | null = null,
  showGenres: readonly string[] | null = scope.genreLock,
): Pick<ShortlistSelectionContext, 'recentPlays' | 'listenerFavourites' | 'mixRun' | 'genreRun'> {
  const hasHistory = Array.isArray(queue?.history);
  const recentPlays = hasHistory ? picker.summariseRecent(queue) : [];
  const favourites = scope.listenerFavourites ?? [];
  // Same newest-first set summariseRecent reads: the track on air, then history.
  // An episode, journey or strict playlist owns the direction — the same
  // exemption the shortlist planner makes — so a run is not named there.
  const run = hasHistory && !ownsPickDirection(scope)
    ? genreRun([queue.current?.track, ...queue.history.map((entry: any) => entry?.track)], showGenres)
    : null;
  return {
    ...(recentPlays.length ? { recentPlays } : {}),
    ...(run ? { genreRun: run } : {}),
    ...(favourites.length ? {
      listenerFavourites: favourites.map(({ track, count }) => ({
        title: String(track?.title ?? 'unknown'),
        ...(track?.artist ? { artist: String(track.artist) } : {}),
        likes: count,
      })),
    } : {}),
    ...(rankTarget ? { mixRun: { bpm: rankTarget.bpm, key: rankTarget.key } } : {}),
  };
}

// A bench compares the same selection inputs without advancing a live run.
export function selectionContextForPick(queue: any, ctx: any, { scope, wantLink = false, audioWaypoint = null, pickAnchor = null, predecessor, rankTarget = null, explore = false, useShortlist = true, showGenres = scope.genreLock, showAt = null }: {
  scope: PickerScope; wantLink?: boolean; audioWaypoint?: number[] | null; pickAnchor?: any;
  predecessor?: ReturnType<typeof predecessorContext>;
  rankTarget?: { bpm: number | null; key: string | null } | null; explore?: boolean; useShortlist?: boolean;
  // The show's genres, soft or strict — the same list buildShortlist plans from.
  showGenres?: readonly string[] | null;
  // The pick's look-ahead clock: the show it airs in decides the effects choice
  // (settings.pickEffectsActive), as for its prompt and schema.
  showAt?: Date | null;
}): ShortlistSelectionContext {
  // A Hot Mix pick reads the anchor's tempo through the Hot Mix resolver, and
  // never falls back to a tempo it calls unknown.
  const hotMix = !!scope.tempoWindow;
  const anchorAnalysis = timePhase('pick.anchorAnalysis', () => (pickAnchor ? library.pickAnalysis(pickAnchor, library.bpmKeyFor(pickAnchor, 'tail'), hotMix) : null));
  const anchorRecord = timePhase('pick.anchorRecord', () => (pickAnchor?.id ? library.get(pickAnchor.id) : null));
  const recentTransitions = settings.pickEffectsActive(settings.resolvePickShow(showAt ?? new Date()))
    ? (typeof queue.recentTransitionChoices === 'function' ? queue.recentTransitionChoices() : [])
    : undefined;
  return {
    currentTrack: pickAnchor ? {
      id: pickAnchor.id ?? null,
      title: pickAnchor.title ?? null,
      artist: pickAnchor.artist ?? null,
      album: pickAnchor.album ?? null,
      bpm: anchorAnalysis?.bpm ?? (hotMix ? undefined : predecessor?.bpm) ?? undefined,
      // The transition leaves the predecessor at its ending, so prefer the
      // measured ending key over its dominant key when boundary analysis exists.
      key: anchorAnalysis?.keyEnd ?? anchorAnalysis?.key ?? predecessor?.key ?? undefined,
      energy: predecessor?.energy ?? undefined,
      pace: pickAnchor.paceMean ?? anchorRecord?.paceMean ?? undefined,
    } : null,
    journeyActive: !!audioWaypoint?.length,
    link: wantLink ? 'A separate safe link may air for this pick.' : 'No link airs for this pick.',
    ...(ctx?.episodeEditorial ? { episodeEditorial: ctx.episodeEditorial } : {}),
    ...(recentTransitions ? { recentTransitions } : {}),
    // Agentic prompts are left exactly as they were: that route reads these
    // from its session window and pick event.
    ...(useShortlist ? shortlistSignals(queue, scope, rankTarget, showGenres) : {}),
    ...(useShortlist ? shortlistSituation(ctx) : {}),
    ...(useShortlist && explore ? { explore: true } : {}),
    ...(useShortlist ? shortlistConversation(session.promptMemory()) : {}),
  };
}

// The run's candidates plus the journey's Shortlist companions (#1977), for the
// Leanings review only. A track the run already surfaced keeps the run's own
// entry. Best effort: a failure leaves the review the run's candidates, as
// before.
async function withJourneyCompanions(
  seen: Map<string, any>,
  inputs: Parameters<typeof journeyCompanions>[0],
  log: (line: string) => void,
): Promise<Map<string, any>> {
  try {
    const { candidates, sourceRuns } = await timePhase('pick.journeyCompanions', () => journeyCompanions(inputs));
    const merged = new Map(seen);
    for (const candidate of candidates) if (!merged.has(candidate.id)) merged.set(candidate.id, candidate);
    logEvent('pick.journeyCompanions', { sourceRuns, added: merged.size - seen.size });
    return merged;
  } catch (err) {
    log(`journey companions for the Leanings review failed: ${(err as Error).message} — reviewing the run's own candidates`);
    return seen;
  }
}

export function shouldExplore({ inRun, audioWaypoint, strictPlaylist }: {
  inRun: boolean; audioWaypoint?: number[] | null; strictPlaylist?: boolean;
}, random = Math.random): boolean {
  return !inRun && !audioWaypoint && !strictPlaylist && random() < EXPLORE_SEED_PROBABILITY;
}

// `ctx` / `rankTarget` are the same values runTrackEvent hands the ordinary
// pool fallback, so the artist guard's pool rescue (#1187) builds a pick from
// exactly the pool a failed run would have produced. The Agentic run needs
// neither; the Shortlist also orders by `rankTarget` and names it as `mixRun`.
// `health` is written by reference: `modelFailed` means the slot was filled
// WITHOUT the model (a Shortlist whose call failed takes its own top track), so
// the caller counts a breaker failure even though a track was queued.
async function pickViaSelectionRoute(queue, ctx, { wantLink, audioWaypoint = null, pickAnchor = null, predecessor, showAt = null, rankTarget = null, editorialLeanings, explore = false, health = { modelFailed: false } }: { wantLink: boolean; audioWaypoint?: number[] | null; pickAnchor?: any; predecessor?: ReturnType<typeof predecessorContext>; showAt?: Date | null; rankTarget?: { bpm: number | null; key: string | null } | null; editorialLeanings: EditorialLeaningsContext; explore?: boolean; health?: { modelFailed: boolean } }): Promise<boolean> {
  const pickStarted = performance.now();
  const { scope, playlistTracks, activeShow, episodeSource, context: pickContext } = await livePickerScope(queue, { audioWaypoint, showAt, context: ctx, pickAnchor });
  if (scope.tempoWindow) queue.log('picker', `Hot Mix "${activeShow?.name}": tempo window ${describeTempoWindow(scope.tempoWindow)}`);
  // livePickerScope prepared the episode context (#1802). Every later use in
  // this pick, the link writer and the pool rescue included, must see that
  // prepared copy, not the raw one this function was handed.
  if (pickContext) ctx = pickContext;
  const useShortlist = settings.get().llm?.trackSelection === 'shortlist';
  // The language every note of this pick is written and worded in: the on-air
  // persona's, read once so the prompt and the Booth line cannot disagree
  // (pick-reason-language.ts; null is English, as before).
  const noteLanguage = onAirPickNoteLanguage();
  const anchorAnalysis = pickAnchor ? library.pickAnalysis(pickAnchor, library.bpmKeyFor(pickAnchor, 'tail'), !!scope.tempoWindow) : null;
  const selectionContext = selectionContextForPick(queue, ctx, {
    scope, wantLink, audioWaypoint, pickAnchor, predecessor, rankTarget, explore, useShortlist,
    showGenres: activeShow?.genres ?? scope.genreLock, showAt,
  });
  // The show and anchor half of a Shortlist plan, shared by the Shortlist's own
  // plan and the Agentic route's journey companions (#1977) so the two cannot
  // plan one pick from different inputs. A function, so the spacing window is
  // read where each plan runs.
  const planningInputs = () => ({
    scope,
    currentTrackId: pickAnchor?.id ?? null,
    currentArtist: pickAnchor?.artist ?? null,
    moods: activeShow?.moods,
    energies: activeShow?.energies,
    genres: activeShow?.genres ?? scope.genreLock,
    eras: activeShow?.eras,
    dominantMood: ctx?.dominantMood,
    // The guard's spacing window, so the list the model reads already leaves
    // those acts out when anything fresher was found. A prepared episode is
    // exempt inside buildShortlist, as it is from the guard.
    recentArtistRoots: queue.neighbourArtistRoots(settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW),
  });
  let steps: number;
  let toolCalls: any[];
  let extras: { seen: Map<string, any> };
  let object: any;
  let agentPickResolution: AgenticPickResolution | null = null;
  let agentPreliminaryId: string | null = null;
  let shortlistPickResolution: ShortlistPickResolution | null = null;
  let shortlistPreliminaryId: string | null = null;
  if (useShortlist) {
    shortlistPickResolution = {
      guardOutcome: 'none',
      queued: false,
      usedMusicalLeanings: false,
    };
    // This route builds and executes the controller's source plan directly.
    // It deliberately never instantiates the tool-loop agent or a tool schema.
    const searches = await prepareShortlistSearches({ activeShow, context: ctx, showAt, episodeSource });
    const shortlist = await buildShortlist({
      ...planningInputs(),
      discoveryPasses: settings.get().llm?.shortlistPasses ?? SHORTLIST_PASSES_DEFAULT,
      explore,
      searches,
      // A fresh draw per pick, like `explore`, so one anchor does not always
      // produce the same plan.
      rotationSeed: Math.floor(Math.random() * 0x100000000),
      // Same target the pool's soft re-rank uses: the run's, else the
      // predecessor's own measured tempo and ending key; in a Hot Mix pick the
      // window's anchor tempo (the curve's, with one) and the predecessor's key.
      transitionTarget: rankTarget ?? hotMixRankTarget(scope.tempoWindow, anchorAnalysis), programmeTarget: !!rankTarget,
    });
    steps = shortlist.sourceRuns.length;
    toolCalls = shortlist.sourceRuns;
    extras = { seen: new Map(shortlist.candidates.map((candidate) => [candidate.id, candidate])) };
    logEvent('shortlist.built', {
      candidates: shortlist.uniqueCandidates,
      sourceRuns: shortlist.sourceRuns,
      elapsedMs: shortlist.elapsedMs,
      spacingSkipped: shortlist.spacingSkipped ?? 0,
    });
    if (!shortlist.candidates.length) {
      const failure = classifyPickFailure({
        pickedId: null,
        seedId: pickAnchor?.id ?? null,
        candidates: 0,
        toolCalls: shortlist.sourceRuns.length,
        shortlist: { returned: shortlist.sourceRuns.reduce((sum, run) => sum + (run.returned || 0), 0) },
      });
      throw Object.assign(new Error(failure.message), { pickFailure: failure });
    }
    shortlistOffers.record(shortlist.candidates.map(candidate => candidate.id));
    let selection: { id: string; selectionReason: string; [field: string]: unknown };
    try {
      selection = await djPick({
        candidates: shortlist.candidates,
        showAt,
        playlistResolved: !!playlistTracks?.length,
        sourceRuns: shortlist.sourceRuns,
        context: selectionContext,
        shortlistResolution: shortlistPickResolution,
        noteLanguage,
      });
    } catch (err: any) {
      // djObject has already spent both of its attempts on this model. The
      // pool answers its own failed call with its first candidate; this list
      // is already ordered by transition fit, so its top track is the same
      // move without paying the pool's two more attempts on the model that
      // just failed. The failure still reaches the breaker (health).
      selection = guardedShortlistFallback(shortlist.candidates, {
        health, log: (kind, line) => queue.log(kind, line), stage: 'pick', error: String(err?.message || err), noteLanguage,
      })!;
    }
    object = { ...selection, reason: selection.selectionReason };
  } else {
    // Shared by reference with both Agentic LLM records. It is settled only
    // after the guards and enqueue, so Debug reports what actually reached the
    // queue rather than what either model claimed.
    agentPickResolution = {
      guardOutcome: 'none',
      queued: false,
      usedMusicalLeanings: false,
    };
    // Name the guard's window on the ask itself (the last user turn), for this
    // run only: the window is re-read per pick, so persisting it in the session
    // would hand a later pick a stale list. Skipped where the guard is (an
    // episode owns its artists).
    const messages = timePhase('pick.windowMessages', () => session.pickWindowMessages());
    const avoidClause = episodeSource ? '' : recentArtistsClause(
      queue.neighbourArtistActs(settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW),
    );
    const ask = messages[messages.length - 1];
    if (avoidClause && ask?.role === 'user') ask.content += avoidClause;
    const run = await pickerAgent.run({
      editorial: ctx?.episodeEditorial ?? '',
      // The operator's steer joins the ask too, not the system prompt, whose
      // cached prefix free text would break. Judged at the pick's look-ahead
      // instant, like the show it follows.
      messages: withSteer(messages, settings.activeSteer((showAt ?? new Date()).getTime())?.prompt),
      scope,
      showAt,
      noteLanguage,
      telemetry: { agentPickResolution },
    });
    steps = run.steps;
    toolCalls = run.toolCalls;
    extras = run.extras;
    object = run.object;
  }
  let song = object?.id ? extras.seen.get(object.id) : null;

  // The model returned an id that isn't in the candidate set it was shown.
  // Both routes type that id as a plain string (#939), so it reaches here
  // rather than dying in djObject's schema check. Two-stage salvage before
  // giving up on the run (both observed live):
  //   1. Near-miss repair — the model transcribed a REAL id imperfectly
  //      (glm-5.1 dropped the final character of a 22-char nanoid; small
  //      local models corrupt 2-3 chars at a time, #939). nearestId only
  //      accepts an unambiguous prefix / clear-winner edit-distance match,
  //      so this can't misfire onto a different track. Free — no model call.
  //   2. Corrective re-pick — the model fabricated an id outright (gpt-5-mini
  //      after an empty tool result) while its `seen` map held real
  //      candidates. One djObject call over those candidates, repaired the
  //      same way, beats paying the pool fallback + a breaker increment for a
  //      run that DID explore.
  if (!song && object?.id && extras.seen.size) {
    const fixed = nearestId(object.id, extras.seen.keys());
    if (fixed) {
      logEvent('pick.repaired', { agent: 'pick', from: object.id, to: fixed });
      queue.log('picker', `agent id "${object.id}" repaired to near-miss match "${fixed}"`);
      object = { ...object, id: fixed };
      song = extras.seen.get(fixed);
      // A Shortlist reason names the track it was built for, which djPick
      // could not resolve from the unrepaired id.
      if (useShortlist) {
        const selectionReason = shortlistClauseSelectionReason(song, object.musicalReason, noteLanguage);
        object = { ...object, selectionReason, reason: selectionReason };
      }
    }
  }
  if (!song && extras.seen.size) {
    const repicked = await repickFromSeen({
      log: (kind, line) => queue.log(kind, line),
      seen: extras.seen, badId: object?.id ?? null, predecessor, showAt,
      playlistResolved: !!playlistTracks?.length,
      telemetryKind: useShortlist ? 'djShortlistRepick' : 'djAgentRepick',
      selectionContext,
      shortlistResolution: shortlistPickResolution,
      health,
      noteLanguage,
    });
    if (repicked) {
      logEvent('pick.repicked', { agent: 'pick', from: object?.id ?? null, to: repicked.id, candidates: extras.seen.size });
      queue.log('picker', `agent returned unknown id "${object?.id}" — re-picked "${repicked.id}" from its own candidates`);
      object = repicked;
      song = extras.seen.get(repicked.id);
    }
  }

  if (!song) {
    // Both salvage stages missed (or the run surfaced zero candidates). The
    // trace still ends ok:true (we fall back to the pool and air a track), so
    // without this explicit event the rejection is invisible to /debug and the
    // log analyzer, which then over-report agent health. Emit it inside the
    // live trace so agent-pick reliability is real.
    //
    // `cause` separates the three ways this lands (#1247) — most usefully the
    // zero-candidate run. An observed empty candidate set cannot produce a
    // validated pick, but it does not by itself establish why discovery and
    // recovery found nothing. Classification lives in util/pick-seed.ts, never
    // inline.
    const failure = classifyPickFailure({
      pickedId: object?.id ?? null,
      seedId: pickAnchor?.id ?? null,
      candidates: extras.seen.size,
      // Real discovery calls only (flattenToolCalls drops the synthetic
      // `done`), so a zero here means the model never explored — which must
      // NOT ride the no-candidates breaker exemption.
      toolCalls: toolCalls.length,
    });
    logEvent('pick.rejected', {
      agent: 'pick', id: object?.id ?? null, candidates: extras.seen.size, steps, toolCalls,
      cause: failure.kind,
    });
    // The verdict rides ON the error so the caller's catch can tell a model that
    // can't drive the harness from tools that had nothing to answer from —
    // only the first is what the circuit breaker exists to catch.
    throw Object.assign(new Error(failure.message), { pickFailure: failure });
  }

  // Both routes now hold a valid, Leanings-blind preliminary pick. Musical
  // Leanings get one compact, separately recorded review over a small
  // deterministic set around it (never a rerank of the whole discovery pool),
  // and can only nominate a controller-verifiable close challenger. The pass
  // is shared so the two routes cannot drift apart again.
  const pickResolution = (useShortlist ? shortlistPickResolution : agentPickResolution)!;
  if (useShortlist) {
    shortlistPreliminaryId = String(song.id);
  } else {
    agentPreliminaryId = String(song.id);
    // Read the model's own note before the verified identity is prefixed to
    // it (#1978): a note describing another candidate becomes plain copy.
    const note = groundPickNote(queue, object.reason, { track: song, candidates: extras.seen.values(), pickAnchor, show: activeShow, route: 'pick' });
    object = { ...object, reason: agenticDiscoverySelectionReason(song, note, pickNoteReferences(queue, pickAnchor, activeShow), noteLanguage) };
    // A note that names nothing on the queued track becomes plain copy too.
    // Keep what the model wrote, so a formatting miss in the identity check
    // can be told from a note about another track.
    if (note?.trim() && object.reason === plainAgenticSelectionReason(song, noteLanguage)) {
      logEvent('pick.notePlain', { agent: 'pick', to: song.id ?? null, note: note.slice(0, 400) });
    }
  }
  pickResolution.preliminary = agenticTrackRef(song);
  // On an Agentic journey pick the run's candidates are the waypoint's
  // neighbourhood alone (#1977): the event tells the model to call
  // tracksTowardJourney, and it often calls nothing else. The Shortlist pairs
  // the journey with the show's context and the anchor's continuity, so its
  // review weighs more than one lane. This route's review gets the same
  // companions, controller-run and only when a review could use them; the
  // run's own `seen` stays as discovery left it for the guards and re-picks.
  const reviewSeen = !useShortlist && audioWaypoint?.length && editorialLeanings.promptValue && !health.modelFailed
    ? await withJourneyCompanions(extras.seen, planningInputs(), (line) => queue.log('picker', line))
    : extras.seen;
  // A model that just failed the pick is not asked to review one: the review
  // is the same kind of structured call, and nothing model-chosen exists to
  // review.
  const leaningsPass = health.modelFailed ? { song, object, reviewed: false } : await runLeaningsReview({
    song,
    object,
    seen: reviewSeen,
    editorialLeanings,
    lastfmTagsFor: (id) => library.get(id)?.lastfmTags,
    djName: session.onAirPersona()?.name ?? null,
    context: selectionContext,
    resolution: pickResolution,
    noteLanguage,
    pickShow: settings.resolvePickShow(showAt ?? new Date()),
    route: useShortlist
      ? {
        kind: 'djShortlistLeaningsReview',
        telemetry: { shortlistResolution: shortlistPickResolution },
        label: 'Musical Leanings review',
        fallback: 'using the initial Shortlist pick',
        failureEvent: 'shortlist.leaningsReviewFailed',
        // The Shortlist settles its final Booth wording after the guards
        // (shortlistReasonForLeanings), so it keeps the review's own sentence.
        replacementReason: (_replacement, leaningsReason) => leaningsReason,
      }
      : {
        kind: 'djAgentLeaningsReview',
        telemetry: { agentPickResolution },
        label: 'Agentic Leanings review',
        fallback: 'using preliminary pick',
        failureEvent: 'pick.leaningsReviewFailed',
        failureFields: { agent: 'pick' },
        replacementReason: (replacement, leaningsReason) =>
          verifiedAgenticReason(agenticSelectionReason(replacement, leaningsReason, noteLanguage), true, replacement, noteLanguage),
      },
    review: (request) => djObject(request),
    reviewTimeoutMs: agentDeadline(),
    log: (line) => queue.log(useShortlist ? 'shortlist' : 'picker', line),
    logEvent,
  });
  song = leaningsPass.song;
  object = leaningsPass.object;
  if (leaningsPass.reviewed) steps += 1;

  // Pick-anchor artist guard (#1124). The discovery tools return a tight
  // cluster around the pick anchor — frequently a run of the SAME artist — and
  // the agent path carries no recentArtists/maxPerArtist filter, because an
  // artist strip inside the tools gutted the similarity pool to ~1 survivor on
  // niche catalogues (#618). So variety is enforced at the point of choice: if
  // the pick repeats the anchor artist and the run surfaced any other-artist
  // candidate, re-pick from just those (a constrained djObject over the run's
  // own `seen`, so it still reasons about flow and writes a coherent link).
  //
  // When that isn't possible, do NOT relax yet (#1187). `seen` is the RUN's view,
  // not the library's — tracksLikeThis answering with eight tracks by the anchor
  // artist while no other tool contributed leaves it single-artist on a 50k
  // catalogue, and reading that as "no alternative exists" is the false negative
  // that put the repeats back on air. Ask the fallback pool for a pick that hard-
  // blocks this artist (so it can't never-starve back to the one we're avoiding)
  // and allow the repeat only if even that comes back empty — logged with the
  // candidate count so "no alternative existed" stays distinguishable from a bug.
  //
  // Both sides of the comparison, and the alternative set, are keyed on the LEAD
  // artist (#1251), so "Marvin Gaye & Tammi Terrell" can't walk past a guard on
  // "Marvin Gaye". The alternatives also step around the artists of the last few
  // plays, because a re-pick that knows only the anchor artist keeps returning to
  // whoever ranks next-highest — the every-other-slot repeat this guard exists
  // to prevent.
  //
  // #1406 widened the ENTRY condition to that same window. Until then it only
  // narrowed the re-pick pool, so the guard never fired on a pick three slots
  // after the same artist and the window was never consulted — every occurrence
  // legal, and the same artist across a whole morning show. The two causes are
  // escalated differently on purpose: an anchor match takes whatever the pool
  // rescue finds, while spacing asks the pool only for an artist outside the
  // window (#2688) and otherwise yields to the run.
  const varietyWindow = settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW;
  let shortlistCorrected = false;
  // Both guards decide WHICH candidates are eligible and hand that set to this
  // re-pick. A model that already failed the pick is not asked to correct it:
  // the controller takes the best-fitting eligible track instead, as it took
  // the top of the whole list.
  // Each guard passes its own rule, which a sole candidate's note names.
  const guardRepick = (rule: SoleCandidateRule) => (alt: Map<string, any>, reason: string) => {
    // One eligible candidate is no choice: take it without a model call (see
    // sole-candidate.ts). The Shortlist route's note is the controller's own
    // clause; the Agentic route's names the track and the guard's rule.
    const sole = soleCandidatePick(alt, rule, noteLanguage);
    if (sole) {
      const only = alt.get(sole.id);
      logEvent('pick.soleCandidate', { agent: useShortlist ? 'shortlist' : 'pick', guard: rule, to: sole.id });
      if (!useShortlist) return Promise.resolve(sole);
      const selectionReason = shortlistClauseSelectionReason(only, '', noteLanguage);
      return Promise.resolve({ ...sole, selectionReason, reason: selectionReason });
    }
    if (health.modelFailed) {
      return Promise.resolve(guardedShortlistFallback(alt.values(), {
        health, log: (kind, line) => queue.log(kind, line), stage: 'guard', error: reason, noteLanguage,
      }));
    }
    return repickFromSeen({
      log: (kind, line) => queue.log(kind, line),
      seen: alt, badId: null, predecessor, showAt,
      playlistResolved: !!playlistTracks?.length,
      reason,
      telemetryKind: useShortlist ? 'djShortlistRepick' : 'djAgentRepick',
      selectionContext,
      shortlistResolution: shortlistPickResolution,
      health,
      noteLanguage,
    });
  };
  // Read once: the album guard below steps around the same neighbours, and two
  // reads of a live queue across two awaits could disagree.
  const neighbourRoots = queue.neighbourArtistRoots(varietyWindow);
  const guarded: Awaited<ReturnType<typeof runArtistGuard<any>>> = episodeSource ? { kind: 'kept' } : await runArtistGuard<any>({
    song, object, pickAnchor,
    seen: extras.seen,
    // Every queue read stays here; the policy module is handed values only.
    recentRoots: neighbourRoots,
    recentDistances: queue.neighbourArtistDistances?.(varietyWindow),
    window: varietyWindow,
    repick: guardRepick('artist'),
    poolRescue: (avoidArtist, avoidAnchorArtist) => pickViaPool(
      queue, ctx, { wantLink, pickAnchor, showAt }, rankTarget, audioWaypoint,
      { avoidArtist, avoidAnchorArtist },
    ),
    freshRescue: {
      // Asked when the rescue would run, after the pick has spent its share of
      // the track on air. A failed Leanings review is a model failure `health`
      // does not carry.
      standDown: () => freshRescueStandDown({
        modelFailed: health.modelFailed
          || (agentPickResolution ?? shortlistPickResolution)?.leaningsReview?.outcome === 'failed',
        remainingSec: queue.remainingSecOnAir?.() ?? null,
      }),
      pick: (avoidArtist, avoidAnchorArtist) => pickViaPool(
        queue, ctx, { wantLink, pickAnchor, showAt }, rankTarget, audioWaypoint,
        { avoidArtist, avoidAnchorArtist, requireFreshArtist: true },
      ),
    },
    log: (line) => queue.log('picker', line),
    logEvent,
  });
  // The pool rescue enqueues, links and records its own session turn, so a
  // rescued slot is a filled slot — runTrackEvent must treat it as done.
  if (guarded.kind === 'rescued') {
    if (useShortlist && shortlistPickResolution) {
      shortlistPickResolution.guardOutcome = 'pool-rescue';
      shortlistPickResolution.queued = false;
      shortlistPickResolution.usedMusicalLeanings = false;
      shortlistPickResolution.rejectionReason = 'pool-rescue';
      logEvent('shortlist.leaningsReview', {
        preliminaryId: shortlistPreliminaryId,
        replacementId: shortlistPickResolution.leaningsReview?.replacementId ?? null,
        finalId: null,
        reviewOutcome: shortlistPickResolution.leaningsReview?.outcome ?? 'not-run',
        guardOutcome: 'pool-rescue', queued: false, usedMusicalLeanings: false,
        rejectionReason: shortlistPickResolution.rejectionReason,
      });
    }
    if (!useShortlist && agentPickResolution) {
      agentPickResolution.guardOutcome = 'pool-rescue';
      logEvent('pick.leaningsReview', {
        agent: 'pick',
        preliminaryId: agentPreliminaryId,
        replacementId: agentPickResolution.leaningsReview?.replacementId ?? null,
        baselineId: agentPickResolution.leaningsReview?.baselineId ?? null,
        reviewedSelectedId: agentPickResolution.leaningsReview?.reviewedSelectedId ?? null,
        proposedReplacementId: agentPickResolution.leaningsReview?.proposedReplacementId ?? null,
        rejectionReason: agentPickResolution.leaningsReview?.rejectionReason ?? null,
        leaningsBasis: agentPickResolution.leaningsReview?.leaningsBasis ?? null,
        leaningsSource: agentPickResolution.leaningsReview?.leaningsSource ?? null,
      evidenceKind: agentPickResolution.leaningsReview?.evidenceKind ?? null,
      editorialEvidence: agentPickResolution.leaningsReview?.editorialEvidence ?? null,
        finalId: null,
        reviewOutcome: agentPickResolution.leaningsReview?.outcome ?? 'not-run',
        guardOutcome: agentPickResolution.guardOutcome,
        queued: false,
        usedMusicalLeanings: false,
      });
    }
    return true;
  }
  if (guarded.kind === 'repicked') {
    shortlistCorrected = useShortlist;
    object = guarded.object;
    song = guarded.song;
    if (agentPickResolution) agentPickResolution.guardOutcome = 'artist-repick';
    if (shortlistPickResolution) shortlistPickResolution.guardOutcome = 'artist-repick';
  }

  // Album cooldown (#1485 FR 3), at the same point of choice and for the same
  // reason: the discovery tools carry no album filter (#618), and around an
  // album track `tracksLikeThis` frequently answers with that album.
  //
  // AFTER the artist guard, on whatever pick it left standing — an album
  // re-pick that ran first could be reverted by the artist guard straight back
  // onto a recent album, since the artist guard knows nothing about records.
  // Nothing to do on a 'rescued' slot: that pick came from the pool, which
  // applies this same cooldown itself.
  //
  // Zero cost when off (the default): albumHours 0 makes recentAlbumKeys empty
  // and the guard is skipped outright, so no queue walk and no branch taken.
  const albumHours = Number(settings.get().picker?.albumHours) || 0;
  if (albumHours > 0) {
    const albumGuarded = await runAlbumGuard<any>({
      song, object,
      seen: extras.seen,
      recentAlbums: queue.recentAlbumKeys(albumHours),
      avoidArtistRoots: neighbourRoots,
      // The pick-anchor artist is never an album re-pick's destination, unless
      // `song` (the pick the artist guard left standing) is already a repeat of
      // it that guard conceded (album-guard.albumGuardAnchorRoot).
      avoidAnchorRoot: albumGuardAnchorRoot(pickAnchor, song, !!episodeSource),
      // The run's `seen` values are the MODEL's projection and carry no
      // compilation flags (adding them would put them in a re-pick prompt), so
      // the key is resolved against the library — the same resolver the pool
      // path's filter uses, which is what makes the two paths agree.
      albumKeyOf: albumKeyFor,
      hours: albumHours,
      repick: guardRepick('album'),
      log: (line) => queue.log('picker', line),
      logEvent,
    });
    if (albumGuarded.kind === 'repicked') {
      shortlistCorrected = useShortlist;
      object = albumGuarded.object;
      song = albumGuarded.song;
      if (agentPickResolution) {
        agentPickResolution.guardOutcome = agentPickResolution.guardOutcome === 'artist-repick'
          ? 'artist-and-album-repick'
          : 'album-repick';
      }
      if (shortlistPickResolution) {
        shortlistPickResolution.guardOutcome = shortlistPickResolution.guardOutcome === 'artist-repick'
          ? 'artist-and-album-repick'
          : 'album-repick';
      }
    }
  }

  // Last, so a softer album re-pick cannot restore the genre run. Only agent
  // selections pass here: requests/operator queueing and pool rescues stay
  // exempt, and so does any show with its own genre list or a prepared
  // episode (genreGuardApplies); a sonic journey does not (#2441). Off
  // performs no history walk or metadata lookup.
  const genreWindow = settings.get().llm?.genreVarietyWindow ?? 0;
  if (genreWindow > 0 && !useShortlist && agentPickResolution
    && genreGuardApplies(scope, activeShow?.genres ?? scope.genreLock)) {
    const genreGuarded = await runGenreGuard<CandidateLike>({
      song, seen: extras.seen, window: genreWindow,
      // The slots this pick will follow, held queue first, as the artist and
      // album windows walk them. Under pair drain `current` is one slot early.
      recentGenres: queue.precedingTracks(genreWindow).map(track => genreKeysFor(track)),
      // Resolved against the library, like albumKeyOf below: the run's `seen`
      // values are the model's projection.
      genreKeysOf: genreKeysFor, recentRoots: neighbourRoots,
      avoidAnchorRoot: artistRootKey(pickAnchor || {}),
      repick: guardRepick('genre'),
      recentAlbums: albumHours > 0 ? queue.recentAlbumKeys(albumHours) : undefined,
      albumKeyOf: albumKeyFor,
      // Only called when every candidate is in the run's genre. Seeded from
      // the pick anchor, the predecessor the re-pick is told about, or during
      // a sonic journey from its waypoint.
      steer: (outsideRun) => steerAwayCandidates(scope, pickAnchor, extras.seen, outsideRun),
      journey: !!scope.audioWaypoint?.length,
      log: line => queue.log('picker', line),
      logEvent,
    });
    if (genreGuarded.kind === 'repicked') {
      object = genreGuarded.object;
      song = genreGuarded.song;
      agentPickResolution.guardOutcome = withGenreRepick(agentPickResolution.guardOutcome);
    }
  }

  // Resolve again after corrective guards; no old member-specific link/effect survives.
  if (song.subFlow || subFlows.list().some(flow => flow.enabled && flow.tracks.some(track => track.id === song.id))) {
    const { scope: freshScope } = await livePickerScope(queue, { showAt, context: ctx });
    const resolved = selectionFlows([song], freshScope)[0];
    if (!resolved) return false;
    song = resolved;
    object.transition = 'normal';
  }

  // The Shortlist model's note must never describe an earlier choice after a
  // corrective artist/album repick. Replace an unsafe note at the final-track
  // boundary, before either Booth/session text or queue metadata can see it.
  if (useShortlist) {
    const replacementId = shortlistPickResolution?.leaningsReview?.replacementId ?? null;
    const replacementSurvivedGuards = resolveAgenticLeaningsUsage({
      hasLeanings: !!editorialLeanings.promptValue,
      preliminaryId: shortlistPreliminaryId,
      replacementId,
      finalId: String(song.id),
      queued: true,
    });
    // Nor name another candidate as this one (#1978). Grounded in place, so
    // the queue-collision re-composition below reads the same clause.
    object.musicalReason = groundPickNote(queue, object.musicalReason, { track: song, candidates: extras.seen.values(), pickAnchor, show: activeShow, route: 'shortlist' });
    object.reason = replacementSurvivedGuards
      ? shortlistReasonForLeanings(object.reason, true, song, noteLanguage)
      : shortlistClauseSelectionReason(song, object.musicalReason, noteLanguage);
    // The review's own sentence reaches here ungrounded: a word from another
    // writing system comes out of it, and the plain credit replaces it only
    // when too little is left.
    if (typeof object.reason === 'string') {
      const cleaned = pickNoteWithoutScriptLeak(queue, object.reason, { track: song, candidates: extras.seen.values(), pickAnchor, show: activeShow, route: 'shortlist' });
      if (cleaned !== object.reason) object.reason = cleaned || shortlistClauseSelectionReason(song, '', noteLanguage);
    }
    if (shortlistPickResolution) {
      shortlistPickResolution.final = agenticTrackRef(song);
      shortlistPickResolution.reason = object.reason ?? null;
    }
  } else if (agentPickResolution) {
    // Agentic Leanings are a controller-verified final-selection cue, not a
    // model-reported diagnostic. A natural DJ-taste reference may survive only
    // when the review replacement is still the final track after both guards.
    const replacementId = agentPickResolution.leaningsReview?.replacementId ?? null;
    const leaningsReplacementSurvivedGuards = resolveAgenticLeaningsUsage({
      hasLeanings: !!editorialLeanings.promptValue,
      preliminaryId: agentPreliminaryId,
      replacementId,
      finalId: String(song.id),
      // This provisional true answers only whether the reviewed replacement
      // survived the guards. The definitive badge still waits for enqueue.
      queued: true,
    });
    // A corrective re-pick's note arrives raw and is grounded here, in place
    // (#1978); the first answer's was grounded above and already carries the
    // verified identity, so this pass leaves it as it is.
    object.reason = groundPickNote(queue, object.reason, { track: song, candidates: extras.seen.values(), pickAnchor, show: activeShow, route: 'pick' });
    object.reason = verifiedAgenticReason(agenticSelectionReason(song, object.reason, noteLanguage), leaningsReplacementSurvivedGuards, song, noteLanguage);
    agentPickResolution.final = agenticTrackRef(song);
    agentPickResolution.reason = object.reason ?? null;
  }
  if (useShortlist) {
    recordShortlistPick({ ms: Math.round(performance.now() - pickStarted), primary: !shortlistCorrected && !health.modelFailed });
  }

  // The picker has seen private selection context. Only after its final choice
  // do we invoke the isolated listener-facing writer with safe prompt data.
  // Recompute its expected air clock here, after discovery and both guards:
  // an agent tool loop can spend enough of the runway to make the cycle-level
  // estimate stale before this separate model call even begins.
  const clockAllowed = speakClockAllowed();
  const linkAirAt = clockAllowed ? linkClockAt(showAt, Date.now()) : null;
  let rawLink = '';
  let linkPersona: ReturnType<typeof session.onAirPersona> = null;
  let linkHostSpeech: ReturnType<typeof session.captureHostSpeech> = null;
  if (wantLink && pickAnchor) {
    try {
      const generated = await generatePickLink({
        previous: pickAnchor, current: song, context: speechClockContext(ctx, linkAirAt),
        clockIsAirTime: !!linkAirAt,
        recap: queue.getDjRecap(), recentTracks: queue.getRecentTracks(),
        recentOpeners: queue.getRecentOpeners(),
        lastLink: queue.getLastLinkText(),
      });
      rawLink = generated.link || '';
      linkPersona = generated.introPersona;
      linkHostSpeech = generated.hostSpeech;
    } catch (err: any) {
      queue.log('error', `DJ link failed: ${err.message}`);
    }
  }
  const say = dropEchoedLink(trimLinkToIntro(rawLink, song, linkPersona, queue, promptHandover(ctx)), queue) || '';
  const link = say || null;
  const fxShow = settings.resolvePickShow(showAt ?? new Date());
  const fxActive = settings.pickEffectsActive(fxShow);
  // The no-FX schema tells the model to leave transition null, but a model can
  // ignore a field description — say so in the log instead of discarding
  // silently (a "blend" in the LLM log that never airs reads as a broken mixer).
  if (!fxActive && object.transition && object.transition !== 'normal') {
    queue.log('mix', `transition "${object.transition}" ignored (${settings.effectsActive() ? 'a DJ Hot Mix show mixes its own transitions' : 'persona not in DJ mode'})`);
  }
  // Per-effect operator switch (#1565). The agent's PICK_SCHEMA keeps the full
  // enum whatever the switches say — it is session-anchored, so narrowing it
  // mid-conversation would contradict the history already in it — and the
  // prompt guidance names what is off. A model that reaches for a switched-off
  // gesture anyway is logged for the same reason as the DJ-mode case above,
  // rather than being dropped in silence.
  if (fxActive && object.transition && object.transition !== 'normal'
    && !settings.effectEnabled(object.transition as TransitionEffect)) {
    queue.log('mix', `transition "${object.transition}" ignored (switched off in settings)`);
  }
  const wants = (kind: TransitionEffect) =>
    fxActive && object.transition === kind && settings.effectEnabled(kind);
  const sweep = wants('sweep');
  const washout = wants('washout');
  const blend = wants('blend');
  const dissolve = wants('dissolve');
  const chop = wants('chop');
  const loop = wants('loop');
  // Attach the link to the pick so it airs as the pick starts (back-announcing
  // the captured pick anchor), instead of immediately over the current track (#189).
  // Stamp `pickAnchor` as the link's intended back-announce target so the queue
  // can drop the link if a request jumps ahead of this pick before it airs.
  // Re-budget the original output: a second strip of `say` could eat a nested
  // leading name that the first pass deliberately kept as spoken text.
  const queued = await enqueuePick(queue, song, object.reason, 'agent', link ? rawLink : null, pickAnchor, { sweep, washout, blend, dissolve, chop, loop }, { linkClockAt: linkClockStampFor(linkAirAt, clockAllowed), introPersona: linkPersona, hostSpeech: linkHostSpeech, showAt });
  // Pick was already queued/on-air and got deduped — don't record a session turn
  // for a track that never airs. Returning false lets runTrackEvent fall through
  // to the pool for a fresh pick.
  if (useShortlist && shortlistPickResolution) {
    const replacementId = shortlistPickResolution.leaningsReview?.replacementId ?? null;
    shortlistPickResolution.queued = queued !== -1;
    shortlistPickResolution.usedMusicalLeanings = resolveAgenticLeaningsUsage({
      hasLeanings: !!editorialLeanings.promptValue,
      preliminaryId: shortlistPreliminaryId,
      replacementId,
      finalId: String(song.id),
      queued: shortlistPickResolution.queued,
    });
    shortlistPickResolution.rejectionReason = queued === -1
      ? 'queue-collision'
      : shortlistPickResolution.leaningsReview?.rejectionReason ?? null;
    if (!shortlistPickResolution.usedMusicalLeanings && queued === -1) {
      object.reason = shortlistClauseSelectionReason(song, object.musicalReason, noteLanguage);
      shortlistPickResolution.reason = object.reason;
    }
    const selectionRecord = {
      id: song.id,
      track: { title: song.title ?? null, artist: song.artist ?? null },
      preliminaryId: shortlistPreliminaryId,
      replacementId: shortlistPickResolution.leaningsReview?.replacementId ?? null,
      reviewedSelectedId: shortlistPickResolution.leaningsReview?.reviewedSelectedId ?? null,
      proposedReplacementId: shortlistPickResolution.leaningsReview?.proposedReplacementId ?? null,
      finalId: String(song.id),
      selectionReason: shortlistPickResolution.reason,
      usedMusicalLeanings: shortlistPickResolution.usedMusicalLeanings,
      leaningsBasis: shortlistPickResolution.leaningsReview?.leaningsBasis ?? null,
      leaningsSource: shortlistPickResolution.leaningsReview?.leaningsSource ?? null,
      evidenceKind: shortlistPickResolution.leaningsReview?.evidenceKind ?? null,
      editorialEvidence: shortlistPickResolution.leaningsReview?.editorialEvidence ?? null,
      leaningsSources: shortlistPickResolution.leaningsReview?.leaningsSources ?? [],
      leaningsOptions: shortlistPickResolution.leaningsReview?.leaningsOptions ?? [],
      reviewOutcome: shortlistPickResolution.leaningsReview?.outcome ?? 'not-run',
      guardOutcome: shortlistPickResolution.guardOutcome,
      queued: shortlistPickResolution.queued,
      rejectionReason: shortlistPickResolution.rejectionReason,
      sourceHint: shortlistSourceHint(song.shortlistSources),
      shortlistSources: song.shortlistSources ?? [],
    };
    logEvent('shortlist.selected', selectionRecord);
    logEvent('shortlist.leaningsReview', selectionRecord);
    if (shortlistPickResolution.queued) {
      queue.log('shortlist', ['Shortlist Pick', selectionRecord.selectionReason, selectionRecord.sourceHint].filter(Boolean).join(' — '), selectionRecord);
    }
  }
  if (!useShortlist && agentPickResolution) {
    const replacementId = agentPickResolution.leaningsReview?.replacementId ?? null;
    agentPickResolution.queued = queued !== -1;
    agentPickResolution.usedMusicalLeanings = resolveAgenticLeaningsUsage({
      hasLeanings: !!editorialLeanings.promptValue,
      preliminaryId: agentPreliminaryId,
      replacementId,
      finalId: String(song.id),
      queued: agentPickResolution.queued,
    });
    // A collision means the reviewed track did not reach the queue. Nothing
    // airs or enters the session, and Debug should not retain preference copy
    // beside a false verified flag.
    if (!agentPickResolution.usedMusicalLeanings) {
      object.reason = verifiedAgenticReason(agenticSelectionReason(song, object.reason, noteLanguage), false, song, noteLanguage);
      agentPickResolution.reason = object.reason;
    }
    logEvent('pick.leaningsReview', {
      agent: 'pick',
      preliminaryId: agentPreliminaryId,
      replacementId,
      baselineId: agentPickResolution.leaningsReview?.baselineId ?? null,
      reviewedSelectedId: agentPickResolution.leaningsReview?.reviewedSelectedId ?? null,
      proposedReplacementId: agentPickResolution.leaningsReview?.proposedReplacementId ?? null,
      rejectionReason: agentPickResolution.leaningsReview?.rejectionReason ?? null,
      leaningsBasis: agentPickResolution.leaningsReview?.leaningsBasis ?? null,
      leaningsSource: agentPickResolution.leaningsReview?.leaningsSource ?? null,
      evidenceKind: agentPickResolution.leaningsReview?.evidenceKind ?? null,
      editorialEvidence: agentPickResolution.leaningsReview?.editorialEvidence ?? null,
      finalId: String(song.id),
      reviewOutcome: agentPickResolution.leaningsReview?.outcome ?? 'not-run',
      guardOutcome: agentPickResolution.guardOutcome,
      queued: agentPickResolution.queued,
      usedMusicalLeanings: agentPickResolution.usedMusicalLeanings,
    });
    if (agentPickResolution.usedMusicalLeanings) {
      queue.log('picker', `Musical Leanings changed Agentic pick "${agentPreliminaryId}" to "${song.id}"`);
    }
  }
  if (queued === -1) return false;
  shortlistOffers.chosen(song.id);
  // Stamped only when the Leanings review decided the pick, so the session
  // window can withhold the note however it is worded: the English sentence
  // says "reflecting …'s taste for", but another language's note carries the
  // preference in brackets, which no English scrub can see
  // (session.ts windowMessages, pick-reason-language.ts).
  const usedMusicalLeanings = (useShortlist ? shortlistPickResolution : agentPickResolution)?.usedMusicalLeanings === true;
  session.appendTurn({
    role: 'dj', kind: 'pick',
    text: object.reason || selectedPickNote(song, noteLanguage),
    meta: {
      trackId: song.id, title: song.title, artist: song.artist,
      steps, toolCalls, say: say || null,
      ...(usedMusicalLeanings ? { usedMusicalLeanings: true } : {}),
    },
  });
  return true;
}

// A speech context with the clock moved to `at` while every editorial field is
// preserved. For links, `at` is the moment the link actually AIRS. A context
// resolved at showAt is right for show IDENTITY but its clock runs PICK_SHOW_LOOKAHEAD_SEC fast, and every pick-attached link spoke
// that padded time — "Local time eight fifty" logged at 08:48 (#1282). So the
// same identity/clock split runPickCycle's handoff makes: show/mood/festival
// stay on showAt, only the clock-derived fields move to air time. Darkness is
// worked out again for `at` when ctx carried it (a boundary can be far enough
// off to cross dawn or dusk, #2433), and rides over unchanged only when the
// coordinates can't place the station.
//
// `airAt` null means the air moment isn't forecastable well enough to speak (no
// look-ahead, or too little runway — #1314): ctx comes back untouched and the
// caller passes clockIsAirTime false, withholding the "Local time" line from the
// prompt entirely rather than showing a time the model must be trusted not to
// use.
function speechClockContext(ctx: any, at: Date | null) {
  if (!at || !ctx) return ctx;
  const clock: any = getClockContext(at);
  if (typeof ctx.clock?.isDark === 'boolean') {
    Object.assign(clock, clockDaylight(at) ?? { isDark: ctx.clock.isDark, darkness: ctx.clock.darkness });
  }
  return { ...ctx, at: at.toISOString(), date: getDateContext(at), clock, time: getTimeContext(at) };
}

function boundarySpeechContext(ctx: any, boundaryAt: unknown) {
  if (typeof boundaryAt === 'number' && Number.isFinite(boundaryAt)) {
    const at = new Date(boundaryAt);
    if (!Number.isNaN(at.getTime())) return speechClockContext(ctx, at);
  }
  if (!ctx) return ctx;
  return { ...ctx, at: undefined, date: undefined, clock: undefined, time: undefined };
}

// Returns 'queued' when a pick was actually enqueued, 'empty' when the pool
// produced none, 'collision' when its pick deduped against something already
// queued. The final fallback ignores the answer (nothing is left to try), but
// the artist-guard rescue in pickViaSelectionRoute needs the distinction: any non-queued
// answer sends the guard back to its own same-artist pick, and only 'empty'
// means the pool truly held no other artist — the relaxation event says which
// (#1187). Under `requireFreshArtist` (#2688) it means no artist outside the
// spacing window.
async function pickViaPool(queue, ctx, { wantLink, pickAnchor, showAt = null }: { wantLink: boolean; pickAnchor?: any; showAt?: Date | null }, rankTarget: { bpm: number | null; key: string | null } | null = null, audioWaypoint: number[] | null = null, opts: { avoidArtist?: string | null; avoidAnchorArtist?: string | null; requireFreshArtist?: boolean } = {}): Promise<'queued' | 'empty' | 'collision'> {
  // A DJ-mode mini-run (feature 4) anchors the pool re-rank to the run's
  // tempo/key target instead of the pick-cycle anchor. null → today's behaviour.
  // A sonic journey (Phase 2) additionally anchors the audio-KNN source to the
  // run's current waypoint vector, drifting the pool toward the destination.
  ctx = await prepareEpisodeContext(ctx);
  const result = await picker.pickViaPool(queue, { ...ctx, flowStartMs: showAt?.getTime() ?? Date.now() }, rankTarget, audioWaypoint, opts);
  if (!result) {
    queue.log('picker', 'pool produced no pick');
    return 'empty';
  }
  return enqueueSelected(queue, ctx, result, { wantLink, pickAnchor, showAt });
}

// The link + enqueue half of a pick whose track is already chosen: the pool
// fallback above and the in-order walk (pickInOrder) both end here, so a chosen
// track gets the same link, the same clock rules and the same session turn
// whichever way it was chosen. 'collision' = push() refused it (dedup or
// blocklist); nothing was queued and no turn was written.
async function enqueueSelected(
  queue, ctx,
  result: { song: any; reason?: string | null; source?: string | null; transition?: string | null },
  { wantLink, pickAnchor, showAt = null }: { wantLink: boolean; pickAnchor?: any; showAt?: Date | null },
): Promise<'queued' | 'collision'> {
  if (result.song.subFlow || subFlows.list().some(flow => flow.enabled && flow.tracks.some(track => track.id === result.song.id))) {
    const { scope } = await livePickerScope(queue, { showAt, context: ctx });
    const resolved = selectionFlows([result.song], scope)[0];
    if (!resolved) return 'collision';
    result = { ...result, song: resolved, transition: resolved.subFlow ? 'normal' : result.transition };
  }
  // Build the between-track link BEFORE enqueueing so it can ride on the queued
  // item and air when the pick starts. It back-announces the captured
  // `pickAnchor` and leads into the pick — that track is the selection's
  // intended predecessor, and the queue drops a stale back-announce if the
  // actual FIFO predecessor changes.
  let link: string | null = null;
  let linkPersona: ReturnType<typeof session.onAirPersona> = null;
  let linkHostSpeech: ReturnType<typeof session.captureHostSpeech> = null;
  // Resolved HERE rather than up in runTrackEvent: the pick call above has
  // already spent part of the runway, and linkClockAt reads the live clock, so
  // asking now is the most honest the forecast can be on this path (#1314).
  const clockAllowed = speakClockAllowed();
  const airAt = linkClockAt(showAt, Date.now());
  if (wantLink && pickAnchor) {
    try {
      const generated = await generatePickLink({
        // ctx with the clock stepped to the link's air moment — showAt's own
        // clock carries the show-attribution padding and ran two minutes fast
        // on air (#1282). Only with the look-ahead resolved AND enough runway
        // left for it to hold may the link speak the clock at all (issue #864:
        // generation-time clocks aired a track late; #1314: forecast clocks
        // aired a filler track early).
        previous: pickAnchor, current: result.song, context: speechClockContext(ctx, airAt),
        clockIsAirTime: !!airAt && clockAllowed,
        // Name the speaker explicitly. Left unset, scripts.generateLink falls
        // back to getEffectivePersona() on the wall clock, which disagrees with
        // the session inside the look-ahead window — the incoming DJ's line
        // written in the outgoing DJ's voice.
        recap: queue.getDjRecap(),
        recentTracks: queue.getRecentTracks(),
        recentOpeners: queue.getRecentOpeners(),
        // Announce mode alternates against the link that last AIRED; every
        // queue read stays at the call site, the prompt layer is handed values.
        lastLink: queue.getLastLinkText(),
      });
      link = generated.link;
      linkPersona = generated.introPersona;
      linkHostSpeech = generated.hostSpeech;
    } catch (err) {
      queue.log('error', `DJ link failed: ${err.message}`);
    }
  }
  // Talk-within-the-intro rides enqueuePick's trimLinkToIntro chokepoint —
  // the pool link needs no enforcement of its own here (#962 follow-up).
  // Transition effects ride the pool path too (pickNextTrack only offers the
  // field when settings.effectsActive()), so a DJ-mode persona keeps its craft
  // while picks run through this fallback. Re-check effectsActive at enqueue
  // time like the agent path does — the queue would strip a stale flag anyway
  // (applyMixTransition's dj-mode-off strip), but not stamping it keeps the
  // pick log honest.
  // The per-effect switches (#1565) are re-checked here for the same reason as
  // effectsActive: pickNextTrack already narrowed the enum it offered, but the
  // pick and the enqueue are separated by a model call, so a switch flipped in
  // between must not reach the annotation.
  const fxActive = settings.pickEffectsActive(settings.resolvePickShow(showAt ?? new Date()));
  const wants = (kind: TransitionEffect) =>
    fxActive && result.transition === kind && settings.effectEnabled(kind);
  const fx = {
    sweep: wants('sweep'),
    washout: wants('washout'),
    blend: wants('blend'),
    dissolve: wants('dissolve'),
    chop: wants('chop'),
    loop: wants('loop'),
  };
  // `pickAnchor` is the link's intended back-announce target (passed to
  // generateLink as `previous`); stamp it so the queue drops the link if a
  // request jumps ahead.
  //
  // The clock stamp is what linkClockDrifted (queue/pure.ts) drops a link on
  // when the real seam lands far from the forecast — so it must only be set
  // when a clock was actually OFFERED. With the station clock off
  // (broadcast/clock-policy.ts) generateLink wrote this line under a flat ban
  // and it cannot contain a time, so a drift drop would cost the operator the
  // whole link to protect a clock that isn't in it. Gated on the STAMP rather
  // than on `airAt` itself, so speechClockContext still steps the daypart tags to
  // air time — "after dark" stays accurate even when the numerals are withheld.
  const queued = await enqueuePick(queue, result.song, result.reason, result.source || 'pool', link, pickAnchor, fx, {
    linkClockAt: linkClockStampFor(airAt, clockAllowed),
    introPersona: linkPersona,
    hostSpeech: linkHostSpeech,
    showAt,
  });
  // Even the pool landed on an already-queued track (a tiny library whose pool
  // collapsed to recents). Skip the session turn and let auto.m3u backstop the
  // slot — the next track-start re-triggers runTrackEvent for a fresh pick.
  if (queued === -1) return 'collision';
  // A pool rescue can choose a track the Shortlist previously offered too.
  // Clear the penalty only once that final track actually reaches the queue.
  if (result.song.id) shortlistOffers.chosen(result.song.id);
  // The reason text is concise on a successful pool pick and useful context for
  // the next turn — but on a failed pool LLM (picker.js returns the sentinel
  // 'fallback (LLM pick failed)'), recording it as the DJ's session turn primes
  // the next agent run with "you failed before", which derails models that read
  // the window. Substitute a neutral phrasing in that case so the conversation
  // still alternates (avoiding user-message coalescing) without the defeatist
  // signal.
  const sessionText = (result.reason && result.reason !== 'fallback (LLM pick failed)')
    ? result.reason
    : selectedPickNote(result.song, onAirPickNoteLanguage());
  session.appendTurn({
    role: 'dj', kind: 'pick',
    text: sessionText,
    meta: { trackId: result.song.id, title: result.song.title, artist: result.song.artist },
  });
  return 'queued';
}

// Play in order (show.playlistInOrder, music/playlist-order.ts): the next anchor
// track in the show's own running order, chosen with no model call. Returns
// false — and runTrackEvent runs today's paths untouched — whenever the walk
// cannot answer: not an in-order show, an anchor that will not resolve, an
// artist episode in charge of this airing, or nothing eligible. The station
// keeps making sound either way.
//
// Deliberately NOT applied: artist spacing, the album cooldown, the no-repeat
// windows and the Leanings review — the operator's order wins, as it does for a
// queued album. Still applied: the blocklist (getPlaylist, then push), the
// show's own hard filters (airableAnchorTracks) and push()'s duplicate guard.
//
// Resolved at `showAt`, the pick's look-ahead clock, like both other paths: a
// pick made inside the incoming show's window walks the INCOMING show.
async function pickInOrder(queue, ctx, { wantLink, pickAnchor, showAt = null, eventText }: { wantLink: boolean; pickAnchor?: any; showAt?: Date | null; eventText: string }): Promise<boolean> {
  const show = settings.resolvePickShow(showAt ?? new Date());
  if (!isInOrderShow(show)) return false;
  ctx = await prepareEpisodeContext(ctx);
  if (showPreparation.read({ context: ctx }).music) {
    noteInOrderStandDown(queue, show, 'an artist episode is steering this airing');
    return false;
  }
  const next = await resolveInOrderNext(show, { busyIds: queue.queuedIds() });
  for (const warning of next.warnings) queue.log('picker', `Show "${show.name}": ${warning}`);
  if (!next.ok) {
    noteInOrderStandDown(queue, show, next.reason);
    return false;
  }
  inOrderStandDowns.delete(show.id);
  session.appendTurn({ role: 'event', kind: 'pick', text: eventText, meta: {} });
  const position = `${next.index + 1} of ${next.total}`;
  const outcome = await enqueueSelected(queue, ctx, {
    song: next.track,
    reason: `Next in the show's running order (${position})`,
    source: 'show-playlist-order',
    transition: null,
  }, { wantLink, pickAnchor, showAt });
  // Committed on a collision too: a track push() refused past the busy-id
  // pre-check (a seasonal blocklist rule turning, a live length-cap change)
  // must not be retried on every pick. auto.m3u covers this one slot, as it
  // does for the pool path's collision.
  try {
    await commitInOrderPick(show.id, next.track, next.index, next.sig);
  } catch (err) {
    queue.log('error', `in-order position for "${show.name}" not saved: ${(err as Error).message}`);
  }
  if (outcome === 'collision') {
    queue.log('picker', `in-order pick "${next.track.title}" (${position}) refused by the queue — stepping past it`);
  }
  return true;
}

// Why each in-order show last stood aside, so the booth log says it once per
// cause rather than on every track. Cleared by the next in-order pick.
const inOrderStandDowns = new Map<string, string>();

function noteInOrderStandDown(queue, show: any, reason: string) {
  if (inOrderStandDowns.get(show.id) === reason) return;
  inOrderStandDowns.set(show.id, reason);
  queue.log('picker', `show "${show.name}" is set to play in order, but ${reason} — picking normally until that changes`);
}

// The per-pick effects nudge on the event turn. Compact on purpose: the full
// per-effect coaching is effectsGuidance() in the system prompt — this only
// keeps the vocabulary and the deliberate-choice reminder fresh in the newest
// turn. Re-describing all seven effects here tripled the coaching per pick
// (system + event + schema description). It names only the gestures the
// operator has left on (#1565): the system prompt already calls the rest
// switched off, and a nudge still offering them contradicted it. With every
// switch off the clause goes, exactly like DJ mode off. With all six on it is
// the historical text byte for byte.
// `show`: the show the pick airs in; a DJ Hot Mix show gets no clause, like
// DJ mode off (settings.pickEffectsActive).
export function effectEventClause(historyNote = '', show: unknown = settings.resolvePickShow()): string {
  if (!settings.pickEffectsActive(show)) return '';
  const on = new Set<TransitionEffect>(settings.enabledEffects());
  if (on.size === 0) return '';
  const names = (kinds: TransitionEffect[]) => kinds.filter(k => on.has(k)).map(k => `"${k}"`).join('/');
  const roles = ([
    [names(['washout', 'loop']), 'end your pick'],
    [names(['sweep', 'dissolve', 'chop']), 'resolve a clash'],
    [names(['blend']), 'only for an exceptionally locked pair'],
  ] as const).filter(([kinds]) => kinds).map(([kinds, role]) => `${kinds} ${role}`);
  return ` Set "transition" by what THIS moment needs, per the TRANSITION EFFECTS guidance — ${[...roles, '"normal" otherwise'].join(', ')}. Vary your craft: never the same transition three picks running, and if your last pick used an effect, lean "normal" now unless the moment clearly calls again.${historyNote}`;
}

// Called by the queue watcher when an autonomous track starts and the queue is
// empty. Posts the event to the session, then picks the next track (and an
// optional between-track link) via the agent, falling back to the pool.
// `ctx` is the pick's context — near a show boundary the queue watcher hands
// in a look-ahead snapshot (getFullContext at the pick's expected airtime) plus
// the matching `showAt` clock, so both pick paths follow the show that will
// actually be on air when the pick plays. `showAt` null → resolve at now,
// exactly the pre-look-ahead behaviour.
// `pickAnchor` is the selection snapshot captured when a pair-drain deadline
// starts a pick — usually the held queue head, not a promise that it remains the
// FIFO predecessor across later awaits. The anchor flows through the event,
// mini-run, pool re-rank and link back-announce target. `anchorPrior` supplies
// its context. Omitted means the cycle anchors to queue.current/history.
// Resolves 'capped' when the hard cap stood the pick down, so the queue can
// report the coast handover (#1992); undefined on every other path.
export async function runTrackEvent(queue, ctx, { wantLink, showAt = null, pickAnchor = null, anchorPrior = null }: {
  wantLink: boolean;
  showAt?: Date | null;
  pickAnchor?: any | null;
  anchorPrior?: any | null;
}): Promise<'capped' | undefined> {
  return withTrace({ kind: 'track-event', wantLink }, async (): Promise<'capped' | undefined> => {
    // Daily token cap. At the hard cap we make NO model call: skip the pick and
    // let Liquidsoap fall through to the LLM-free auto playlist (music keeps
    // playing). In the soft tier we still pick — the stream needs a next track —
    // but cheaply: the stateless pool picker, and no link.
    if (!budget.picksAllowed()) {
      queue.log('budget', 'daily LLM token cap reached — coasting on the auto playlist');
      return 'capped';
    }
    const cheap = budget.preferCheapPicker();
    // Resolve once for the complete logical selection: the prompt event, main
    // model run and every corrective re-pick must agree on whether the rare
    // guest nudge was present.
    const editorialLeanings = timePhase('pick.editorialLeanings', () => resolveEditorialLeanings(showAt));
    // Station voice off (settings.tts.enabled) → still pick, never link. The
    // agent path's event message then orders silence (`say` stays in the
    // schema but nullable, and a disobedient line is dropped at the
    // `wantLink && say` guard), and the pool path skips its generateLink call
    // outright — so no link is written, rendered or aired, and the pick costs
    // exactly what a "stay silent" pick has always cost.
    wantLink = wantLink && !cheap && autoVoiceAllowed();

    const explicitPickAnchor = pickAnchor != null;
    pickAnchor = pickAnchor ?? queue.current?.track ?? null;
    const anchorPriorTrack = explicitPickAnchor ? (anchorPrior ?? null) : (queue.history[0]?.track ?? null);
    await library.load();
    // A Hot Mix pick shows the predecessor's tempo through the Hot Mix
    // resolver, on the same show snapshot livePickerScope reads.
    const predecessor = predecessorContext(pickAnchor, { hotMix: hotMixOf(settings.resolvePickShow(showAt ?? new Date())) != null });
    const eventText = explicitPickAnchor
      ? `Pick-cycle anchor: "${pickAnchor?.title}" by ${pickAnchor?.artist}`
        + (anchorPriorTrack ? ` (after "${anchorPriorTrack.title}" by ${anchorPriorTrack.artist})` : '')
        + '. This queued track is the intended predecessor for this selection. Pick the track intended to follow that anchor.'
      : `Now playing "${pickAnchor?.title}" by ${pickAnchor?.artist}`
        + (pickAnchor?.id ? ` [id: ${pickAnchor.id}]` : '')
        + (anchorPriorTrack ? ` (after "${anchorPriorTrack.title}" by ${anchorPriorTrack.artist})` : '')
        + '. Pick the track to play next.';

    // Play in order (show.playlistInOrder): the show's running order replaces
    // selection outright — no agent, no pool, and no mini-run or journey
    // steering, which is why it runs before advanceRun. Only the link still
    // costs a model call. False means it stood aside and today's paths run.
    // A walked pick still records its show, so the next advanceRun sees the
    // show change it crossed (#1911).
    if (await pickInOrder(queue, ctx, { wantLink, pickAnchor, showAt, eventText })) {
      notePickShow(settings.resolveActiveShow(showAt ?? undefined));
      return;
    }

    const djMode = !!settings.getEffectivePersona()?.djMode;
    // The show this pick will air in, on the same look-ahead clock as the pick
    // brief (pickSystem) and the discovery locks (livePickerScope). A run
    // belongs to one show, and a journey heads somewhere inside it (#1911).
    const pickShow = settings.resolveActiveShow(showAt ?? undefined);
    // Feature 4 + Phase 2 — advance/maybe-start a mini-run; get the tempo/key
    // re-rank target and (when the audio index supports it) a sonic-journey
    // waypoint for the pool's audio anchor.
    const { rankTarget, audioWaypoint, endedForShow } = await timePhase('pick.advanceRun', () => advanceRun(djMode, pickAnchor, { show: pickShow }));
    if (endedForShow) queue.log('picker', `show change — the DJ-mode run ends here; this pick is chosen for ${pickShow ? `"${pickShow.name}"` : 'the autonomous block'}`);
    const inRun = runActive();

    // Selection steering stays in this prompt, but it no longer shares a
    // response schema with listener speech. With a show on air both clauses
    // defer to its brief (#1911): each is the last concrete instruction in the
    // pick event, and a small model followed "keep the energy moving" over the
    // brief in its system prompt. With no show they are byte-identical to before.
    const showFirst = pickShow ? ', inside this show\'s brief — the brief outranks the run' : '';
    const runClause = inRun
      ? ` You're mid-run — keep the energy moving in the same direction (a touch ${energyForDaypart().speed >= 1 ? 'brisker' : 'mellower'})${showFirst}.`
      : '';
    // Gated on the waypoint itself, not inRun: on a run's final pick the run
    // state is already cleared (advanceRun) but the last waypoint — the
    // destination itself — is still the one to land on.
    const journeyClause = !(audioWaypoint && audioWaypoint.length)
      ? ''
      : pickShow
        ? ' A sonic journey is active, heading somewhere inside this show: call tracksTowardJourney and lean toward one of its tracks that fits the show\'s brief — each carries the sound a step along the arc. The brief outranks the arc: never take a track the brief rules out to follow it, and "same energy" or "same era" is no reason to leave it. If nothing fits, pick via the library mood/genre/audio tools inside the brief. Never mention the journey on air.'
        : ' A sonic journey is active: call tracksTowardJourney and lean toward one of its tracks — each carries the sound a step toward where this arc is heading. If it comes back thin, pick via the library mood/genre/audio tools and keep the energy heading the same way. Never mention the journey on air.';
    // Surface the expected predecessor's real Subsonic id so similarSongs /
    // tracksLikeThis actually have one
    // to pass. Without it the agent fabricates a slug from the title/artist
    // (e.g. "lost-sultaan-romeo") and Navidrome answers "data not found".
    // Per-pick effects reminder: the system-prompt guidance alone loses to the
    // session history (the model sees ~40 of its own prior picks, almost all
    // transition:"normal", and copies itself — observed on-air: 19 picks, zero
    // washouts). The event turn is the freshest instruction in the window, so
    // the deliberate-choice nudge rides here.
    const recentT = typeof queue.recentTransitionChoices === 'function' ? queue.recentTransitionChoices() : [];
    const historyNote = recentT.length
      ? ` Your recent transition choices, oldest first: ${recentT.join(', ')} — the station strips a third repeat, so vary deliberately.`
      : '';
    const effectClause = effectEventClause(historyNote, settings.resolvePickShow(showAt ?? new Date()));
    // The turn is split in two: `text` is the factual event the booth log shows
    // the operator, `meta.promptSuffix` carries the model-facing coaching
    // clauses. windowMessages() re-joins them, so the model sees one message and
    // the operator stops reading prompt engineering in the booth log.
    //
    // Listener favourites (#991) ride the EVENT turn, not the system prompt:
    // they change as likes land, and a system prompt that re-renders per call
    // breaks the byte-stable prefix automatic prompt caching keys on.
    // windowMessages keeps only the latest pick event, so the list never
    // multiplies across the window. Mirrored by the pool picker's listener-liked
    // source so both paths lean the same way — a lean, never a lock.
    const favClause = timePhase('pick.favouritesClause', () => likes.favouritesClause(settings.get()?.likes));
    // With a show on air a favourite is a lean inside its brief, never a reason
    // to leave it (#1911): a reported off-brief pick cited a favourite and the
    // outgoing show's mood, not the incoming brief.
    const favShowClause = favClause && pickShow ? FAVOURITES_INSIDE_SHOW : '';
    // Exploration nudge (ε-greedy seed break, music/airing.ts): every pick
    // seeding discovery from the expected predecessor is a random walk that never
    // leaves its similarity cluster, so a fraction of picks steer the round
    // toward the unaired shelf instead. Deliberately carries NO track id — a
    // raw id in the event message is the #1247 seed-echo trap (an id no tool
    // returned can only be a discarded pick); the deepCuts tool is the safe
    // carrier of concrete candidates. Skipped mid-run/journey (they own the
    // direction) and on strict-playlist shows (deep cuts are almost surely
    // off-playlist, so the call would be spent on an emptyResult).
    const explore = shouldExplore({
      inRun, audioWaypoint, strictPlaylist: settings.resolvePickShow(showAt ?? new Date())?.playlistStrict,
    });
    const exploreClause = explore
      ? ' Exploration nudge: include deepCuts in your discovery round this pick — surface something the station has never aired (or hasn\'t in weeks) and give it real consideration when it can fit the moment.'
      : '';
    // An explicit pair-drain anchor may still be queued rather than on air.
    // Keep its id model-facing so similarity tools can use it without showing
    // a raw id in the operator-facing event text.
    const anchorIdClause = explicitPickAnchor && pickAnchor?.id ? ` [id: ${pickAnchor.id}]` : '';
    // The changeover pick (#1911): under the look-ahead clock the incoming
    // show's first track is picked while the live session, and so the whole
    // window, still belongs to the outgoing show. The system prompt already
    // carries the incoming brief; say which show this track airs in, last, so
    // the outgoing history is not read as the show to pick for.
    const liveShowId = session.getSession()?.show?.id ?? null;
    const changeoverClause = (pickShow?.id ?? null) !== liveShowId
      ? ` This track airs in ${pickShow ? `the show "${pickShow.name}"` : 'the autonomous block'}, which follows what is on air now: pick it for ${pickShow ? 'that show\'s brief' : 'that block'}, not for what is ending.`
      : '';
    const promptSuffix = `${predecessorPrompt(predecessor)}${anchorIdClause}${favClause}${favShowClause}${effectClause}${runClause}${journeyClause}${exploreClause}${changeoverClause}`;
    timePhase('pick.appendTurn', () => session.appendTurn({
      role: 'event', kind: 'pick', text: eventText,
      meta: promptSuffix ? { promptSuffix } : {},
    }));

    // `!cheap`: in the soft budget tier we skip both model-led routes and go
    // straight to the one-call pool picker below to stretch the budget.
    //
    // `trackSelection` is the only route switch; the legacy `pickerAgent` flag
    // is derived from it in settings and never read here. Both routes answer to
    // the shared breaker: a model that cannot hold a structured pick fails the
    // Shortlist's one bounded call for the same reason it fails the agent's
    // done tool, and without the breaker every pick would spend that failed
    // call and then the pool's own call on top.
    const shortlistSelected = settings.get().llm?.trackSelection === 'shortlist';
    if (!cheap && !breakerOpen()) {
      try {
        const health = { modelFailed: false };
        const queued = await pickViaSelectionRoute(queue, ctx, {
          wantLink, audioWaypoint, pickAnchor, predecessor, showAt, rankTarget, editorialLeanings, explore, health,
        });
        // A Shortlist whose model call failed still fills the slot from its own
        // list, but the failure counts: the breaker exists to notice a model
        // that cannot hold a structured pick, whichever track ends up airing.
        if (health.modelFailed) breakerFailure(queue);
        else breakerSuccess();
        if (queued) return;
        // Withdrawn because the station left Auto (enqueuePick), not a collision.
        if (queue.stationHoldsPicks?.()) return;
        // The route produced a valid pick but it was already queued/on-air, so
        // push() dropped it. The model itself is healthy — don't trip the
        // breaker; fall through to the pool for a fresh pick (auto.m3u backstops
        // if even the pool can only find an already-queued track).
        queue.log('picker', `${shortlistSelected ? 'shortlist' : 'agent'} pick already queued — falling back to pool`);
      } catch (err) {
        // A run that made at least one real discovery call but ended with no
        // observed candidates is deliberately breaker-exempt (#1247). The empty
        // set proves this run cannot validate a pick; it does not by itself
        // distinguish index coverage, filters, provider/service misses, or
        // recovery behaviour, and therefore is not evidence that the model
        // cannot drive tool calls. Require a real discovery call so a model that
        // emits nothing still counts as a failure; the pool fallback below fills
        // the slot either way.
        const failure = (err as any)?.pickFailure as PickFailure | undefined;
        if (failure && !failure.countsAgainstBreaker) {
          queue.log('picker', `${failure.message} — falling back to pool`);
        } else {
          queue.log('error', `${shortlistSelected ? 'Track Shortlist' : 'DJ agent'} pick failed: ${err.message} — falling back to pool`);
          breakerFailure(queue);
        }
      }
    }
    // The station left Auto during the model call: its pick would be withdrawn
    // as it landed, so the pool call is not spent on it.
    if (queue.stationHoldsPicks?.()) return;
    await pickViaPool(queue, ctx, { wantLink, pickAnchor, showAt }, rankTarget, audioWaypoint);
  });
}

// ---------------------------------------------------------------------------
// Request event — a listener asked for something.
// ---------------------------------------------------------------------------

// Returns { ack, track } on success, or null when the conversational agent is
// disabled or the breaker is open (the caller then runs its own stateless
// matcher cascade). Throws if the agent runs but fails — the caller catches
// and falls back the same way. Agent outcomes here feed the request breaker,
// which is separate from the pick breaker so a picker failure can't take the
// request agent down with it (dj-agent/breaker.ts).
// The caller (routes/request.js) owns the request `event` turn — it posts one
// for every request path, so the agent only appends its own `dj` reply here.
export function requestMatchingEnabled(): boolean {
  return settings.get().llm?.requestMatching === 'agentic';
}

interface RequestAgentInput {
  requester: string;
  text: string;
  alexa?: {
    requestId: string;
    dedication?: RequestDedication | null;
    verifiedCandidate?: AlexaVerifiedCandidate;
    isCancelled: () => boolean;
    waitForCancellation?: () => Promise<boolean>;
  };
  // The route's whole-request deadline (routes/request.ts).
  signal?: AbortSignal;
  // What a model call may spend once a track is chosen: the intro, the claim
  // and spacing re-picks, and the exact recording's speech call.
  introBudgetMs?: () => number;
  // The corrective re-pick with no track in hand. It leaves the fallback's
  // reserve, which the intro's budget doesn't, because a track is already safe
  // by the time an intro runs.
  repickBudgetMs?: () => number;
  // What the request agent may still spend, read as each failover leg starts:
  // the time left before the catalogue fallback's reserve. A backup rerun gets
  // no more than this, and none at all when too little is left.
  agentBudgetMs?: () => number;
  // Called when the run really used identifyRequestedTrack, whatever it answers.
  onEvidenceRun?: () => void;
  // Called in the tick that hands the track to queue.push(), after the last
  // deadline check: the route's deadline never reports a queued track as a
  // timeout (routes/request.ts resolveListenerRequest).
  onQueueCommit?: () => void;
}

export async function runRequest(queue: any, input: RequestAgentInput) {
  if (!requestMatchingEnabled() || requestBreakerOpen()) return null;
  // Over the hard token cap the request agent only runs when requests are
  // exempt (llm.exemptRequests, on by default); otherwise return null and let
  // the caller's stateless matcher cascade handle it without a model call.
  if (!budget.requestsAllowed()) return null;

  try {
    const out = await runRequestViaAgent(queue, input);
    requestBreakerSuccess();
    return out;
  } catch (err) {
    requestBreakerFailure(queue, err);
    throw err;
  }
}

// Would a request for this track be refused right now? The repeat cooldown
// (B6), then push()'s dedupe of a track already queued or on air (#619). The
// exact-request path asks before it writes any speech, and the cooldown refusal
// in runRequestViaAgent asks the same function, so the window can never be
// read two ways.
//
// By id, then by song: another source's copy has an id of its own, and is the
// same song to the listener who just heard it (queue.requestRepeats).
function requestRefusalFor(queue: any, song: { id: string; title?: string; artist?: string }): 'cooldown' | 'already-queued' | null {
  const cdMin = Number((settings.get() as any)?.requests?.repeatCooldownMin ?? 120);
  if (cdMin > 0 && queue.recentlyPlayedIds(cdMin / 60).has(song.id)) return 'cooldown';
  return queue.queuedIds().has(song.id) ? 'already-queued' : queue.requestRepeats(cdMin / 60)(song);
}

// The ack and intro for an exact recording the run already chose (#2528): one
// call with no tools, so it cannot choose again. The answer's id and kind are
// ignored; the lines go through the same claim, echo and voice guards as any
// request answer. Gated before generation on the request budget. Null on any
// failure, and the request path's empty-ack and intro fallbacks apply.
async function exactRequestSpeech({ exactId, title, artist, requester, text, persona, queue, signal }:
  { exactId: string; title: string; artist: string; requester: string; text: string; persona?: Persona | null; queue: any; signal?: AbortSignal }) {
  if (!budget.requestsAllowed()) return null;
  const cur = queue.current?.track || null;
  try {
    const speech: any = await djObject({
      system: requestSystem(persona),
      prompt: `The library has exactly what the listener asked for, and it is already chosen and will play: "${title}"${artist ? ` by ${artist}` : ''} [id: ${exactId}]. `
        + `This is a music request, so "kind" is "track" and "id" is ${exactId}. Write the acknowledgement${autoVoiceAllowed() ? ' and the intro' : ''} for this track only: never another song, and never say it is missing.`
        + (cur ? ` Currently playing: "${cur.title}" by ${cur.artist}.` : '')
        + ` ${isNamedRequester(requester) ? `Listener "${requester}" asked` : 'An unnamed listener asked'}: "${text}".${unnamedRequesterRule(requester)}`,
      schema: requestSchema(),
      temperature: 0.6,
      kind: 'djAgentRequestSpeech',
      signal,
    });
    return {
      ack: typeof speech?.ack === 'string' ? speech.ack : '',
      intro: typeof speech?.intro === 'string' ? speech.intro : '',
    };
  } catch (err) {
    queue.log('error', `exact request speech failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

// The exact recording's speech call, inside the route's deadline. The track is
// already chosen, so it spends the intro's budget, and running out costs the
// lines, never the track: the request path's empty-ack and intro fallbacks apply.
async function exactRequestSpeechWithinDeadline(args: Omit<Parameters<typeof exactRequestSpeech>[0], 'signal'>, deadlineMs?: () => number, parentSignal?: AbortSignal) {
  const remaining = deadlineMs?.();
  if (remaining === undefined) return exactRequestSpeech({ ...args, ...(parentSignal ? { signal: parentSignal } : {}) });
  if (remaining <= 0) return null;
  return withDeadline(remaining, 'request exact speech', signal => exactRequestSpeech({
    ...args,
    signal: parentSignal ? AbortSignal.any([parentSignal, signal!]) : signal,
  })).catch(() => null);
}

async function runRequestViaAgent(queue: any, { requester, text, alexa, signal, introBudgetMs, repickBudgetMs, agentBudgetMs, onEvidenceRun, onQueueCommit }: RequestAgentInput) {
  return withTrace({ kind: 'request', requester }, async () => {
    const throwIfAborted = () => {
      if (!signal?.aborted) return;
      throw signal.reason instanceof Error ? signal.reason : new Error('request resolution aborted');
    };
    const requestSpeech = session.captureAutomaticHostSpeech(session.onAirPersona());
    // Requests stay near-unfiltered — listeners must be able to re-request a
    // song from earlier in the day. 2h covers the "don't repeat the song still
    // ringing in their ears" case and nothing more.
    const recentIds = queue.recentlyPlayedIds(2);
    for (const id of queue.queuedIds()) recentIds.add(id);

    // Pin THIS run to THIS request with an explicit tail message instead of
    // trusting the session's last event turn. routes/request.ts posts request
    // events into the SHARED session, so with two requests in flight the other
    // listener's event can be the more recent one (agent runs take tens of
    // seconds), and the session append is best-effort — if it failed, the
    // window holds no request at all. Either way the tail is what the system
    // prompt points the agent at ("the final user line"). Coalesced into a
    // trailing user message because some providers require strict alternation;
    // windowMessages() returns fresh copies, so appending in place is safe.
    const cur = queue.current?.track || null;
    // What is ahead of this request, as this prompt sees it: the row it will
    // queue behind, and the rows behind that it is shown (the track on air,
    // named in the tail below, and each queued AI pick and listener request,
    // whose note or words the window carries). Read now, not at push(): a pick
    // queued during the run would otherwise be what the stale-link guard
    // checks the line against (#2607), and a line naming the track on air must
    // be judged against it too (#2610).
    const introAhead = queue.requestIntroAhead();
    // Name the listener in the tail ONLY when there is a real name. The
    // system prompt now tells the agent to greet whoever the tail names
    // (REQUESTER_GREETING_CLAUSE), so handing it the ledger stand-in 'anon'
    // would put that word on air as a name (#1347).
    // An unsigned request also says not to invent a name, at the end of this
    // line and so after every named request the window carries (#2644).
    const unnamedRule = unnamedRequesterRule(requester);
    const tail = (isNamedRequester(requester)
      ? `The request to resolve now — listener "${requester}" asks: "${text}"`
      : `The request to resolve now — an unnamed listener asks: "${text}"`)
      + (cur ? ` (currently playing "${cur.title}" by ${cur.artist}${cur.id ? ` [id: ${cur.id}]` : ''})` : '')
      + (unnamedRule ? `.${unnamedRule}` : '');
    const messages = session.windowMessages();
    const last = messages[messages.length - 1];
    if (last && last.role === 'user') last.content += '\n' + tail;
    else messages.push({ role: 'user', content: tail });
    // The echo guards' horizon is this run's whole window, not only THIS
    // request: other listeners' request lines are in `messages` verbatim, and a
    // line that reads one of them out is the same failure. Captured with the
    // window so a request posted mid-run can't widen it past what was seen.
    const echoTexts = [text, ...session.windowRequestTexts()];

    // A request runs with recency only — no show locks. An explicit listener
    // ask wins over the show's strict filters, which is why the scope stops
    // here rather than being built from the active show. A clean show is the
    // one exception: the model never sees what the route would refuse.
    // requestText lets searchLibrary find what the listener named however the
    // model words its query (#2195).
    const scope = pickerScope({ recentIds, repeatOf: queue.requestRepeats(2), requestText: text, excludeExplicit: excludesExplicit(settings.resolvePickShow()) });
    const run = await requestAgent.run({
      messages,
      scope,
      persona: requestSpeech.persona,
      ...(signal ? { abortSignal: signal } : {}),
      ...(agentBudgetMs ? { timeLeftMs: agentBudgetMs } : {}),
    });
    throwIfAborted();
    const { toolCalls, extras } = run;
    const evidenceToolCalls = toolCalls.filter((call: any) => call?.name === 'identifyRequestedTrack');
    if (evidenceToolCalls.length) onEvidenceRun?.();
    const verifiedEvidenceIds = new Set<string>(evidenceToolCalls.flatMap((call: any) => {
      const result = typeof call?.result === 'string'
        ? (() => { try { return JSON.parse(call.result); } catch { return null; } })()
        : call?.result;
      return Array.isArray(result?.candidates)
        ? result.candidates.map((candidate: any) => candidate?.id).filter((id: any): id is string => typeof id === 'string')
        : [];
    }));
    const verifiedPool = (pool: Map<string, any>) => evidenceToolCalls.length
      ? new Map([...pool].filter(([id]) => verifiedEvidenceIds.has(id)))
      : pool;
    // Reassigned when the unknown-id salvage below (repickRequestFromSeen)
    // lands a corrective re-pick — same let-after-destructure shape
    // pickViaSelectionRoute uses for the identical reason.
    let object = run.object;
    const confirmed = alexa?.verifiedCandidate;
    if (confirmed) {
      // Use the library record observed under the confirmed ID. If discovery
      // missed it, the route can try its ID-constrained direct fallback.
      const observed = extras.seen.get(confirmed.id);
      if (!observed || observed.id !== confirmed.id) return null;
      if (object?.id !== confirmed.id) {
        object = { kind: 'track', id: confirmed.id, ack: plainRequestAck(observed, requester), intro: '' };
      }
    }
    // An exact recording the listener asked to play ends the tool loop
    // before `done` (#2528). The id is that recording, and one speech call
    // writes the ack and intro for it. The model's own answer still stands
    // when it gave one: a chat reply takes the chat escape below, and lines it
    // already wrote for this track are kept. A recording that cannot air gets
    // no speech call and falls through to the cooldown / dedup refusal below,
    // never to a substitute: requestRefusalFor is the one check both read.
    // A recording the Alexa listener already confirmed outranks it: the exact
    // path must never swap a confirmed pick for another recording.
    const exact = confirmed ? null : exactRequestIn(toolCalls);
    const exactRow = exact && object?.kind !== 'chat' ? extras.seen.get(exact.id) : null;
    if (exact && exactRow) {
      const title = typeof exactRow.title === 'string' ? exactRow.title : exact.id;
      const artist = typeof exactRow.artist === 'string' ? exactRow.artist : '';
      const refusal = requestRefusalFor(queue, { ...exactRow, id: exact.id });
      const ownLines = object?.id === exact.id && typeof object?.ack === 'string' && object.ack.trim();
      if (!ownLines) {
        throwIfAborted();
        const speech = refusal ? null : await exactRequestSpeechWithinDeadline({ exactId: exact.id, title, artist, requester, text, persona: requestSpeech.persona, queue }, introBudgetMs, signal);
        object = { kind: 'track', id: exact.id, ack: speech?.ack ?? '', intro: speech?.intro ?? '' };
      }
      queue.log('request', `exact recording ${title}${artist ? ` — ${artist}` : ''}${refusal ? ` (${refusal})` : ''}`);
    }

    // Chat escape (C1): an explicit kind:"chat" WITH a null id means this
    // wasn't a music request — answer in persona, queue nothing, skip the
    // cascade. The `kind` half is load-bearing: a null id ALONE is also what an
    // omitted id looks like once coerceModelPayload is done with it, so a weak
    // model forgetting the field would otherwise answer a real music request
    // as chat. Without kind:"chat" a null id reaches the salvage below, and
    // what is left is RequestIdentificationMiss for the route to judge.
    //
    // Echo guard (A2): the ack is the model's own free text, generated from a
    // message that may carry an injected script, so it is guarded like the
    // cascade's chat branch. Not just display — this text becomes a `dj`-role
    // session turn later `windowMessages()` calls condition on, so an unguarded
    // echo poisons future generations even though it never reaches tts.speak.
    if (object?.kind === 'chat' && !object?.id && typeof object?.ack === 'string' && object.ack.trim()) {
      const screened = screenAck(object.ack, echoTexts, 'Heard you loud and clear.');
      if (screened.guard) queue.log('request-guard', `agent chat ack echoed request text — replaced`);
      session.appendTurn({ role: 'dj', kind: 'request', text: screened.ack, meta: { requester, toolCalls } });
      return { ack: screened.ack, track: null, introScript: null, guard: screened.guard, candidateCount: extras.seen.size, confidence: null };
    }

    // Whoever voices this answer, the host and guests on the roster, and the
    // station: the lines may greet any of them without claiming a track.
    const stationNames = stationClaimNames(requestSpeech.persona);
    // Stand-in spacing (#1979). A request is exempt from artist spacing — an
    // explicit ask wins — but a STAND-IN for an ask the library could not
    // meet is the DJ's choice of artist, and #1918 aired Madonna straight
    // after Madonna for "Michael Jackson please". util/request-claim.ts says
    // whether a track is a stand-in, from every line this run writes;
    // artist-guard.ts says what spacing does about it. The window is read
    // once, after the run, so a pick that landed while the agent ran is in it.
    const varietyWindow = settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW;
    const neighbourRoots = queue.neighbourArtistRoots(varietyWindow);
    const runLines: Array<string | null | undefined> = [];
    const noteLines = (answer: any) => runLines.push(answer?.ack, autoVoiceAllowed() ? answer?.intro : null);
    noteLines(object);
    // What the run looked up by name is the ask as the agent read it, so a
    // nickname it resolved ("the King" → "Elvis Presley") is never a stand-in,
    // and nor is what a lookup in the listener's own spelling found. The track
    // the tail named as playing is what a "more of this" ask names.
    const lookups = requestLookups(toolCalls, text);
    const standIn = (track: any, pool: Map<string, any>) => requestStandIn(runLines, {
      track, requestText: text, requester, stationNames, lookups, onAir: cur, others: [...pool.values()].filter((c: any) => c?.id !== track?.id),
    });
    // What a corrective call is offered: no stand-in by a recently-heard
    // artist, unless nothing fresh is left. Spacing rides the call the request
    // was already spending, so it never costs one of its own here.
    const spacedOffer = (pool: Map<string, any>) => {
      const authoritativePool = verifiedPool(pool);
      const { alt, dropped } = requestRepickCandidates(authoritativePool, neighbourRoots, (c) => standIn(c, authoritativePool));
      if (dropped) queue.log('request-guard', `${dropped} stand-in(s) by recently-played artists withheld from the corrective call (spacing window ${varietyWindow} slots)`);
      return alt;
    };
    // The request's ONE corrective model call: the unknown-id salvage, the
    // claim re-pick, or the stand-in spacing re-pick — whichever comes first.
    let corrected = false;

    const providerFailure = extras.failures?.find((failure: any) => failure?.providerFailure === true);
    if (providerFailure) throw providerFailure;

    let song = object?.id ? extras.seen.get(object.id) : null;
    // Near-miss repair, same as the pick path: an unambiguous prefix /
    // clear-winner edit-distance match against the run's own candidates
    // rescues an id the model transcribed imperfectly (#939).
    if (!song && object?.id && extras.seen.size) {
      const fixed = nearestId(object.id, extras.seen.keys());
      if (fixed) {
        logEvent('pick.repaired', { agent: 'request', from: object.id, to: fixed });
        song = extras.seen.get(fixed);
      }
    }
    // Corrective re-pick (D1), same as the pick path's stage 2: the model
    // fabricated an id outright while its `seen` map held real candidates.
    // One djObject call constrained to that set (repickRequestFromSeen,
    // above) salvages the run instead of discarding it wholesale — the
    // caller's stateless matcher cascade is still the fallback when this
    // misses too (the re-pick call itself fails). An omitted id arrives here
    // as null, so a weak model that forgot the field while holding real
    // candidates is salvaged too. The exception is a run that used
    // identifyRequestedTrack: there a null id is the agent saying none of its
    // verified candidates is the song, and a re-pick would turn that into a
    // stand-in the route records as a match.
    //
    // Nor is a null id overruled when the agent looked the listener's words up
    // by name and surfaced nothing they name (named-miss-policy.ts, #2552,
    // #2614): the re-pick has no "none", so it turned "PJ Harvey is not here"
    // into Van Morrison's "Whatever Happened to P.J. Proby". The route hands
    // the miss to the direct lane, whose rule for a named miss is the one rule.
    if (!song && !confirmed && admitsNamedMiss({
      id: object?.id, toolCalls, requestText: text, lookups, candidates: verifiedPool(extras.seen).values(), onAir: cur,
    })) {
      logEvent('request.namedMiss', { agent: 'request', reason: 'no-id', candidates: extras.seen.size });
      queue.log('request', `agent found nothing the listener named among ${extras.seen.size} candidate(s) — no stand-in re-pick`);
      throw new RequestIdentificationMiss('request agent found no track the listener named');
    }
    if (!song && (object?.id || !evidenceToolCalls.length) && extras.seen.size) {
      throwIfAborted();
      corrected = true;
      const repicked = await repickRequestWithinDeadline({
        seen: spacedOffer(extras.seen), badId: object?.id ?? null, requester, text,
        persona: requestSpeech.persona,
      }, repickBudgetMs, signal);
      if (repicked) {
        logEvent('pick.repicked', { agent: 'request', from: object?.id ?? null, to: repicked.id, candidates: extras.seen.size });
        queue.log('request', `agent returned unknown id "${object?.id}" — re-picked "${repicked.id}" from its own candidates`);
        object = repicked;
        song = extras.seen.get(repicked.id);
        noteLines(repicked);
      }
    }
    if (!song) {
      // idInSessionWindow (D2 telemetry): does the bad id appear verbatim
      // anywhere in the EXACT window this run saw (the local `messages` array
      // built above, not a fresh session.windowMessages() call — a concurrent
      // request's session turn can shift the window between this run and now,
      // which would corrupt the diagnostic in either direction)? A hit
      // corroborates the copy-not-fabricate hypothesis behind
      // repickRequestFromSeen (the same hallucinated id recurring hours apart,
      // live — see its comment); a miss doesn't rule that out, it just narrows
      // what's worth chasing next.
      const windowText = messages.map((m: any) => String(m.content ?? '')).join('\n');
      logEvent('pick.rejected', {
        agent: 'request', id: object?.id ?? null, candidates: extras.seen.size, toolCalls,
        idInSessionWindow: !!(object?.id && windowText.includes(object.id)),
      });
      // Real discovery calls only, as on the pick path: a run that never
      // explored says nothing about the library, so it is the model failing,
      // and it must not ride the breaker exemption an empty search earns.
      if (!toolCalls.length) throw new Error(`request agent made no tool calls and returned id ${object?.id ?? 'none'}`);
      if (extras.seen.size === 0 || !object?.id) {
        throw new RequestIdentificationMiss(`request agent found no matching track for id ${object?.id ?? 'none'}`);
      }
      throw new Error(`request agent returned unknown id ${object?.id}`);
    }

    // An evidence lookup is authoritative for description/lyrics requests: a
    // real id surfaced by another tool is still only a stand-in unless the
    // identity tool verified that exact library candidate. Keep this an
    // expected miss so the request breaker remains healthy and the route does
    // not record or queue an unacknowledged substitution as "matched".
    // An exact recording searchLibrary marked (#2528) is identity evidence too:
    // the listener's own words named it and asked to play it.
    if (exact && exactRow) verifiedEvidenceIds.add(exact.id);
    if (evidenceToolCalls.length > 0 && !verifiedEvidenceIds.has(song.id)) {
      throw new RequestIdentificationMiss(`request agent selected an unverified evidence candidate ${song.id}`);
    }

    // Claim guard (#1918): a REAL candidate id under lines that name another
    // artist or title — "Michael Jackson please" queued Madonna under a
    // "Billie Jean" intro. util/request-claim.ts decides what a wrong name is;
    // this is the remedy. One corrective re-pick over the run's candidates
    // (plus the library lookup the agent skipped, when the lines repeat what
    // the listener asked for), checked again; still wrong, or no re-pick, and
    // each misnamed line becomes plain copy naming the queued track. Only a
    // misnamed intro earns the re-pick (claimEarnsRepick); a misnamed ack
    // alone is replaced with the plain ack outright. The unknown-id salvage
    // above already spent this request's one corrective call when it ran.
    // Never a breaker failure: the harness worked, the words did not.
    let claimGuard: string | null = null;
    let plainLines = new Set<MisnamedLine['field']>();
    const misnamed = (answer: any, track: any, pool: Map<string, any>) => misnamedRequestLines(
      { ack: answer?.ack, intro: autoVoiceAllowed() ? answer?.intro : null },
      { track, requestText: text, requester, stationNames, others: [...pool.values()].filter((c: any) => c?.id !== track.id) },
    );
    const firstMiss = misnamed(object, song, extras.seen);
    if (firstMiss.length) {
      // An ack-only miss goes straight to the plain ack: no call, no lookup.
      const canRepick = !confirmed && !corrected && claimEarnsRepick(firstMiss);
      const pool = new Map(extras.seen);
      const lookup = canRepick ? claimLookupQuery(firstMiss, toolCalls) : null;
      if (lookup) {
        throwIfAborted();
        for (const [id, hit] of await lookupRequestClaim(lookup, scope)) if (!pool.has(id)) pool.set(id, hit);
      }
      const claimed = [...new Set(firstMiss.flatMap((m) => m.claims.map((c) => `"${c.text}"`)))].join(', ');
      queue.log('request-guard', `agent ${firstMiss.map((m) => m.field).join('+')} named ${claimed} over "${song.title}" by ${song.artist}${lookup ? ` — looked up "${lookup}"` : ''}`);
      if (canRepick) corrected = true;
      throwIfAborted();
      const repicked = canRepick
        ? await repickRequestWithinDeadline({
          seen: spacedOffer(pool), badId: object?.id ?? null, requester, text,
          persona: requestSpeech.persona, reason: misnamedRepickReason(song, firstMiss),
        }, introBudgetMs, signal)
        : null;
      const from = song.id;
      let stillMisnamed = firstMiss;
      if (repicked) {
        object = repicked;
        song = pool.get(repicked.id);
        noteLines(repicked);
        stillMisnamed = misnamed(object, song, pool);
      }
      plainLines = new Set(stillMisnamed.map((m) => m.field));
      claimGuard = plainLines.size ? 'claim-plain' : 'claim-repicked';
      logEvent('pick.misnamed', {
        agent: 'request', from, to: song.id, lines: firstMiss, lookup, candidates: pool.size, outcome: claimGuard,
      });
      queue.log('request-guard', plainLines.size
        ? `request ${[...plainLines].join('+')} replaced with plain copy for "${song.title}" by ${song.artist}`
        : `request re-picked "${song.title}" by ${song.artist} with lines that name it`);
    }

    // A stand-in for a name the listener asked for outright is the direct
    // lane's to judge (named-miss-policy.ts, #2552): the agent's own lines
    // decline the name, or it looked the name up and chose a track nothing it
    // looked up names, so nothing is queued here and the route's cascade
    // answers `no-match` or takes its honest alternative. An open ask keeps
    // its stand-in, and the result below says it is one.
    if (!confirmed && standInForNamedAsk({
      standIn: standIn(song, extras.seen), track: song, toolCalls, requestText: text, lookups, onAir: cur,
    })) {
      logEvent('request.namedMiss', { agent: 'request', reason: 'stand-in', id: song.id, candidates: extras.seen.size });
      queue.log('request', `agent offered "${song.title}" by ${song.artist} as a stand-in for a name the listener asked for — not queued`);
      throw new RequestIdentificationMiss('request agent offered a stand-in for a named ask');
    }

    // Stand-in spacing (#1979), on the track the claim guard left standing.
    // With the corrective call unspent, a stand-in by a recently-heard artist
    // goes through the normal artist guard: spacing only (no pick anchor, so
    // never the pool rescue — a pool pick is not this listener's request),
    // which yields to the run when nothing fresher was surfaced. What the
    // listener asked for is exempt from the re-pick's narrowing too. A spent
    // call means the corrective pick was already offered spaced candidates;
    // whatever it left stands, as spacing does on a failed re-pick.
    let spacingGuard: string | null = null;
    if (!confirmed && neighbourRoots.size && standIn(song, extras.seen)) {
      if (!corrected) {
        const spaced = await runArtistGuard<any>({
          song, object, pickAnchor: null,
          seen: verifiedPool(extras.seen),
          recentRoots: neighbourRoots,
          // No recentDistances, deliberately: the least-recent swap carries no
          // ack or intro, and this answer is the listener's.
          window: varietyWindow,
          exempt: (c) => !standIn(c, extras.seen),
          repick: (alt, reason) => {
            corrected = true;
            return repickRequestWithinDeadline({
              seen: alt, badId: null, requester, text, persona: requestSpeech.persona,
              reason: `${reason} If no candidate is what they asked for, own the substitution — never present a stand-in as their ask.`,
            }, introBudgetMs, signal);
          },
          // Unreachable: with no anchor the only cause is spacing, whose own
          // rescue (freshRescue) is left out on purpose.
          poolRescue: async () => 'empty',
          log: (line) => queue.log('request-guard', `stand-in by ${line}`),
          logEvent: (name, payload) => logEvent(name, { agent: 'request', ...payload }),
        });
        if (spaced.kind === 'repicked') {
          object = spaced.object;
          song = spaced.song;
          spacingGuard = 'artist-spaced';
          // The new answer's lines get the claim check, never another call.
          // The first answer's verdict described lines that no longer air.
          plainLines = new Set(misnamed(object, song, extras.seen).map((m) => m.field));
          claimGuard = plainLines.size ? 'claim-plain' : null;
          if (plainLines.size) queue.log('request-guard', `request ${[...plainLines].join('+')} replaced with plain copy for "${song.title}" by ${song.artist}`);
        }
      } else if (artistGuardCause(artistRootKey(song), '', neighbourRoots, song.artist) === 'recent') {
        logEvent('pick.artistGuard', {
          agent: 'request', cause: 'recent', basis: 'recent-window', relaxed: true, reason: 'call-spent',
          artist: song.artist, window: varietyWindow,
        });
        queue.log('request-guard', `stand-in by recently-played artist "${song.artist}" allowed — the request's one corrective call is spent (spacing window ${varietyWindow} slots)`);
      }
    }

    // Repeat cooldown (B6) — mirrors the cascade path. `refused` is what tells
    // the caller nothing was queued: it returns a track (the one it declined,
    // so the ack and the operator log can name it), and without the flag the
    // route reported a queue position for a play that will never happen.
    if (requestRefusalFor(queue, song) === 'cooldown') {
      const cdAck = queue.cooldownAck(song, song.title);
      session.appendTurn({ role: 'dj', kind: 'request', text: cdAck, meta: { trackId: song.id, requester, toolCalls } });
      return { ack: cdAck, track: { title: song.title, artist: song.artist, id: song.id }, introScript: null, guard: [claimGuard, spacingGuard].filter(Boolean).join('+') || null, refused: 'cooldown', candidateCount: extras.seen.size, confidence: 1 };
    }

    // Station voice off (settings.tts.enabled) → no intro. requestSchema()
    // already dropped the field from the agent's contract, so normally there
    // is nothing here to discard — this guard covers the switch flipping
    // mid-run (the schema resolved before the flip) and a model inventing the
    // field anyway. Every read below keys off this one binding, and the
    // session then records the ack rather than a line that never aired.
    // Echo guard (A2): a script that reads the request back is regenerated
    // with the request text withheld — it can't echo what it never saw.
    // Plain copy (claim guard above) stands in for a line that misnamed the
    // track. It is composed English, so where that cannot air — a persona that
    // speaks another language, a name in a script the frame can't carry — the
    // metadata-only intro the echo guard regenerates with stands in instead.
    // The track is chosen, so a regeneration that would outrun the route's
    // deadline costs the intro, never the track: the direct path's rule, with
    // the budget the route leaves before its queue reserve.
    const regenerateIntro = () => {
      const generate = () => dj.generateIntro({
        track: trackFields(song), context: null, requestedBy: requester,
        persona: requestSpeech.persona,
      });
      const budgetMs = introBudgetMs?.();
      if (budgetMs === undefined) return generate();
      if (budgetMs <= 0) return Promise.reject(new Error('request intro deadline'));
      return withDeadline(budgetMs, 'request intro', generate);
    };
    const modelIntro = typeof object.intro === 'string' ? object.intro.trim() : '';
    let rawIntro = '';
    if (autoVoiceAllowed()) {
      throwIfAborted();
      rawIntro = !plainLines.has('intro') ? modelIntro
        : plainRequestIntro(song, requester, requestSpeech.persona)
          || String((await regenerateIntro().catch(() => null)) ?? '').trim();
    }
    throwIfAborted();
    const guarded = await guardIntro(rawIntro || null, echoTexts, regenerateIntro);
    if (guarded.guard) queue.log('request-guard', `agent intro echoed request text — ${guarded.guard}`);
    const currentSpeech = session.finalizeAutomaticHostSpeech(guarded.script, requestSpeech);
    const intro = currentSpeech.text || '';
    // The personalised line is screenAck's FALLBACK rather than a `||` on the
    // return below: screenAck already substitutes for an empty ack, so `ack`
    // is never falsy and a downstream `||` is unreachable. Threading it in here
    // means the listener gets the named line in both cases the fallback covers
    // — the model wrote nothing, and the model echoed their own text back.
    const screened = screenAck(plainLines.has('ack') ? plainRequestAck(song, requester) : object.ack, echoTexts, isNamedRequester(requester)
      ? `Coming up for you, ${requester}.`
      : 'Coming up for you.');
    if (screened.guard) queue.log('request-guard', `agent ack echoed request text — replaced`);
    const ack = screened.ack;
    // Several guards can fire on one request (the model echoed in the ack AND
    // in the intro, after misnaming the track) — join rather than let one
    // verdict hide another.
    const guardVerdict = [claimGuard, spacingGuard, guarded.guard, screened.guard].filter(Boolean).join('+') || null;
    const dedication = alexa?.dedication;
    const queuedIntro = dedication
      ? [dedicationSpeech(dedication.target, dedication.locale), intro].filter(Boolean).join(' ')
      : intro;
    let introDropped = false;
    // Queue.push inserts synchronously. Check the live receipt after every
    // awaited lookup, re-pick and intro rewrite, immediately before insertion.
    if (alexa?.isCancelled()) return null;
    if (alexa && await alexa.waitForCancellation?.()) return null;
    // The wait itself yields to CancelRequestIntent. Recheck immediately after
    // it and keep this check adjacent to push: queue.push inserts synchronously,
    // so no cancellation can interleave between this decision and insertion.
    if (alexa?.isCancelled()) return null;
    // A passed deadline has already told the listener it timed out, so queue
    // nothing. Like the cancellation check, it stays adjacent to push: once
    // push() has taken the track, the deadline never removes it.
    throwIfAborted();
    onQueueCommit?.();
    const pos = await queue.push({
      track: trackFields(song),
      ...(alexa && { requestId: alexa.requestId, dedication }),
      requestedBy: requester,
      intent: 'listener request',
      introScript: queuedIntro || null,
      introKind: 'dj-speak',
      // Voice the intro as whoever wrote it (see the pool-pick push above).
      introPersona: currentSpeech.persona,
      introHostSpeech: currentSpeech.hostSpeech,
      linkPrev: introAhead.linkPrev,
      linkSeen: introAhead.linkSeen,
      onIntroDropped: () => { introDropped = true; },
    });
    // Never-play blocklist refused the pick — throw so the route's stateless
    // fallback cascade runs; its own resolution is blocklist-filtered, so the
    // listener gets the standard not-found decline rather than a silent drop.
    if (pos === -2) throw new Error('pick refused by never-play blocklist');
    // A concurrent request already queued this exact track — push() deduped it
    // (#619). Acknowledge honestly (no second back-to-back play, no false
    // "coming up", no intro to air) and still append the line as the session
    // reply so the request event isn't left without one.
    if (pos === -1) {
      const dupAck = queue.dedupAck(song);
      session.appendTurn({
        role: 'dj', kind: 'request',
        text: dupAck,
        meta: { trackId: song.id, requester, toolCalls },
      });
      // The echo guards already ran above even though this pick turned out to
      // be a duplicate — surface the verdict rather than losing it. `refused`
      // for the same reason as the cooldown branch: nothing was queued here.
      return { ack: dupAck, track: { title: song.title, artist: song.artist, id: song.id }, introScript: null, guard: guardVerdict, refused: 'already-queued', candidateCount: extras.seen.size, confidence: 1 };
    }
    const airedIntro = introDropped ? null : intro || null;
    session.appendTurn({
      role: 'dj', kind: 'request',
      // `ack` is guaranteed non-empty (screenAck substitutes), so it always
      // wins over the title fallback when there's no intro — the fallback is
      // kept only as a guard against a future edit making `ack` optional.
      text: airedIntro || ack || `Queued "${song.title}".`,
      meta: { trackId: song.id, requester, toolCalls },
    });

    // What the route records (#2614): a stand-in is `substituted`, never the
    // default `matched`, and the artist the run looked up in the listener's
    // words is the one it could not meet. Read from every line the run wrote,
    // on the track that was queued.
    const substituted = !confirmed && standIn(song, extras.seen);
    return {
      ack,
      track: { title: song.title, artist: song.artist, id: song.id },
      introScript: introDropped ? null : queuedIntro || null,
      guard: guardVerdict,
      candidateCount: extras.seen.size,
      confidence: 1,
      standIn: substituted,
      askedArtist: substituted ? lookedUpListenerWords(toolCalls, text, 'artist')[0] ?? null : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Persona handoff — a two-voice mic-pass at a show boundary.
// ---------------------------------------------------------------------------
//
// When session.maybeRoll() hard-rolls and the effective PERSONA changed, it
// stamps roll metadata on the fresh session (session.pendingHandoff). This runs
// after the roll — driven by whichever maybeRoll call site fires first (the
// queue's track-start, or the :00 hourly cron) — and, when a handoff is pending,
// airs a sign-off in the OUTGOING persona's voice followed by a greeting in the
// incoming persona's voice. Both go through the serialized say.txt voice chain
// (queue.announce → airVoice), so they play cleanly back to back.
//
// Never throws (callers still need to run the pick after it) and is idempotent:
// an in-process claim prevents concurrent renders, while final-track pairs are
// durably marked queued and settle only when they actually reach the stream.
// The two model calls are injectable for the same reason artist-guard's are:
// the thing worth pinning here is the WIRING — which memory each side of the
// mic-pass is handed — and that is only observable at the generator boundary.
// Production passes nothing and gets the real ones.
export interface HandoffDeps {
  generateSignoff?: typeof dj.generateSignoff;
  generateHandoffGreeting?: typeof dj.generateHandoffGreeting;
}

// The session record becomes durable only after queueing succeeds. Keep one
// in-process claim while the LLM/TTS work is running so concurrent picker and
// scheduler paths cannot render the same pair twice.
const handoffRuns = new Set<string>();

export async function runPersonaHandoff(queue: any, ctx: any, deps: HandoffDeps = {}): Promise<void> {
  const generateSignoff = deps.generateSignoff ?? dj.generateSignoff;
  const generateHandoffGreeting = deps.generateHandoffGreeting ?? dj.generateHandoffGreeting;
  const pending = session.pendingHandoff();
  if (!pending) return;
  const isBoundaryHandoff = 'incomingPersonaId' in pending;
  const isSameHostAcknowledgement = !isBoundaryHandoff && pending.sameHost === true;
  const claim = `${pending.personaId}:${pending.at ?? 'unstamped'}`;
  if (handoffRuns.has(claim)) return;
  handoffRuns.add(claim);

  try {

  // Nobody listening → the mic-pass moment has passed; don't stack a stale
  // handoff for later. Budget: treated as an optional segment (muted in soft
  // and hard tiers, policy in dj-budget.ts). Either way, mark aired so it
  // doesn't retry — a handoff fires at most ~once an hour and is cheap to loosen.
  // Station voice off (settings.tts.enabled) is treated the same way: mark it
  // aired so a stale mic-pass isn't queued up waiting for the switch to flip.
  if (!autoVoiceAllowed() || !djCallsAllowed() || !budget.optionalSegmentsAllowed()) {
    session.markHandoffAired();
    return;
  }

  // Expired: the roll happened, but no track boundary came along in time to
  // air it. The hourly cron rolls without airing (scheduler.rollSessionNow's
  // airHandoff=false), so with nobody listening — or across one very long
  // track — a pending mic-pass can outlive the moment it describes. A sign-off
  // names the show that just ended and a greeting opens the one that started;
  // airing that an hour late is worse than staying quiet, the same call
  // airPendingVoice makes for a stale ident.
  if (session.handoffIsStale(pending.at, Date.now(), HANDOFF_MAX_AGE_MS)) {
    queue.log('scheduler', `Dropped pending mic-pass from ${pending.personaName || 'the previous DJ'} — no track boundary in time`);
    session.markHandoffAired();
    return;
  }

  // The ordinary post-roll mic-pass has no rendered-audio recovery window, so
  // retain its established claim-before-air behaviour. Final-track handoffs
  // use the queued state below instead, because their WAVs may wait for a seam.
  if (!isBoundaryHandoff) session.markHandoffAired();

  // Outgoing persona comes from the roll metadata — its clock slot is already
  // over, so getEffectivePersona() no longer returns it.
  // A final-track handoff usually runs BEFORE the roll, while `cur` and the
  // clock still belong to the outgoing show. It can also run after its record
  // moved onto the incoming session (the wall-clock roll won the race, or a
  // restart landed past the boundary: session.ts maybeRoll/recover). Either way
  // its incoming persona and show are the ones captured at arm time, never a
  // fallback to the live session, which before the roll is the outgoing host
  // and the show that is ending. A persona deleted mid-shift → nothing to
  // voice; drop it.
  const personaOut = settings.resolvePersonaById(pending.personaId);
  const cur = session.getSession();
  const personaIn = isBoundaryHandoff
    ? settings.resolvePersonaById(pending.incomingPersonaId)
    : (settings.resolvePersonaById(cur?.persona?.id) || settings.getEffectivePersona());
  if (!personaOut || !personaIn) {
    session.markHandoffAired();
    return;
  }
  // A null incomingShowName is meaningful (show → autonomous), so it is kept
  // as null. The ordinary post-roll mic-pass reads the incoming session's show.
  const showIn = isBoundaryHandoff
    ? (pending.incomingShowName ?? null)
    : (cur?.show?.name || null);
  const showOut = pending.showName || null;
  // The armed record keeps a future contextAt for incoming show identity, but
  // speech facts belong to the scheduled boundary. Unknown legacy/malformed
  // boundaries fail silent for every temporal field rather than leaking the
  // look-ahead clock into either half of the handoff.
  const speechContext = isBoundaryHandoff ? boundarySpeechContext(ctx, pending.boundaryAt) : ctx;
  const incomingEditorial = showPreparation.read({ context: ctx }).editorial;
  // Unsettled but already chosen: the greeting names the subject, with no plan
  // angle (the plan is still pending). Otherwise a current plan's angle, or
  // nothing (#2321). The standalone intro reads the same helper.
  const opening = preparationOpening(isBoundaryHandoff ? session.getBoundaryProgramme() : session.getProgramme(), ctx);
  const promptContext = incomingEditorial
    ? { ...speechContext, episodeEditorial: incomingEditorial }
    : speechContext;
  const outgoingEditorial = pending.episodeEditorial || '';

  await withTrace({ kind: 'handoff', from: personaOut.name, to: personaIn.name }, async () => {
    // A boundary handoff is generated while the outgoing session is deliberately
    // still live. Ordinary mic-passes run after a hard roll and therefore read
    // the archived view. The incoming half always gets the fresh side: before a
    // boundary roll that means an explicit clean slate, not the still-live hour.
    const outgoingRecap = queue.getDjRecap({ prior: !isBoundaryHandoff });
    const outgoingOpeners = queue.getRecentOpeners(6, { prior: !isBoundaryHandoff });
    const incomingRecap = isBoundaryHandoff ? null : queue.getDjRecap();
    const recentOpeners = isBoundaryHandoff ? [] : queue.getRecentOpeners();
    let aired = false;

    // Render both lines before publishing either. The exchange takes the voice
    // chain as one unit, so nothing can slip between sign-off and greeting.
    let signoffText: string | null = null;
    if (!isSameHostAcknowledgement) {
      try {
        signoffText = await generateSignoff({
          personaOut, personaIn, showOut, showIn,
          context: { ...promptContext, episodeEditorial: outgoingEditorial }, recap: outgoingRecap, recentOpeners: outgoingOpeners,
        });
      } catch (err: any) {
        queue.log('error', `Handoff sign-off failed: ${err.message}`);
        signoffText = null;
      }
    }

    // 2. Greeting, in the INCOMING persona's voice. It acknowledges the
    //    outgoing presenter by name but does not ingest their raw sign-off:
    //    that line is an unbounded topic bridge across the session boundary.
    //    Stands alone if the sign-off didn't air.
    //    On a programme show the greeting doubles as the episode's intro, so
    //    the producer's angle (planned before this runs — see the call sites)
    //    rides along; the standalone intro is then skipped (programme.ts).
    //    Only while the plan was written from the preparation now in `ctx`: a
    //    plan from before the episode's catalogue was ready invents its
    //    subject, so that greeting goes without an angle (#2321).
    let greeting: string | null = null;
    try {
      greeting = await generateHandoffGreeting({
        personaIn, personaOut, showIn,
        sameHost: isSameHostAcknowledgement,
        episodeAngle: opening.angle,
        episodeSubject: opening.subject,
        context: promptContext, recap: incomingRecap, recentOpeners,
      });
    } catch (err: any) {
      queue.log('error', `Handoff greeting failed: ${err.message}`);
    }

    if (signoffText && greeting) {
      aired = await queue.announceExchange([
        { persona: personaOut, text: signoffText },
        { persona: personaIn, text: greeting },
      ], 'handoff');
    } else if (signoffText) {
      const outcome = await queue.announce(signoffText, 'handoff', {
        persona: personaOut, meta: { personaId: personaOut.id, personaName: personaOut.name },
      });
      // Older queue doubles return void; the integrated queue returns an
      // explicit refusal only when an already-committed pause owns the seam.
      aired = outcome?.accepted !== false;
    } else if (greeting) {
      const outcome = await queue.announce(greeting, 'handoff', {
        persona: personaIn, meta: { personaId: personaIn.id, personaName: personaIn.name },
      });
      aired = outcome?.accepted !== false;
    }

    if (aired) {
      session.markHandoffQueued();
      logEvent('dj.handoff', { from: personaOut.name, to: personaIn.name, show: showIn });
    }
  });
  } finally {
    handoffRuns.delete(claim);
  }
}
