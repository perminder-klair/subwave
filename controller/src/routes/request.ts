// Listener track requests. POST returns a request id immediately; matching, the
// pick cascade, intro generation and enqueue run in the background, and
// GET /request/:id reports the outcome.
import express from 'express';
import { randomUUID } from 'node:crypto';
import * as subsonic from '../music/subsonic.js';
import * as dj from '../llm/dj.js';
import * as library from '../music/library.js';
import { getFullContext } from '../context.js';
import { queue } from '../broadcast/queue.js';
import * as djAgent from '../broadcast/dj-agent.js';
import * as budget from '../broadcast/dj-budget.js';
import * as session from '../broadcast/session.js';
import * as requestLog from '../broadcast/request-log.js';
import * as listeners from '../broadcast/listeners.js';
import * as likes from '../broadcast/likes.js';
import { generateQueuedRequestIntro } from '../broadcast/request-intro.js';
import * as webhooks from '../broadcast/webhooks.js';
import * as settings from '../settings.js';
import { withDeadline } from '../llm/sdk.js';
import {
  sanitizeRequestText, stripScriptedOpener, cleanRequesterName, cleanMissedArtist, stillInFlight, screenAck,
  isNamedRequester, sorryNoMatch,
} from '../util/request-guard.js';
import {
  checkRateLimit, checkGlobalRateLimit, commitRateLimit, commitGlobalRateLimit, clientIp,
  reserveRequestBudget,
} from '../middleware/ratelimit.js';
import { validatePublicBody } from '../middleware/validate.js';
import { listenerDedicationSchema, listenerRequestSchema } from '../schemas/request.js';
import { asksForKindOfMusic, carriesListenerCredit, classifyListenerRequest, classifyUnsupportedLabels, directRequestUnsupported, isForcedNamedTitle, isFramedTitleOnlyRequest, isRefusedOutcome, isLyricOrFilmDescription, leadingQuotedName, modelFreeRequest, nameSearchTerms, nearTitleMatchesInSlices, normalizeRequestMatch, pinExplicitRequestMatch, repairRequestMatch, requestArtistMatches, requestedRecording, requestName, resolveDirectRequest, resolveExactName } from '../music/request-match.js';
import { canonicalLanguage } from '../music/request-normalize.js';
import { lookupLatestRelease } from '../music/request-release.js';
import type { RequestSelection } from '../music/request-match.js';
import { requestWaitClause } from '../broadcast/queue/pure.js';
import { latestReleaseFallbackAck, matchedRequestLookups, matchedRequestStandIn } from '../util/request-claim.js';
import { ARTIST_VARIETY_WINDOW, drawRankedRequestCandidate, drawRequestCandidate } from '../broadcast/dj-agent/artist-guard.js';
import { agentDeadline, RequestIdentificationMiss } from '../broadcast/dj-agent/breaker.js';
import { isWebSearchProviderError } from '../skills/web-search.js';
import { heldBackFromShow } from '../music/explicit-policy.js';
import * as requestLedger from '../broadcast/request-ledger.js';
import type { AlexaVerifiedCandidate } from '../alexa/listener-features.js';
import type { RequestDedication, RequestReminder, RequestReminderConsent } from '../broadcast/request-ledger.js';
import { requestsClosureNow } from '../util/requests-open.js';

// Why the line is shut while listeners.djCallsAllowed() is false. Off air there
// is no stream to tune in to, so tuning in is not what reopens it.
function requestsPausedMessage(): string {
  return listeners.isStreamOffAir()
    ? 'The station is off air — requests reopen when it comes back.'
    : "The DJ's on autopilot — requests reopen when someone's tuned in.";
}

export const router = express.Router();

type ListenerRequestEntryStatus = 'pending' | 'resolved' | 'failed' | 'cancelled';
type ListenerRequestTrack = { id?: string; title?: string; artist?: string; [key: string]: unknown };

export interface ListenerRequestEntry {
  id: string;
  status: ListenerRequestEntryStatus;
  requester: string;
  text: string;
  createdAt: number;
  startedAt?: number;
  provider?: string;
  rawText?: string;
  injection?: string | null;
  ack?: string | null;
  track?: ListenerRequestTrack | null;
  pick?: ListenerRequestTrack | null;
  queuePosition?: number | null;
  message?: string | null;
  outcome?: string;
  refused?: boolean;
  path?: string;
  pickSource?: string;
  classification?: string;
  intent?: string | null;
  mood?: string | null;
  scope?: string | null;
  sort?: string | null;
  artist?: string | null;
  title?: string | null;
  album?: string | null;
  genre?: string | null;
  language?: string | null;
  searchTerms?: string[] | null;
  candidateCount?: number;
  confidence?: number | null;
  evidenceSource?: string | null;
  finalReason?: string | null;
  providerFailure?: string | null;
  unsupported?: string[];
  ignoredUnsupported?: string[];
  unmetPreferences?: string[];
  lookupErrors?: string[];
  stages?: string[];
  guard?: string | null;
  artistMiss?: string | null;
  missedArtist?: string | null;
  interpretationFallback?: boolean;
  introFailure?: string | null;
  introScript?: string | null;
  // Admission and receipt fields (admitListenerRequest, the Alexa ledger).
  source?: ListenerRequestSource;
  clientKey?: string;
  alexaIdentity?: string;
  verifiedCandidate?: AlexaVerifiedCandidate;
  dedication?: RequestDedication | null;
  reminder?: RequestReminder | null;
  phase?: RequestPhase;
  replacementDecision?: unknown;
  // Set in the tick that hands the track to queue.push(), after the last
  // deadline check: from here the deadline never turns the request into a
  // timeout (resolveListenerRequest).
  committed?: boolean;
  releaseResolution?: RequestSelection['releaseResolution'];
}

// In-memory request index for fast polling and admission checks. The durable
// request log is appended only at terminal state.
// Entries are ListenerRequestEntry; the admission and Alexa receipt code below
// reads them loosely, as it always has.
const requests = new Map<string, any>();
const REQUEST_TTL_MS = 10 * 60 * 1000;
// A listener request is accepted asynchronously, but it must still reach a
// terminal state. The agent keeps `llm.agentTimeoutMs`, so a slow station that
// raised it is not cut off here, and the fallback that deadline promises runs
// after it: the interpreter, then the library lookup, which needs no model. The
// ceiling is therefore the agent's deadline plus a reserve for that fallback.
// A backup rerun of the agent (a primary that timed out) never eats into the
// catalogue's part of it (requestAgentTimeLeftMs).
// `llm.requestTimeoutMs` bounds one generation, never the whole request.
const REQUEST_FALLBACK_RESERVE_MS = 45_000;
// Held back from the interpreter, so a slow one still leaves the literal parse
// time to reach the catalogue. 25 s, measured against 15 s: a miss on a library
// at 2 s a call needs about a dozen calls, and 15 s timed one out.
const REQUEST_CATALOGUE_RESERVE_MS = 25_000;
const REQUEST_QUEUE_RESERVE_MS = 2_000;

export function requestResolutionTimeoutMs(): number {
  return agentDeadline() + REQUEST_FALLBACK_RESERVE_MS;
}

function requestTimeLeftMs(entry: ListenerRequestEntry): number {
  const elapsed = entry.startedAt ? Date.now() - entry.startedAt : 0;
  return requestResolutionTimeoutMs() - elapsed;
}

function requestGenerationTimeoutMs(): number {
  const providerTimeout = Number((settings.get() as any)?.llm?.requestTimeoutMs);
  return Number.isFinite(providerTimeout) && providerTimeout > 0 ? providerTimeout : Infinity;
}

function requestIntroTimeoutMs(entry: ListenerRequestEntry): number {
  return Math.max(0, Math.min(requestTimeLeftMs(entry) - REQUEST_QUEUE_RESERVE_MS, requestGenerationTimeoutMs()));
}

// The time left before the catalogue's reserve. The request agent gets it as
// its cap, read as each failover leg starts: the primary keeps its own
// deadline (well inside it), and a backup rerun gets only what is left, so the
// ceiling never cancels a backup run in place of the fallback.
function requestAgentTimeLeftMs(entry: ListenerRequestEntry): number {
  return Math.max(0, requestTimeLeftMs(entry) - REQUEST_CATALOGUE_RESERVE_MS);
}

// What a model may spend with no track in hand and still leave the catalogue its
// reserve: the interpreter, and a re-pick, which needs the library if it fails.
function requestReadingTimeoutMs(entry: ListenerRequestEntry): number {
  return Math.min(requestAgentTimeLeftMs(entry), requestGenerationTimeoutMs());
}

function throwIfRequestResolutionAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason instanceof Error ? signal.reason : new Error('request resolution aborted');
  throw reason;
}

export function verifiedCandidateMatches(
  pick: { id?: unknown } | null | undefined,
  candidate: AlexaVerifiedCandidate | null | undefined,
): boolean {
  return !candidate || String(pick?.id || '') === candidate.id;
}

export type ListenerRequestSource = 'browser' | 'alexa';
export type RequestPhase = 'pending' | 'queued' | 'playing' | 'finished' | 'interrupted' | 'cancelled' | 'resolved' | 'failed';
export interface ListenerRequestStatus {
  status: 'pending' | 'resolved' | 'failed' | 'cancelled' | 'unknown';
  success: boolean;
  requestId?: string;
  phase?: RequestPhase;
  ack?: string | null;
  track?: { id?: string; title?: string | null; artist?: string | null } | null;
  queuePosition?: number | null;
  etaSeconds?: number | null;
  outcome?: string | null;
  message?: string | null;
  dedication?: RequestDedication | null;
  reminder?: RequestReminder | null;
}

export type PublicListenerRequestStatus = Omit<ListenerRequestStatus, 'reminder'> & {
  reminder?: Omit<RequestReminder, 'alertToken'> | null;
};

export function publicListenerRequestStatus(status: ListenerRequestStatus): PublicListenerRequestStatus {
  const { reminder, ...withoutReminder } = status;
  return {
    ...withoutReminder,
    reminder: reminder ? {
      createdAt: reminder.createdAt,
      triggerAt: reminder.triggerAt,
      forecastSeconds: reminder.forecastSeconds,
      leadSeconds: reminder.leadSeconds,
    } : reminder,
  };
}

// settings.requests.onePendingPerIp: an IP's previous request must resolve AND
// leave the upcoming queue before the next is accepted. A request currently on
// air has already left the waiting line and does not block the next request.
// pruneRequests() janitors.
const lastByIp = new Map<string, any>();
const replacementLocks = new Map<string, Promise<void>>();

// An Alexa receipt outlives the TTL while it is resolving or queued: its
// resolver and its cancellation must see the same entry until it settles, and
// a queued receipt owns its listener's slot until the item leaves. A web
// request keeps develop's rule: entry and IP hold are both dropped at the TTL.
function heldPastTtl(id: string, entry: { source?: string; status?: string }, queuedRequests: Set<unknown>): boolean {
  return entry.source === 'alexa' && (entry.status === 'pending' || queuedRequests.has(id));
}

function pruneRequests() {
  const cutoff = Date.now() - REQUEST_TTL_MS;
  const queuedRequests = new Set<unknown>(queue.upcoming.map(item => item.requestId));
  for (const [id, entry] of requests) {
    if (entry.createdAt < cutoff && !heldPastTtl(id, entry, queuedRequests)) requests.delete(id);
  }
  for (const [ip, entry] of lastByIp) {
    if (entry.source === 'alexa' ? !requests.has(entry.id) : entry.createdAt < cutoff) lastByIp.delete(ip);
  }
}

function queueStatusFor(id: string): { phase: RequestPhase; queuePosition?: number; etaSeconds?: number | null } | null {
  const upcomingIndex = queue.upcoming.findIndex(item => item.requestId === id);
  if (upcomingIndex >= 0) {
    return {
      phase: 'queued',
      queuePosition: upcomingIndex + 1,
      etaSeconds: queue.airForecastSec(queue.upcoming[upcomingIndex]),
    };
  }
  if (queue.current?.requestId === id) return { phase: 'playing' };
  if (queue.history.some(item => item.requestId === id)) return { phase: 'finished' };
  return null;
}

function statusFromEntry(entry: any): ListenerRequestStatus {
  const queueState = queueStatusFor(entry.id);
  const phase = queueState?.phase || entry.phase || (entry.status === 'resolved' ? 'resolved' : entry.status);
  return {
    status: entry.status === 'pending' ? 'pending' : entry.status === 'cancelled' ? 'cancelled' : entry.status === 'failed' ? 'failed' : 'resolved',
    success: entry.status === 'resolved',
    requestId: entry.id,
    phase,
    ack: entry.ack || null,
    track: entry.pick || entry.track || null,
    queuePosition: queueState?.queuePosition ?? entry.queuePosition ?? null,
    etaSeconds: queueState?.etaSeconds ?? null,
    outcome: entry.outcome || null,
    message: entry.message || null,
    dedication: entry.dedication || null,
    reminder: entry.reminder || null,
  };
}

function statusFromRecord(record: requestLedger.RequestLedgerRecord): ListenerRequestStatus {
  const queueState = queueStatusFor(record.id);
  const phase = queueState?.phase || (record.status === 'pending' ? 'pending' : record.status);
  return {
    status: record.status === 'pending' ? 'pending' : record.status === 'cancelled' ? 'cancelled' : record.status === 'resolved' ? 'resolved' : 'failed',
    success: record.status === 'resolved',
    requestId: record.id,
    phase,
    ack: record.ack || null,
    track: record.track || null,
    queuePosition: queueState?.queuePosition ?? record.queuePosition ?? null,
    etaSeconds: queueState?.etaSeconds ?? null,
    outcome: record.outcome || null,
    message: record.message || null,
    dedication: record.dedication || null,
    reminder: record.reminder || null,
  };
}

function getListenerRequestStatus(id: string): ListenerRequestStatus {
  const entry = requests.get(id);
  if (entry) return statusFromEntry(entry);
  const record = requestLedger.get(id);
  return record ? statusFromRecord(record) : { status: 'unknown', success: false };
}

export function getLatestAlexaRequestStatus(identity: string): ListenerRequestStatus | null {
  const record = requestLedger.latestForAlexa(identity);
  return record ? getListenerRequestStatus(record.id) : null;
}

export function getAlexaRequestStatus(identity: string, id: string): ListenerRequestStatus | null {
  const record = requestLedger.get(id);
  if (!record || record.source !== 'alexa' || record.alexaIdentity !== identity) return null;
  return getListenerRequestStatus(id);
}

// A clean show's rule inside every draw, so a draw lands on what can air and
// the refusal below is left for an ask with nothing else to offer. Silent:
// heldBackForShow is the one that says so in the booth log.
const heldBack = (song: any) => heldBackFromShow(song, settings.resolveActiveShow());

// The shortcut shares identity lookup. Seed/queued tracks are excluded; recent
// plays retain the upstream soft two-hour preference.
async function pickMoreByArtist(artistName: string, recentIds: Set<string>, seedId?: string | null) {
  const repeats = queue.requestRepeats(2);
  const result = await resolveDirectRequest({ artist: artistName }, {
    catalog: subsonic, recentIds: new Set<string>(), queuedIds: queue.queuedIds(), currentId: seedId, repeatOf: queue.requestRepeats(0), heldBack,
    choose: songs => {
      const fresh = songs.filter(song => !recentIds.has(song.id) && !repeats(song));
      const pool = fresh.length ? fresh : songs;
      return pool[Math.floor(Math.random() * pool.length)] || null;
    },
    moodSongs: async () => [], fallbackSongs: async () => [],
  });
  return result.outcome === 'matched' ? result.track : null;
}

// "more like this" fallback when the playing artist has nothing else in the
// library: prefer the audio-similarity extension, then the Last.fm graph.
// Excludes the seed track and recent plays.
async function pickSimilarToTrack(reference, recentIds: Set<string>) {
  const id = reference?.track?.id;
  if (!id) return null;
  const exclude = new Set(recentIds);
  exclude.add(id);
  const repeats = queue.requestRepeats(2);
  const pickFresh = (songs) => {
    const list = (songs || []).filter((s) => s?.id && !exclude.has(s.id) && !repeats(s) && !heldBack(s));
    if (list.length === 0) return null;
    return list[Math.floor(Math.random() * list.length)];
  };
  try {
    if (await subsonic.supportsSonicSimilarity()) {
      const pick = pickFresh(await subsonic.getSonicSimilarTracks(id, { count: 25 }));
      if (pick) return pick;
    }
  } catch (err) { queue.log('error', `more-like-this sonic similar failed: ${err.message}`); }
  try {
    const pick = pickFresh(await subsonic.getSimilarSongs(id, { count: 25 }));
    if (pick) return pick;
  } catch (err) { queue.log('error', `more-like-this similar songs failed: ${err.message}`); }
  return null;
}

// Append the durable debug record once, at a request's terminal state. Best
// effort: a logging hiccup must never affect the listener's outcome. Called from
// resolveRequestCore's terminal closures and the crash catch below.
function syncAlexaLedger(entry: any): void {
  if (entry.source !== 'alexa') return;
  void requestLedger.update(entry.id, {
    status: entry.status,
    track: entry.pick
      ? { id: entry.pick.id, title: entry.pick.title, artist: entry.pick.artist }
      : entry.track || null,
    ack: entry.ack || null,
    outcome: entry.outcome || null,
    message: entry.message || null,
    queuePosition: entry.queuePosition ?? null,
    dedication: entry.dedication || null,
    reminder: entry.reminder || null,
  }).catch(error => queue.log('error', `request ledger update failed: ${error instanceof Error ? error.message : String(error)}`));
}

function recordOutcome(entry) {
  try {
    requestLog.record({
      t: new Date(entry.createdAt).toISOString(),
      id: String(entry.id).slice(0, 8),
      requester: entry.requester,
      source: entry.source || 'browser',
      text: entry.text,
      rawText: entry.rawText ?? null,
      injection: entry.injection ?? null,
      status: entry.status,
      ms: entry.startedAt ? Date.now() - entry.startedAt : null,
      path: entry.path || null,
      pickSource: entry.pickSource || null,
      intent: entry.intent ?? null,
      mood: entry.mood ?? null,
      scope: entry.scope ?? null,
      sort: entry.sort ?? null,
      artist: entry.artist ?? null,
      genre: entry.genre ?? null,
      language: entry.language ?? null,
      searchTerms: entry.searchTerms ?? null,
      artistMiss: entry.artistMiss ?? null,
      outcome: entry.outcome ?? null,
      title: entry.title ?? null,
      album: entry.album ?? null,
      lookupErrors: entry.lookupErrors ?? [],
      interpretationFallback: entry.interpretationFallback ?? false,
      unsupported: entry.unsupported ?? [],
      ignoredUnsupported: entry.ignoredUnsupported ?? [],
      unmetPreferences: entry.unmetPreferences ?? [],
      provider: entry.provider ?? null,
      providerFailure: entry.providerFailure ?? null,
      classification: entry.classification ?? null,
      stages: entry.stages ?? [],
      candidateCount: entry.candidateCount ?? 0,
      confidence: entry.confidence ?? null,
      evidenceSource: entry.evidenceSource ?? null,
      finalReason: entry.finalReason ?? entry.pickSource ?? entry.outcome ?? null,
      track: entry.pick
        ? { title: entry.pick.title, artist: entry.pick.artist, id: entry.pick.id }
        : (entry.track || null),
      ack: entry.ack || null,
      introScript: entry.introScript || null,
      message: entry.message || null,
      guard: entry.guard ?? null,
      introFailure: entry.introFailure ?? null,
      releaseResolution: entry.releaseResolution ?? null,
    });
  } catch (err) {
    queue.log('error', `request-log record failed: ${err.message}`);
  }
  syncAlexaLedger(entry);
}

// Accumulate guard verdicts: one request can trip both the ack and intro guards.
function flagGuard(entry, verdict: string | null | undefined) {
  if (!verdict) return;
  entry.guard = entry.guard ? `${entry.guard}+${verdict}` : verdict;
}

// Append an honest wait to a queued request's acknowledgement (#1622 FR 4).
//
// A request has always joined the back of a FIFO queue, and that queue used to
// be one or two picks deep, so "coming up" was true within a track or two. An
// operator block can now put a whole album in front of it — and it must, since
// `drain-policy.ts` makes FIFO non-negotiable (a request IS the successor
// arriving) and jumping the block would split the record the block exists to
// keep whole. So the listener is told how long instead of being left to
// conclude the station is broken.
//
// Called at the THREE sites that queue a track and report a position (the
// more-like-this shortcut, the agent path, the stateless cascade) — one helper
// rather than three copies of the same walk.
//
// Addressed by TRACK ID rather than by taking the tail of `upcoming`: there are
// awaits between the push and here, so a concurrent request or a pick can have
// appended in the meantime and the tail is not reliably ours. The LAST match
// is, since `allowDuplicate` means the same id can sit in the queue twice and
// the newest copy is the one just pushed.
//
// Says nothing at all when the item is gone (it aired while the acknowledgement
// was being written) or the forecast is unknown or short — which is exactly the
// pre-block behaviour. The phrasing rules live in the pure `requestWaitClause`,
// never inline here.
function withWaitNotice(ack: string | null | undefined, trackId: string | null | undefined): string | null {
  if (!ack) return ack ?? null;
  if (!trackId) return ack;
  const idx = queue.upcoming.map(i => i.track?.id).lastIndexOf(trackId);
  if (idx < 0) return ack;
  // The LAST block ahead of it is the one still playing when this request comes
  // round, so it is the one worth naming.
  const blockLabel = [...queue.upcoming.slice(0, idx)].reverse().find(i => i.block)?.block?.label ?? null;
  return `${ack}${requestWaitClause({ waitSec: queue.airForecastSec(queue.upcoming[idx]), blockLabel })}`;
}

// A clean show holds a track tagged explicit back from listeners too. The draws
// already go around one (heldBack), so what reaches this is an ask with nothing
// else to offer. Checked before the intro is written, and declined by the caller
// with the same not-found copy as the blocklist, so the reason does not leak. The
// agent path never gets here: its scope hides these tracks from the model. Judged
// on the show on air now, and an operator's own push does not come through this
// route.
function heldBackForShow(track: any): boolean {
  const show = settings.resolveActiveShow();
  if (!heldBackFromShow(track, show)) return false;
  queue.log('blocked', `${track?.title} — ${track?.artist} (request held back: tagged explicit, clean show "${show?.name}")`);
  return true;
}

// A comparison ("something like Michael Jackson", "anything like this",
// "similar") opens the similar-to-current rung. Never a bare "like": "I'd
// like X by Y" names X, and Y's catalogue answers a miss better.
const ON_AIR_REFERENCE = /\bsimilar\b|\b(?:something|anything|more|songs?|tracks?|music|stuff|one)\s+like\b|\blike\s+(?:this|that|these|those)\b|\bmatch\s+this\b/i;

const UNSUPPORTED_REFUSAL = `I couldn't reliably check all the conditions in that request. Try naming a song, artist, album, genre or simple mood.`;
const EVIDENCE_MISS_REFUSAL = `I couldn't identify that song from the description. Try naming the title or artist.`;

function requestCooldownIds(): Set<string> {
  const cooldownMin = Number(settings.get().requests.repeatCooldownMin ?? 120);
  return cooldownMin > 0 ? queue.recentlyPlayedIds(cooldownMin / 60) : new Set<string>();
}

// The same window for another source's copy of a song, which has its own id.
function requestRepeatOf() {
  return queue.requestRepeats(Number(settings.get().requests.repeatCooldownMin ?? 120) / 60);
}

// A bounded literal parser for hard-budget or failed interpretation calls.
// The resolver still verifies its title/artist against the actual catalogue.
function modelFreeMatch(text: string): Awaited<ReturnType<typeof dj.matchRequest>> {
  return { ...modelFreeRequest(text), literal: true } as Awaited<ReturnType<typeof dj.matchRequest>>;
}

// Requests accepted but not yet resolved. Their track is not in the upcoming
// queue until resolveRequestCore() pushes it, which can take the agent's whole
// timeout, so the maxPending gate counts them alongside the queued ones.
function resolvingRequestCount(): number {
  let n = 0;
  for (const entry of requests.values()) if (entry.status === 'pending') n++;
  return n;
}

type ReplacementDecision = {
  promise: Promise<boolean>;
  resolve: (cancel: boolean) => void;
};

function createReplacementDecision(entry: any): ReplacementDecision {
  let resolve!: (cancel: boolean) => void;
  const decision: ReplacementDecision = {
    promise: new Promise<boolean>(settle => { resolve = settle; }),
    resolve,
  };
  entry.replacementDecision = decision;
  return decision;
}

async function awaitReplacementDecision(entry: any): Promise<boolean> {
  const decision = entry.replacementDecision as ReplacementDecision | undefined;
  if (!decision) return false;
  const cancel = await decision.promise;
  if (entry.replacementDecision === decision) delete entry.replacementDecision;
  return cancel;
}

async function resolveRequestCore(entry: ListenerRequestEntry, signal?: AbortSignal) {
  const { requester, text } = entry;
  entry.startedAt = Date.now();
  // A call, not a property read: a cancellation lands during any await, and
  // TypeScript would narrow a repeated `entry.status` check as if it could not.
  const cancelled = () => entry.status === 'cancelled';

  if (cancelled()) return;

  // Cancelled by the listener, or the whole-request deadline has passed.
  const stopped = () => {
    throwIfRequestResolutionAborted(signal);
    return cancelled();
  };
  // One terminal state: a cancellation or the deadline wrapper may have
  // settled this entry already, and a late closure must not overwrite it.
  const resolved = ({ ack, track, queuePosition }) => {
    if (entry.status !== 'pending') return;
    entry.outcome ||= entry.refused ? 'already-queued' : track ? 'matched' : 'chat';
    entry.status = 'resolved';
    entry.ack = ack || null;
    entry.track = track || null;
    entry.queuePosition = typeof queuePosition === 'number' ? queuePosition : null;
    recordOutcome(entry);
  };
  const failed = (message) => {
    if (entry.status !== 'pending') return;
    entry.outcome ||= 'no-match';
    entry.status = 'failed';
    entry.message = message;
    recordOutcome(entry);
  };

  let ctx;
  try {
    ctx = await getFullContext();
  } catch (err) {
    queue.log('error', `getFullContext for request failed: ${err.message}`);
    ctx = {};
  }
  if (stopped()) return;

  // Roll, then post ONE event turn before any resolution path, so the agent, the
  // more-like-this shortcut and the cascade share it and no orphan event is left.
  try {
    await session.maybeRoll(ctx);
    if (stopped()) return;
    const cur = queue.current?.track || null;
    session.appendTurn({
      role: 'event', kind: 'request',
      // The pick agent reads this window for hours; an unsigned request must
      // not leave 'anon' in it as if it were a name (#1347).
      text: `${isNamedRequester(requester) ? `Listener "${requester}" requests` : 'An unnamed listener requests'}: "${text}"`
        + (cur ? ` (currently playing "${cur.title}" by ${cur.artist}${cur.id ? ` [id: ${cur.id}]` : ''})` : ''),
      // The bare text, so the echo guards can check every request still in the
      // agents' window without the line's own framing words (not public meta).
      meta: { requestText: text },
    });
  } catch (err) {
    queue.log('error', `Session update for request failed: ${err.message}`);
  }

  // 0. "more like this" is a meta-instruction about the current track, not a
  // query, so it never goes through the generic search path.
  const isMoreLikeThis = /^more\s+like\s+this[.!?]?$/i.test(text);
  if (isMoreLikeThis && !entry.verifiedCandidate) {
    entry.path = 'more-like-this';
    entry.pickSource = 'more-like-this';
    const reference = queue.current || queue.history[0];
    const refArtist = reference?.track?.artist;
    if (!refArtist) {
      return failed(`Nothing's playing yet — tell me what you're after instead.`);
    }
    // A two-hour window, not the request cooldown: the artist pick only
    // prefers tracks outside it, and the similarity fallback skips them. The
    // seed and queued tracks are always excluded.
    const recentIds = queue.recentlyPlayedIds(2);
    if (reference?.track?.id) recentIds.add(reference.track.id);
    for (const id of queue.queuedIds()) recentIds.add(id);
    // Same artist first, then real track similarity so a one-off collab credit
    // playing now doesn't dead-end the request.
    let pick = await pickMoreByArtist(refArtist, recentIds, reference?.track?.id);
    if (stopped()) return;
    if (!pick) {
      pick = await pickSimilarToTrack(reference, recentIds);
      if (stopped()) return;
      if (pick) entry.pickSource = 'more-like-this:similar';
    }
    if (!pick) {
      return failed(`Couldn't find anything close to "${reference?.track?.title || refArtist}" in the crates.`);
    }
    if (heldBackForShow(pick)) {
      entry.pick = pick;
      entry.pickSource = `${entry.pickSource}:explicit`;
      return failed(`Couldn't find anything close to "${reference?.track?.title || refArtist}" in the crates.`);
    }
    // The fallback can land on a different artist; phrase the ack from the pick.
    const sameArtist = requestArtistMatches(refArtist, pick);
    const ackLine = sameArtist ? `More from ${refArtist}, coming up.` : `More like that, coming up.`;
    // Station voice off: request still honoured and acked, no spoken intro and
    // no model call to write one.
    const generatedIntro = await generateQueuedRequestIntro({
      track: pick,
      context: ctx,
      requestedBy: requester,
      dedication: entry.dedication || null,
      recap: queue.getDjRecap(),
      recentTracks: queue.getRecentTracks(),
      recentOpeners: queue.getRecentOpeners(),
    }, text, undefined, { timeoutMs: requestIntroTimeoutMs(entry), signal });
    if (stopped()) return;
    if (generatedIntro.failure) {
      entry.introFailure = generatedIntro.failure;
      queue.log('error', 'more-like-this optional intro failed — queueing without speech');
    }
    if (generatedIntro.guard) {
      flagGuard(entry, generatedIntro.guard);
      queue.log('request-guard', `more-like-this intro echoed request text — ${generatedIntro.guard}`);
    }
    const introScript = generatedIntro.introScript;
    let introDropped = false;
    if (await awaitReplacementDecision(entry)) return;
    if (stopped()) return;
    // Adjacent to push, which inserts synchronously: nothing can interleave.
    entry.committed = true;
    const pos = await queue.push({
      track: pick, requestId: entry.id, requestedBy: requester, dedication: entry.dedication || null, intent: 'more_like_this', introScript,
      introKind: 'dj-speak',
      // Voice it as whoever wrote it: render and air happen later and would
      // otherwise re-resolve the speaker off the wall clock.
      introPersona: generatedIntro.introPersona,
      introHostSpeech: generatedIntro.introHostSpeech,
      // The rows ahead when the intro's prompt was built, not when it lands
      // (#2607, #2610).
      linkPrev: generatedIntro.linkPrev,
      linkSeen: generatedIntro.linkSeen,
      onIntroDropped: () => { introDropped = true; },
    });
    if (cancelled()) return;
    entry.pick = pick;
    if (pos === -2) {
      // Blocklist refused the pick; decline with the standard not-found copy so
      // the block doesn't leak.
      entry.pickSource = `${entry.pickSource}:blocked`;
      return failed(`Couldn't find anything close to "${reference?.track?.title || refArtist}" in the crates.`);
    }
    if (pos === -1) {
      // A concurrent request already queued this track (#619).
      const dupAck = queue.dedupAck(pick);
      entry.pickSource = `${entry.pickSource}:already-queued`;
      // Nothing queued for THIS listener, so the one-pending hold must not key
      // on a track they didn't get (stillInFlight).
      entry.refused = true;
      session.appendTurn({ role: 'dj', kind: 'request', text: dupAck, meta: { trackId: pick.id, requester } });
      return resolved({ ack: dupAck, track: { title: pick.title, artist: pick.artist }, queuePosition: null });
    }
    const airedIntro = introDropped ? null : introScript || null;
    session.appendTurn({
      role: 'dj', kind: 'request',
      text: airedIntro || ackLine,
      meta: { trackId: pick.id, requester },
    });
    entry.introScript = airedIntro;
    return resolved({
      ack: withWaitNotice(ackLine, pick.id),
      track: { title: pick.title, artist: pick.artist },
      queuePosition: queue.upcoming.length,
    });
  }

  const literal = modelFreeMatch(text);
  // A latest-release reading can contain the same release-context words that
  // the lyric/film heuristic watches (especially "from"). Once the literal
  // parser has proved the artist and recency frame, keep it on the
  // deterministic latest-release route instead of letting evidence-agent
  // output bypass release verification.
  const latestReleaseIntent = literal.sort === 'latest'
    && Boolean(literal.artist?.trim())
    && !literal.title?.trim()
    && !literal.album?.trim();
  const lyricLike = isLyricOrFilmDescription(text) && !latestReleaseIntent;
  // A framed request with a concrete, attribute-free name is still a named
  // recording even when the lyric heuristic sees four or more free-form
  // words. Without this distinction, `play qzxv impossible recording 918273`
  // was sent to the evidence agent, whose empty search could be replaced by a
  // generic vibe candidate. Explicit lyric cues retain the evidence lane.
  const framedTitleOnly = isFramedTitleOnlyRequest(text, literal);
  entry.classification = framedTitleOnly ? 'named-song-or-artist' : classifyListenerRequest(text, literal);
  entry.stages = ['classified', 'local-literal'];
  // Long lyric/prose input can contain commas or "by" and look like an
  // artist-title pair to the literal parser. It is not an identity claim: the
  // web-aware request agent must get first chance to identify it. This keeps a
  // pasted verse from bypassing lyric search and selecting a random track by a
  // parser-invented artist.
  const explicitNamedRequest = !lyricLike && Boolean(literal.title?.trim() && literal.artist?.trim());
  // The listener saying outright that the recording may not exist is a named
  // title, whatever an interpreter makes of it (request-match.ts).
  const forcedNamedTitle = isForcedNamedTitle(text, literal);
  const quotedName = Boolean(leadingQuotedName(text));

  // Conversational DJ agent. On any non-evidence failure fall through to the
  // stateless cascade below, so a request is never dropped. Agentic mode is
  // intentionally agent-first for the shipped request-matching contract;
  // deterministic-first routing belongs to a separate follow-up policy.
  const needsEvidenceIdentification = lyricLike && !framedTitleOnly;
  if (djAgent.requestMatchingEnabled()) {
    // A miss ends the request only when identifyRequestedTrack actually looked.
    // With requestWebResolve off the tool is never offered, and without this a
    // null answer on any four free-form words lost "Smells Like Teen Spirit".
    let evidenceRan = false;
    const noteEvidenceRun = () => {
      if (evidenceRan) return;
      evidenceRan = true;
      entry.stages!.push('web-evidence');
      entry.evidenceSource = settings.get().search?.provider || 'duckduckgo';
    };
    try {
      const agentRes = await djAgent.runRequest(queue, {
        requester, text,
        alexa: entry.source === 'alexa' ? {
          requestId: entry.id,
          dedication: entry.dedication,
          verifiedCandidate: entry.verifiedCandidate,
          isCancelled: cancelled,
          waitForCancellation: () => awaitReplacementDecision(entry),
        } : undefined,
        signal,
        introBudgetMs: () => requestIntroTimeoutMs(entry),
        repickBudgetMs: () => requestReadingTimeoutMs(entry),
        agentBudgetMs: () => requestAgentTimeLeftMs(entry),
        onEvidenceRun: noteEvidenceRun,
        onQueueCommit: () => { entry.committed = true; },
      });
      if (cancelled()) return;
      // A track the agent queued stays queued: the deadline only stops a run
      // that has not reached push(), so it is checked only on the way to the
      // stateless cascade below.
      if (!agentRes?.track || agentRes.refused) throwIfRequestResolutionAborted(signal);
      if (agentRes) {
        // Thread the agent's own echo-guard verdict into the durable log; the
        // other paths set it inline.
        if (agentRes.guard) flagGuard(entry, agentRes.guard);
        if (!agentRes.track) {
          // Chat escape: the agent answered in persona, nothing to queue. Only an
          // EXPLICIT kind:"chat" lands here; an omitted id falls to the cascade.
          queue.log('request', `agent chat-answered (no track)`);
          entry.path = 'chat';
          entry.pickSource = 'agent-chat';
          entry.candidateCount = agentRes.candidateCount || 0;
          entry.confidence = agentRes.confidence ?? null;
          return resolved({ ack: agentRes.ack, track: null, queuePosition: null });
        }
        if (agentRes.refused) {
          // The agent declined to queue and returned the track only so the ack and
          // log can name it: no queue position, no one-pending hold.
          queue.log('request', `agent refused (${agentRes.refused}): ${agentRes.track.title} — ${agentRes.track.artist}`);
          entry.path = 'agent';
          entry.pickSource = `agent:${agentRes.refused}`;
          entry.pick = agentRes.track;
          entry.candidateCount = agentRes.candidateCount || 1;
          entry.confidence = agentRes.confidence ?? 1;
          entry.refused = true;
          entry.outcome = agentRes.refused;
          return resolved({ ack: agentRes.ack, track: agentRes.track, queuePosition: null });
        }
        queue.log('request', `agent resolved: ${agentRes.track.title} — ${agentRes.track.artist}`);
        entry.path = 'agent';
        entry.pickSource = 'agent';
        entry.pick = agentRes.track;
        entry.candidateCount = agentRes.candidateCount || 1;
        entry.confidence = agentRes.confidence ?? 1;
        // The agent's own verdict on its pick (#2614): a stand-in it owned on
        // air is a substitution in the record too, with the artist it could
        // not meet, as on the cascade below.
        if (agentRes.standIn) {
          entry.outcome = 'substituted';
          const askedArtist = literal.artist || agentRes.askedArtist;
          if (askedArtist && !requestArtistMatches(askedArtist, agentRes.track)) {
            entry.artistMiss = askedArtist;
            entry.missedArtist = cleanMissedArtist(askedArtist);
          }
        }
        entry.introScript = agentRes.introScript || null;
        return resolved({
          ack: withWaitNotice(agentRes.ack, agentRes.track.id),
          track: agentRes.track,
          queuePosition: queue.upcoming.length,
        });
      }
    } catch (err) {
      if (needsEvidenceIdentification && evidenceRan && err instanceof RequestIdentificationMiss) {
        entry.path = 'agent';
        entry.pickSource = 'agent:evidence-miss';
        entry.outcome = 'no-match';
        return failed(EVIDENCE_MISS_REFUSAL);
      }
      if (needsEvidenceIdentification && isWebSearchProviderError(err)) {
        noteEvidenceRun();
        entry.path = 'agent';
        entry.pickSource = 'agent:provider-error';
        entry.outcome = 'provider-error';
        entry.provider = err.provider;
        entry.providerFailure = err.reason;
        return failed('The configured search provider could not resolve that request. Try again shortly.');
      }
      // A miss on a name the listener asked for (#2552) is no failure: the
      // cascade below holds it to that name or takes the honest alternative.
      if (err instanceof RequestIdentificationMiss) {
        queue.log('request', `agent found no match (${err.message}) — the direct lane answers`);
      } else {
        // Provider, tool, timeout, and malformed-response failures retain the
        // stateless cascade. They are infrastructure failures, not evidence
        // misses, and should not be hidden behind a no-match response.
        queue.log('error', `DJ agent request failed — using stateless fallback: ${err.message}`);
      }
    }
  }

  // 1. LLM matches intent; the current track lets vibe queries be read against
  // what is on air. Gated before generation: past the hard token cap with
  // requests not exempt, the model is not called at all.
  const currentTrack = queue.current?.track || null;
  let matched = literal;
  // Set once the interpreter has answered, and true if it read a name.
  let interpreterAnswered = false;
  let modelNamed = false;
  let modelReadGenre = false;
  // Search terms and nothing else: no title, artist, album or attribute.
  let modelReadTermsOnly = false;
  let readingBehind: typeof matched | null = null;
  if (budget.requestsAllowed() && !latestReleaseIntent) {
    try {
      // The race is what keeps the catalogue its reserve, since a provider can
      // ignore its signal, and withDeadline's error never reads as a reason to
      // fail over.
      const interpretationMs = requestReadingTimeoutMs(entry);
      if (interpretationMs <= 0) throw new Error('no time left to interpret the request');
      const interpreted = await withDeadline(interpretationMs, 'request interpretation', deadlineSignal =>
        dj.matchRequest(text, { listenerName: requester, nowPlaying: currentTrack },
          signal ? AbortSignal.any([signal, deadlineSignal!]) : deadlineSignal));
      if (stopped()) return;
      const reading = repairRequestMatch(interpreted, text);
      interpreterAnswered = true;
      // What the model itself read. A title repair took from the literal pair is
      // the parse speaking unless a search term beside the artist says so too,
      // a term with no artist can be a vibe echoed back, and a title that is the
      // reading's own genre or mood ("rock" read as both) is that attribute.
      const readTitle = interpreted.title?.trim()
        && ![interpreted.genre, interpreted.mood].some(value => value && requestName(value) === requestName(interpreted.title));
      modelNamed = Boolean(readTitle
        || (reading.artist?.trim() && (!reading.title || nameSearchTerms(interpreted).length)));
      modelReadGenre = Boolean(interpreted.genre);
      modelReadTermsOnly = Boolean(nameSearchTerms(interpreted).length) && ![interpreted.title, interpreted.artist,
        interpreted.album, interpreted.mood, interpreted.genre, interpreted.language].some(value => value?.trim());
      // A comma, dash or "by" is a parse for the catalogue to try, so a reading
      // with no name takes the request off it. Behind one, the listener's own
      // wording goes first, since a track those words prove outranks a model's
      // rewrite of them. If it misses, the reading goes next, and "by" keeps its
      // credit there, or a title-only reading could claim a match on another act.
      const pinned = modelNamed && explicitNamedRequest ? pinExplicitRequestMatch(interpreted, text) : null;
      matched = (pinned || reading) as typeof matched;
      if (pinned || (modelNamed && literal.releaseContext)) {
        readingBehind = { ...reading, artist: reading.artist || (literal.reversible ? null : literal.artist), releaseContext: undefined } as typeof matched;
      }
    } catch (err) {
      entry.interpretationFallback = true;
      queue.log('error', `request interpretation failed: ${err.message} — trying library search`);
    }
  }
  // A quoted word is the title whatever a model makes of it. `modelFreeRequest`
  // marks a one-word literal as `literal` so legacy artist-only handling can
  // consider it an artist; here the title identity stays intact instead.
  if (quotedName && !literal.artist) matched = { ...matched, literal: false, titleOnly: true };
  matched = normalizeRequestMatch(matched, { moods: settings.moodVocab() });
  if (literal.releaseContext && literal.title?.trim() && (modelNamed || !interpreterAnswered)) {
    // Preserve the complete literal wording. The resolver will try the whole
    // title first, then the bounded title-plus-release-context hypothesis.
    matched = {
      ...matched,
      kind: 'track', title: literal.title, artist: literal.artist || null,
      album: null, releaseContext: literal.releaseContext, scope: 'song',
      literal: false, titleOnly: true,
      unsupported: literal.unsupported || [],
    };
  }
  if (forcedNamedTitle && literal.title?.trim()) {
    // Preserve the listener's literal title and do not let an interpreter
    // invent an artist that would widen the lookup.
    matched = {
      ...matched, kind: 'track', title: literal.title, artist: null, album: null,
      scope: 'song', literal: false, titleOnly: true,
    };
  }
  if (readingBehind && !(['title', 'artist', 'album'] as const).some(key => requestName(readingBehind![key]) !== requestName(matched[key]))) readingBehind = null;
  const unsupported = directRequestUnsupported(text, matched);
  // Labels naming no condition ("dedication") were dropped above; keep them
  // visible to the operator.
  const ignoredUnsupported = matched.kind === 'chat' ? [] : classifyUnsupportedLabels(matched.unsupported).ignored;
  if (ignoredUnsupported.length) {
    entry.ignoredUnsupported = ignoredUnsupported;
    queue.log('request', `matcher's unsupported label(s) name no refusable condition, ignored: ${ignoredUnsupported.join(', ')}`);
  }
  if (unsupported.length) {
    entry.path = 'cascade';
    entry.pickSource = 'unsupported';
    entry.outcome = 'unsupported';
    entry.unsupported = unsupported;
    return failed(UNSUPPORTED_REFUSAL);
  }
  queue.log('intent', `"${text}" → ${matched.intent || '(no intent)'}`, {
    mood: matched.mood,
    scope: matched.scope,
    sort: matched.sort,
    artist: matched.artist,
    language: matched.language,
    searchTerms: matched.search_terms,
  });

  // Conversational message: conversational answer, nothing queued.
  if ((matched as any).kind === 'chat') {
    queue.log('request', `cascade chat-answered (no track)`);
    entry.path = 'chat';
    entry.pickSource = 'chat';
    const screened = screenAck(matched.ack, text, 'Heard you loud and clear.');
    if (screened.guard) {
      flagGuard(entry, screened.guard);
      queue.log('request-guard', `cascade chat ack echoed request text — replaced`);
    }
    session.appendTurn({ role: 'dj', kind: 'request', text: screened.ack, meta: { requester } });
    return resolved({ ack: screened.ack, track: null, queuePosition: null });
  }

  // Matcher breakdown for the debug record; only the stateless cascade gets here.
  entry.path = 'cascade';
  const recordReading = () => {
    entry.intent = matched.intent || null;
    entry.mood = matched.mood || null;
    entry.scope = matched.scope || null;
    entry.sort = matched.sort || null;
    entry.artist = matched.artist || null;
    entry.title = matched.title || null;
    entry.album = matched.album || null;
    entry.genre = matched.genre || null;
    entry.language = matched.language || null;
    entry.searchTerms = matched.search_terms || null;
  };
  recordReading();

  // Preserve upstream stand-in spacing after the resolver applies identity,
  // hard constraints and cooldowns. Named matches remain exempt, and the
  // resolver says which search terms are names.
  const named = () => matched.similarTo
    ? [matched.similarTo.raw]
    : matched.literal ? [] : [
      matched.artist,
      matched.title,
      ...nameSearchTerms(matched),
    ];
  const searches: Array<{ term: string; hits: any[] }> = [];
  const varietyWindow = settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW;
  if (matched.language) {
    // Language-constrained requests use the local language projection. Older
    // databases without that optional migration return an empty pool and keep
    // the pre-existing no-match behaviour.
    try { await library.load(); } catch { /* the resolver reports no rows */ }
  }
  const decorateLanguages = (songs: any[]) => {
    const tags = library.languagesByIds(songs.map(song => String(song?.id || '')).filter(Boolean));
    return songs.map(song => {
      const tag = tags.get(String(song?.id || ''));
      return tag ? { ...song, language: tag.language || undefined, languages: tag.languages } : song;
    });
  };
  const requestSongs = (songs: any[]) => songs.map(song => ({
    ...song,
    title: song.title ?? undefined,
    artist: song.artist ?? undefined,
    album: song.album ?? undefined,
    year: song.year ?? undefined,
    genre: song.genre ?? undefined,
    language: song.language ?? undefined,
    languages: Array.isArray(song.languages) ? song.languages : undefined,
  }));
  // A miss ends the request only on a reading, a quote or that cue. The literal
  // parse alone keeps the honest alternative, and so do words asking for a kind
  // of music, whatever name a model took from them.
  const heldToName = (modelNamed && !asksForKindOfMusic(text)) || quotedName || forcedNamedTitle;
  const resolveReading = (exactOnly = heldToName) => resolveDirectRequest(matched, {
    text,
    catalog: {
      ...subsonic,
      searchPage: async (term, options) => {
        const page = await subsonic.searchPage(term, options);
        const songs = decorateLanguages(page.songs);
        searches.push({ term, hits: songs });
        return { ...page, songs };
      },
      getAlbum: async id => decorateLanguages(await subsonic.getAlbum(id)),
      getTopSongs: async (name, options) => decorateLanguages(await subsonic.getTopSongs(name, options)),
      getSongsByGenreSampled: async (genre, options) => decorateLanguages(await subsonic.getSongsByGenreSampled(genre, options)),
      fuzzySearch: async (term, options = {}) => {
        await library.load();
        throwIfRequestResolutionAborted(options.signal);
        // Keep the database walk local and bounded. The near-title lookup
        // scores only the titles its prefilter cannot rule out, a slice at a
        // time with the event loop between slices, and candidate
        // ranking remains in request-match; this only avoids handing the
        // resolver the entire library and excludes blocked rows at the source.
        return (await nearTitleMatchesInSlices(term, library.trackTitles(), { signal: options.signal }))
          .slice(0, 250)
          .filter(({ row }) => !library.isBlockedId(row.id))
          .slice(0, 100)
          .map(({ row }) => {
            const track = library.get(row.id);
            return {
              id: row.id,
              title: row.title ?? undefined,
              artist: row.artist ?? undefined,
              genres: track?.genres ?? [],
              genre: track?.genre ?? undefined,
              moods: track?.moods ?? [],
            };
          });
      },
    },
    choose: (pool, { ranked = false } = {}) => {
      const isStandIn = matchedRequestStandIn(named(), {
        requestText: text, lookups: matchedRequestLookups(searches, text), onAir: currentTrack,
      });
      const draw = ranked ? drawRankedRequestCandidate : drawRequestCandidate;
      const drawn = draw(pool, queue.neighbourArtistRoots(varietyWindow), isStandIn);
      if (drawn.withheld) {
        flagGuard(entry, 'artist-spaced');
        queue.log('request-guard', `stand-in by recently-played artist "${drawn.withheld.artist}" set aside — drew "${drawn.pick?.title}" by ${drawn.pick?.artist} instead (${drawn.skipped} recent stand-in(s) passed over, spacing window ${varietyWindow} slots)`);
      } else if (drawn.starved) {
        queue.log('request-guard', `stand-in by recently-played artist "${drawn.pick?.artist}" allowed — every candidate in its pool was one (spacing window ${varietyWindow} slots)`);
      }
      return drawn.pick;
    },
    recentIds: requestCooldownIds(),
    queuedIds: queue.queuedIds(),
    currentId: queue.current?.track?.id,
    repeatOf: requestRepeatOf(),
    exactOnly,
    signal,
    heldBack,
    moodSongs: async mood => { await library.load(); return library.songsByMood(mood); },
    languageSongs: async language => {
      await library.load();
      return requestSongs(library.songsByLanguage(canonicalLanguage(language) || language));
    },
    fallbackSongs: async () => {
      let moodSongs: any[] = [];
      if (ctx.dominantMood) {
        try { await library.load(); moodSongs = library.songsByMood(ctx.dominantMood); }
        catch (err) { queue.log('error', `request mood fallback failed: ${err.message}`); }
      }
      try {
        const starred = await subsonic.getStarred();
        await likes.load();
        return [...moodSongs, ...likes.operatorStarred(starred, settings.get().likes)];
      } catch (err) {
        queue.log('error', `request starred fallback failed: ${err.message}`);
        return moodSongs;
      }
    },
    ...(currentTrack?.id && ON_AIR_REFERENCE.test(text)
      ? { similarSongs: () => subsonic.getSimilarSongs(currentTrack.id, { count: 20 }) } : {}),
    ...(matched.similarTo
      ? {
        similarSeedSongs: async (seedId: string) => {
          await library.load();
          const excluded = new Set([...queue.queuedIds(), ...requestCooldownIds(), seedId]);
          const merged: any[] = [];
          const seen = new Set<string>();
          const add = (songs: any[], fallbackSimilarity: number) => {
            for (const [index, song] of (songs || []).entries()) {
              if (!song?.id || excluded.has(song.id) || seen.has(song.id)) continue;
              seen.add(song.id);
              merged.push({ ...song, _similarity: typeof song._similarity === 'number'
                ? song._similarity : Math.max(0, fallbackSimilarity - index / 100) });
            }
          };
          try { add(library.tracksLikeThisAudio(seedId, 60, { excludeIds: excluded }), 0.92); } catch (err) {
            queue.log('error', `named similarity audio lookup failed: ${err.message}`);
          }
          try {
            if (await subsonic.supportsSonicSimilarity()) {
              add(await subsonic.getSonicSimilarTracks(seedId, { count: 40 }), 0.78);
            }
          } catch (err) { queue.log('error', `named similarity sonic lookup failed: ${err.message}`); }
          try { add(await subsonic.getSimilarSongs(seedId, { count: 40 }), 0.62); } catch (err) {
            queue.log('error', `named similarity catalogue lookup failed: ${err.message}`);
          }
          // Metadata is a bounded last resort when the seed has no available
          // vector or Navidrome similarity extension. It never outranks a
          // real similarity source.
          if (!merged.length) {
            const seed = library.get(seedId);
            if (seed) {
              const seedGenres = new Set((seed.genres || []).map((value: string) => requestName(value)));
              const seedMoods = new Set((seed.moods || []).map((value: string) => requestName(value)));
              add(library.candidateFilterTracks()
                .filter(row => !excluded.has(row.id))
                .filter(row => row.genres.some(value => seedGenres.has(requestName(value)))
                  || row.moods.some(value => seedMoods.has(requestName(value)))
                  || (() => {
                    const candidate = library.get(row.id);
                    return !!(seed.bpm && candidate?.bpm && Math.abs(seed.bpm - candidate.bpm) <= 12);
                  })()), 0.35);
            }
          }
          return merged;
        },
      }
      : {}),
    latestRelease: (artist, kind, latestSignal) => lookupLatestRelease(artist, kind, latestSignal),
  });
  // With no reading the listener's whole words are still an exact title and
  // artist, whatever attribute or comparison the literal parse found in them:
  // "play Rock" with the interpreter down is the track called Rock, and refused
  // if that is on cooldown.
  const exactName = literal.bareName && !interpreterAnswered ? await resolveExactName(literal.bareName, {
    catalog: subsonic,
    recentIds: requestCooldownIds(),
    queuedIds: queue.queuedIds(),
    currentId: queue.current?.track?.id,
    repeatOf: requestRepeatOf(),
    signal,
    heldBack,
  }) : null;
  if (stopped()) return;
  // The wording ahead of a reading only ever tries for an exact track: its
  // alternative would answer before the reading had its turn.
  let selection = exactName?.track ? exactName : await resolveReading(heldToName || !!readingBehind);
  if (!selection.track && readingBehind) {
    matched = normalizeRequestMatch(readingBehind, { moods: settings.moodVocab() });
    recordReading();
    selection = await resolveReading();
  }
  // A genre no model confirmed is no reason to refuse, so a library that can't
  // meet it takes the honest alternative. With no model nothing vouches for the
  // rest of the words either, so what they find is labelled one. A language
  // stays hard.
  if (!selection.track && !modelReadGenre
    && selection.required?.includes('genre') && !selection.required.includes('language')) {
    matched = { ...matched, genre: null };
    recordReading();
    selection = await resolveReading();
    if (!interpreterAnswered && selection.outcome === 'matched') selection = { ...selection, outcome: 'substituted' };
  }
  // "by" keeps its credit behind a reading of search terms alone too, as it
  // does behind a title-only one: "Vertigo by Queen" read as ["Vertigo",
  // "Queen"] finds U2's "Vertigo", which is an alternative, never a match. The
  // same track goes out; only its label changes. The recording their words name
  // is one under a joint credit too.
  if (selection.outcome === 'matched' && selection.track && modelReadTermsOnly
    && explicitNamedRequest && !literal.reversible && !carriesListenerCredit(literal.artist!, selection.track)
    && !requestedRecording(text)?.isExact(selection.track)) {
    selection = { ...selection, outcome: 'substituted' };
  }
  if (stopped()) return;
  if (exactName && selection !== exactName) selection.errors.unshift(...exactName.errors);
  const pick = selection.track;
  const pickSource = selection.source;
  entry.stages.push('local-candidate-ranking');
  entry.candidateCount = new Set([
    ...searches.flatMap(search => search.hits.map(hit => hit?.id).filter(Boolean)),
    ...(selection.alternatives || []).map(candidate => candidate.id),
    ...(selection.track?.id ? [selection.track.id] : []),
  ]).size;
  entry.confidence = selection.confidence ?? (selection.track ? 1 : null);
  entry.outcome = selection.outcome;
  entry.lookupErrors = selection.errors;
  entry.unmetPreferences = selection.unmetPreferences || [];
  entry.releaseResolution = selection.releaseResolution;
  for (const error of selection.errors) queue.log('error', `request lookup ${error}`);
  if (!pick) {
    entry.pickSource = pickSource;
    if (selection.outcome === 'unsupported') {
      entry.unsupported = selection.unsupported || [];
      return failed(UNSUPPORTED_REFUSAL);
    }
    if (selection.required?.length) {
      return failed('Could not verify a track meeting the requested language or genre requirements. Try simplifying the request.');
    }
    if (selection.releaseResolution?.mode === 'unavailable') {
      const artist = matched.artist || 'that artist';
      const release = selection.releaseResolution.kind === 'album' ? 'album' : 'single';
      if (selection.releaseResolution.reason === 'not-in-library') {
        return failed(`The latest official ${release} by ${artist} isn't in this station.`);
      }
      return failed(`I couldn't verify the latest official ${release} by ${artist}. Try naming an album or song.`);
    }
    if (selection.alternatives?.length) {
      const choices = selection.alternatives
        .map(candidate => `"${candidate.title}" by ${candidate.artist}`)
        .join('; ');
      return failed(`I found a few close matches: ${choices}. Please request the title and artist again.`);
    }
    return failed(sorryNoMatch(requester));
  }
  if (!verifiedCandidateMatches(pick, entry.verifiedCandidate)) {
    entry.outcome = 'no-match';
    entry.pickSource = `${pickSource}:verified-candidate-mismatch`;
    return failed(sorryNoMatch(requester));
  }
  // A search in the listener's own spelling answers in the library's ("Tupac"
  // finds 2Pac). That may be the same act, so the intro is not told it is not.
  const requestedArtist = matched.artist || (
    matched.similarTo && !matched.similarTo.releaseContext
      ? matched.similarTo.artist || matched.similarTo.title
      : null
  );
  if (selection.outcome === 'substituted' && requestedArtist && !requestArtistMatches(requestedArtist, pick)
    && !matchedRequestLookups(searches, text).some(credit => requestArtistMatches(credit, pick))) {
    entry.artistMiss = requestedArtist;
    entry.missedArtist = cleanMissedArtist(requestedArtist);
  }
  if (isRefusedOutcome(selection.outcome)) {
    entry.pick = pick;
    entry.pickSource = `${pickSource}:${selection.outcome}`;
    entry.refused = true;
    const ack = selection.outcome === 'cooldown' ? queue.cooldownAck(pick, pick.title || '') : queue.dedupAck(pick);
    session.appendTurn({ role: 'dj', kind: 'request', text: ack, meta: { trackId: pick.id, requester } });
    return resolved({ ack, track: { title: pick.title, artist: pick.artist }, queuePosition: null });
  }
  if (heldBackForShow(pick)) {
    entry.pick = pick;
    entry.outcome = 'no-match';
    entry.pickSource = `${pickSource}:explicit`;
    return failed(sorryNoMatch(requester));
  }
  queue.log('request', `resolved via ${pickSource} (${selection.outcome}): ${pick.title} — ${pick.artist}`);
  // Substitutions need honest fixed copy. A real match keeps the screened
  // persona-language acknowledgement; optional preference misses stay private.
  let ack = `Couldn't match that request exactly — here's an alternative from the library.`;
  if (selection.outcome === 'matched') {
    const screened = screenAck(matched.ack, text, 'Found a match — your track is on the way.');
    if (screened.guard) flagGuard(entry, screened.guard);
    ack = screened.ack;
  }
  if (selection.releaseResolution?.mode === 'local-fallback') {
    const artist = pick.artist || matched.artist || 'that artist';
    const unavailable = selection.releaseResolution.reason === 'not-in-library';
    ack = latestReleaseFallbackAck(selection.releaseResolution.kind, artist, unavailable);
  }

  // 3. DJ intro. On a miss, flag it (and pass the cleaned name, when one
  // survived) so the intro owns the substitution. Station voice off means no
  // intro and no model call; the ack still reaches the listener.
  const generatedIntro = await generateQueuedRequestIntro({
    track: pick,
    context: ctx,
    requestedBy: requester,
    dedication: entry.dedication || null,
    artistMiss: !!entry.artistMiss,
    missedArtist: entry.missedArtist ?? null,
    requestSubstitution: selection.outcome === 'substituted',
    recap: queue.getDjRecap(),
    recentTracks: queue.getRecentTracks(),
    recentOpeners: queue.getRecentOpeners(),
  }, text, undefined, { timeoutMs: requestIntroTimeoutMs(entry), signal });
  // Once a concrete track has been selected, the optional intro must not be
  // allowed to turn a successful request into a timeout. The intro helper has
  // its own bounded budget; queue admission below is the terminal handoff.
  if (cancelled()) return;
  if (generatedIntro.failure) {
    entry.introFailure = generatedIntro.failure;
    queue.log('error', 'request optional intro failed — queueing without speech');
  }
  if (generatedIntro.guard) {
    flagGuard(entry, generatedIntro.guard);
    queue.log('request-guard', `intro echoed request text — ${generatedIntro.guard}`);
  }
  const introScript = generatedIntro.introScript;

  // 4. Enqueue. push() dedups a track a concurrent request already queued (#619).
  let introDropped = false;
  if (await awaitReplacementDecision(entry)) return;
  // The last deadline check, adjacent to push, which inserts synchronously:
  // nothing can interleave, and from here the request is never a timeout.
  if (stopped()) return;
  entry.committed = true;
  const pos = await queue.push({
    track: pick,
    requestId: entry.id,
    requestedBy: requester,
    dedication: entry.dedication || null,
    intent: matched.intent,
    introScript,
    introKind: 'dj-speak',
    introPersona: generatedIntro.introPersona,
    introHostSpeech: generatedIntro.introHostSpeech,
    // The rows ahead when the intro's prompt was built, not when it lands
    // (#2607, #2610).
    linkPrev: generatedIntro.linkPrev,
    linkSeen: generatedIntro.linkSeen,
    onIntroDropped: () => { introDropped = true; },
  });
  if (cancelled()) return;
  entry.pick = pick;
  if (pos === -2) {
    // Blocklist refused the pick; standard not-found copy so it doesn't leak.
    entry.outcome = 'no-match';
    entry.pickSource = `${pickSource}:blocked`;
    return failed(sorryNoMatch(requester));
  }
  if (pos === -1) {
    const dupAck = queue.dedupAck(pick);
    entry.outcome = 'already-queued';
    entry.pickSource = `${pickSource}:already-queued`;
    entry.refused = true;
    session.appendTurn({ role: 'dj', kind: 'request', text: dupAck, meta: { trackId: pick.id, requester } });
    return resolved({ ack: dupAck, track: { title: pick.title, artist: pick.artist }, queuePosition: null });
  }
  const airedIntro = introDropped ? null : introScript || null;
  session.appendTurn({
    role: 'dj', kind: 'request',
    text: airedIntro || ack || `Queued "${pick.title}".`,
    meta: { trackId: pick.id, requester },
  });

  entry.pickSource = pickSource;
  entry.introScript = airedIntro;
  return resolved({
    ack: withWaitNotice(ack, pick.id),
    track: { title: pick.title, artist: pick.artist },
    queuePosition: queue.upcoming.length,
  });
}

// Every accepted request reaches a terminal state: resolveRequestCore's own
// closures, a cancellation, or this wrapper when the whole-request budget
// (requestResolutionTimeoutMs) runs out. A stalled provider must never leave
// a receipt pending forever. A request already handed to queue.push() is past
// the deadline's reach: the track is queued, so its resolution is awaited and
// recorded as it is, never as a timeout.
// Exported as the test seam that drives one entry through this deadline
// (scripts/direct-request-route.test.ts); admission is the only caller.
export async function resolveListenerRequest(entry: ListenerRequestEntry): Promise<void> {
  const deadline = new AbortController();
  const core = resolveRequestCore(entry, deadline.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'expired'>(resolve => {
    timer = setTimeout(() => resolve('expired'), requestResolutionTimeoutMs());
  });
  try {
    const first = await Promise.race([core.then(() => 'settled' as const), expired]);
    if (first === 'settled') return;
    if (entry.committed) { await core; return; }
    deadline.abort(new Error('request resolution deadline'));
    // A run that ignores the signal settles later; its closures see the
    // entry is no longer pending and record nothing.
    core.catch(() => {});
    if (entry.status !== 'pending') return;
    entry.outcome = 'timeout';
    entry.status = 'failed';
    entry.message = 'The request took too long to resolve — try naming the title and artist.';
    queue.log('error', `Request resolution timed out after ${Math.round(requestResolutionTimeoutMs() / 1000)} s`);
    recordOutcome(entry);
  } finally {
    clearTimeout(timer);
  }
}

export type ListenerRequestSubmission = {
  accepted: true;
  requestId: string;
  status: 'pending';
  completion: Promise<ListenerRequestStatus>;
} | {
  accepted: false;
  statusCode: number;
  message?: string;
  error?: string;
  retryAfter?: number;
};

interface ListenerRequestInput {
  text: string;
  name: string;
  ip: string;
  source: ListenerRequestSource;
  alexaIdentity?: string;
  verifiedCandidate?: AlexaVerifiedCandidate;
  dedication?: RequestDedication;
}

export async function submitListenerRequest(input: ListenerRequestInput): Promise<ListenerRequestSubmission> {
  if (input.source === 'alexa') {
    const closed = alexaAdmissionClosed();
    if (closed) return closed;
  }
  return input.source === 'alexa' && input.alexaIdentity
    ? withAlexaRequestLock(input.alexaIdentity, () => admitListenerRequest(input))
    : admitListenerRequest(input);
}

async function admitListenerRequest(input: ListenerRequestInput, replacementId?: string): Promise<ListenerRequestSubmission> {
  const parsed = listenerRequestSchema.safeParse({ text: input.text, name: input.name });
  if (!parsed.success) return { accepted: false, statusCode: 400, error: parsed.error.issues[0]?.message || 'Invalid request' };
  const stripped = stripScriptedOpener(sanitizeRequestText(parsed.data.text));
  if (!stripped.text) {
    return {
      accepted: false,
      statusCode: 400,
      error: stripped.injection
        ? "Couldn't read a song request in that — try just the artist, title, or a vibe."
        : 'Empty request',
    };
  }
  const literalRequest = modelFreeRequest(stripped.text);
  if (literalRequest.sort === 'latest' && !literalRequest.artist && !literalRequest.title && !literalRequest.album) {
    return { accepted: false, statusCode: 400, message: 'Which artist should I look up?' };
  }
  let dedication: RequestDedication | null = null;
  if (input.dedication) {
    const dedicationParsed = listenerDedicationSchema.safeParse(input.dedication);
    if (!dedicationParsed.success) return { accepted: false, statusCode: 400, error: dedicationParsed.error.issues[0]?.message || 'Invalid dedication' };
    dedication = dedicationParsed.data;
  }
  const cfg = (settings.get() as any)?.requests || {};
  // The same closure POST /request answers with: the env switch, the station
  // switch, or a show on air that closes requests (util/requests-open.ts).
  const closure = requestsClosureNow();
  if (!closure.open) return { accepted: false, statusCode: 503, message: closure.message };
  await listeners.refresh();
  if (!listeners.djCallsAllowed()) {
    return { accepted: false, statusCode: 503, message: requestsPausedMessage() };
  }
  const reservedNames = ['dj', 'admin', 'host', 'mod', 'moderator', (settings.get() as any)?.station || ''];
  const requester = cleanRequesterName(input.name, reservedNames);
  pruneRequests();
  if (replacementId) {
    const phase = getListenerRequestStatus(replacementId).phase;
    if (phase !== 'pending' && phase !== 'queued') {
      return { accepted: false, statusCode: 429, message: 'Your previous request is already playing or has finished.' };
    }
  }
  const gate = checkRateLimit(input.ip, { allowReplacement: !!replacementId });
  if (!gate.ok) return { accepted: false, statusCode: 429, message: `Easy there — try again in ${gate.retryAfter}s.`, retryAfter: gate.retryAfter };
  const globalGate = checkGlobalRateLimit();
  if (!globalGate.ok) return { accepted: false, statusCode: 429, message: 'The request line is busy — try again in a few minutes.', retryAfter: globalGate.retryAfter };
  const retryAfter = Number(cfg.cooldownSec) > 0 ? Number(cfg.cooldownSec) : 60;
  const previous = lastByIp.get(input.ip);
  if (cfg.onePendingPerIp !== false && previous && previous.id !== replacementId && stillInFlight(previous, queue.queuedIds())) {
    return { accepted: false, statusCode: 429, message: 'Your last request is still queued — it airs first.', retryAfter };
  }
  let pending = queue.pendingListenerRequests() + resolvingRequestCount();
  if (replacementId) {
    if (requests.get(replacementId)?.status === 'pending') pending--;
    if (queue.upcoming.some(item => item.requestId === replacementId && item.requestedBy && !item.operator)) pending--;
  }
  if (pending >= (Number(cfg.maxPending) || 6)) {
    return { accepted: false, statusCode: 429, message: "The request queue's full — try again in a few minutes.", retryAfter };
  }
  const id = randomUUID();
  const entry: any = {
    id,
    status: 'pending',
    requester,
    text: stripped.text,
    rawText: sanitizeRequestText(parsed.data.text),
    injection: stripped.injection,
    source: input.source,
    clientKey: input.ip,
    alexaIdentity: input.alexaIdentity,
    verifiedCandidate: input.verifiedCandidate,
    dedication,
    ack: null,
    track: null,
    queuePosition: null,
    message: null,
    createdAt: Date.now(),
  };
  requests.set(id, entry);
  if (input.source === 'alexa') {
    const releaseBudget = reserveRequestBudget(input.ip);
    try {
      await requestLedger.createPending({
        id,
        createdAt: entry.createdAt,
        source: 'alexa',
        requester,
        text: stripped.text,
        alexaIdentity: replacementId ? undefined : input.alexaIdentity,
        dedication,
      });
      if (replacementId && input.alexaIdentity) {
        const cancelled = await cancelRequestById(replacementId, { id, identity: input.alexaIdentity });
        if (cancelled?.outcome === 'replacement-ledger-error') {
          return { accepted: false, statusCode: 500, message: cancelled.message || 'The replacement could not be safely recorded.' };
        }
        if (cancelled?.phase !== 'cancelled') {
          requests.delete(id);
          await requestLedger.discardUnclaimedPending(id);
          return { accepted: false, statusCode: 429, message: 'Your previous request could not be replaced because it has reached the player.' };
        }
      }
    } catch (error) {
      requests.delete(id);
      if (replacementId && requestLedger.get(id)) await requestLedger.discardUnclaimedPending(id).catch(cleanupError =>
        queue.log('error', `request ledger cleanup failed: ${String(cleanupError)}`));
      queue.log('error', `request ledger create failed: ${error instanceof Error ? error.message : String(error)}`);
      return { accepted: false, statusCode: 500, message: 'Unable to record the request right now.' };
    } finally {
      releaseBudget();
    }
  }
  lastByIp.set(input.ip, entry);
  commitRateLimit(input.ip);
  commitGlobalRateLimit();
  queue.log('request', `${requester}: "${stripped.text}" (id ${id.slice(0, 8)})${input.source === 'alexa' ? ' [Alexa]' : ''}`);
  webhooks.notify('request.received', { requestedBy: requester, text: stripped.text, source: input.source });
  const completion = Promise.resolve().then(async () => {
    await resolveListenerRequest(entry);
    return getListenerRequestStatus(id);
  }).catch(error => {
    if (entry.status === 'cancelled') return getListenerRequestStatus(id);
    entry.status = 'failed';
    entry.outcome = 'error';
    entry.message = 'Something went wrong in the booth — try again.';
    queue.log('error', `request resolution crashed: ${error instanceof Error ? error.message : String(error)}`);
    recordOutcome(entry);
    return getListenerRequestStatus(id);
  });
  return { accepted: true, requestId: id, status: 'pending', completion };
}

export async function saveAlexaRequestReminder(identity: string, id: string, reminder: RequestReminder): Promise<ListenerRequestStatus | null> {
  const record = requestLedger.get(id);
  if (!record || record.source !== 'alexa' || record.alexaIdentity !== identity) return null;
  const before = getListenerRequestStatus(id);
  if (before.phase !== 'queued' || before.reminder) return null;
  const updated = await requestLedger.setReminder(id, reminder);
  if (!updated) return null;
  const entry = requests.get(id);
  if (entry) entry.reminder = reminder;
  const after = getListenerRequestStatus(id);
  if (after.phase !== 'queued') {
    await requestLedger.clearReminder(id);
    if (entry) entry.reminder = null;
    return null;
  }
  return after;
}

export async function clearAlexaRequestReminder(identity: string, id: string): Promise<boolean> {
  const record = requestLedger.get(id);
  if (!record || record.source !== 'alexa' || record.alexaIdentity !== identity || !record.reminder) return false;
  const updated = await requestLedger.clearReminder(id);
  const entry = requests.get(id);
  if (entry) entry.reminder = null;
  return !!updated;
}

export async function saveAlexaReminderConsent(identity: string, id: string, consent: RequestReminderConsent): Promise<boolean> {
  const record = requestLedger.get(id);
  if (!record || record.source !== 'alexa' || record.alexaIdentity !== identity) return false;
  return !!(await requestLedger.setReminderConsent(id, consent));
}

export async function getAlexaReminderConsent(identity: string, permissionToken: string) {
  return requestLedger.findReminderConsent(identity, permissionToken);
}

export async function clearAlexaReminderConsent(identity: string, id: string): Promise<boolean> {
  const record = requestLedger.get(id);
  if (!record || record.source !== 'alexa' || record.alexaIdentity !== identity) return false;
  return !!(await requestLedger.clearReminderConsent(id));
}

async function cancelRequestById(id: string, replacement?: { id: string; identity: string }): Promise<ListenerRequestStatus | null> {
  const entry = requests.get(id);
  const current = getListenerRequestStatus(id);
  if (current.status === 'unknown' || !['pending', 'queued'].includes(current.phase || '')) return current;
  const pendingReplacement = replacement && current.phase === 'pending' && entry
    ? createReplacementDecision(entry)
    : null;
  if (replacement) {
    try {
      await requestLedger.beginReplacementRecovery(id, replacement.id, replacement.identity);
    } catch (error) {
      queue.log('error', `replacement recovery journal could not be written: ${String(error)}`);
      if (pendingReplacement) {
        if (entry?.replacementDecision === pendingReplacement) delete entry.replacementDecision;
        pendingReplacement.resolve(false);
      }
      requests.delete(replacement.id);
      await requestLedger.discardUnclaimedPending(replacement.id)
        .catch(cleanupError => queue.log('error', `staged replacement cleanup failed: ${String(cleanupError)}`));
      return {
        ...current,
        outcome: 'replacement-ledger-error',
        message: current.phase === 'pending'
          ? 'The replacement could not be safely recorded; your previous request is still pending.'
          : 'The replacement could not be safely recorded; your previous request is still queued.',
      };
    }
  }
  if (pendingReplacement) {
    const latest = getListenerRequestStatus(id);
    if (latest.phase !== 'pending' || entry.status !== 'pending') {
      if (entry.replacementDecision === pendingReplacement) delete entry.replacementDecision;
      pendingReplacement.resolve(false);
      await requestLedger.abortReplacementRecovery(id, replacement!.id)
        .catch(error => queue.log('error', `replacement recovery journal cleanup failed: ${String(error)}`));
      requests.delete(replacement!.id);
      await requestLedger.discardUnclaimedPending(replacement!.id)
        .catch(cleanupError => queue.log('error', `staged replacement cleanup failed: ${String(cleanupError)}`));
      return {
        ...latest,
        outcome: 'replacement-unavailable',
        message: 'Your previous request changed before it could be replaced.',
      };
    }
    entry.status = 'cancelled';
    entry.outcome = 'cancelled';
    entry.message = 'Cancelled by listener.';
    entry.reminder = null;
    if (lastByIp.get(entry.clientKey) === entry) lastByIp.delete(entry.clientKey);
    pendingReplacement.resolve(true);
  }
  if (current.phase === 'queued') {
    const removed = await queue.removeUpcomingRequest(id);
    if (!removed.ok) {
      if (replacement) {
        await requestLedger.abortReplacementRecovery(id, replacement.id)
          .catch(error => queue.log('error', `replacement recovery journal cleanup failed: ${String(error)}`));
      }
      return getListenerRequestStatus(id);
    }
  }
  if (replacement) {
    try {
      const cancelled = await requestLedger.recordCancellation(id, replacement);
      if (!cancelled) throw new Error('Previous request receipt was not found');
    } catch (error) {
      const message = current.phase === 'queued'
        ? 'The previous request was removed, but the replacement could not be safely recorded.'
        : 'The request was stopped, but the replacement could not be safely recorded.';
      if (entry && current.phase === 'queued') {
        entry.status = 'failed';
        entry.phase = 'interrupted';
        entry.outcome = 'interrupted';
        entry.message = message;
        entry.reminder = null;
        if (lastByIp.get(entry.clientKey) === entry) lastByIp.delete(entry.clientKey);
      } else if (entry && current.phase === 'pending') {
        // Keep `cancelled` as the resolver's stop signal. The ledger write did
        // not commit, so the latest receipt explains that the work was stopped
        // but cannot be safely replayed.
        entry.phase = 'interrupted';
        entry.outcome = 'interrupted';
        entry.message = message;
        entry.reminder = null;
        if (lastByIp.get(entry.clientKey) === entry) lastByIp.delete(entry.clientKey);
      }
      requests.delete(replacement.id);
      if (current.phase !== 'queued') {
        await requestLedger.discardUnclaimedPending(replacement.id)
          .catch(recoveryError => queue.log('error', `staged replacement cleanup failed: ${String(recoveryError)}`));
      }
      queue.log('error', `request ledger replacement save failed: ${String(error)}`);
      if (entry && current.phase === 'queued') recordOutcome(entry);
      return {
        ...getListenerRequestStatus(id),
        outcome: 'replacement-ledger-error',
        message,
      };
    }
  }
  // Pending resolution observes cancellation before its next queue write.
  // For an existing item, ownership changes only once the player releases it.
  if (entry) {
    entry.status = 'cancelled';
    entry.outcome = 'cancelled';
    entry.message = 'Cancelled by listener.';
    entry.reminder = null;
    if (lastByIp.get(entry.clientKey) === entry) lastByIp.delete(entry.clientKey);
  }
  if (!replacement) {
    await requestLedger.recordCancellation(id)
      .catch(error => queue.log('error', `request ledger cancellation save failed: ${String(error)}`));
  }
  if (entry) recordOutcome(entry);
  return getListenerRequestStatus(id);
}

export async function cancelLatestAlexaRequest(identity: string): Promise<ListenerRequestStatus | null> {
  return withAlexaRequestLock(identity, () => {
    const record = requestLedger.latestForAlexa(identity);
    return record ? cancelRequestById(record.id) : Promise.resolve(null);
  });
}

async function withAlexaRequestLock<T>(identity: string, action: () => Promise<T>): Promise<T> {
  const previous = replacementLocks.get(identity) || Promise.resolve();
  let release!: () => void;
  const lock = new Promise<void>(resolve => { release = resolve; });
  replacementLocks.set(identity, lock);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (replacementLocks.get(identity) === lock) replacementLocks.delete(identity);
  }
}

export async function replaceLatestAlexaRequest(identity: string, text: string): Promise<ListenerRequestSubmission> {
  const closed = alexaAdmissionClosed();
  if (closed) return closed;
  return withAlexaRequestLock(identity, () => admitListenerRequest({
    text, name: '', ip: `alexa:${identity}`, source: 'alexa', alexaIdentity: identity,
  }, requestLedger.latestForAlexa(identity)?.id));
}

export async function reconcileRequestLedger(): Promise<void> {
  const known = new Set<string>();
  for (const item of [...queue.upcoming, queue.current, ...queue.history]) if (item?.requestId) known.add(item.requestId);
  await requestLedger.interruptUnresolved(known);
}

// Set when boot could not settle the Alexa request ledger. State bootstrap is
// never fatal, so the station boots anyway; only Alexa admission closes, since
// a new Alexa receipt could otherwise race a replacement swap the journal still
// holds. interruptUnresolved() rolls its own changes back on a failed write, so
// the journal stays on disk as it was and the next boot settles it.
let alexaLedgerUnsettled = false;

export async function reconcileRequestLedgerAtBoot(): Promise<boolean> {
  try {
    await reconcileRequestLedger();
    alexaLedgerUnsettled = false;
    return true;
  } catch (err) {
    alexaLedgerUnsettled = true;
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[request-ledger] startup recovery failed; Alexa requests stay closed until a restart settles the ledger: ${message}`);
    queue.log('error', `Alexa request ledger could not be settled at startup (${message}); Alexa requests are closed until the next restart`);
    return false;
  }
}

function alexaAdmissionClosed(): ListenerRequestSubmission | null {
  return alexaLedgerUnsettled
    ? { accepted: false, statusCode: 503, message: 'Alexa requests are unavailable right now. Please try again later.' }
    : null;
}

// Validates + rate-limits synchronously, then resolves in the background.
// The shared schema owns the SHAPE and REFUSES over-cap text rather than slicing
// it; the guard pipeline below (sanitize → strip → screen) repairs instead, and
// needs server state the schema can't see.
// validatePublicBody, not validateBody: the one LISTENER-facing form, so the 400
// carries an unprefixed message plus the success/message keys the native app reads.
router.post('/request', validatePublicBody(listenerRequestSchema), async (req, res) => {
  const cfg = (settings.get() as any)?.requests || {};
  // Station switched off, or the show on air closes them: one decision, also
  // published on GET /state so players say so before anyone types
  // (util/requests-open.ts). Operator pushes never come through here.
  const closure = requestsClosureNow();
  if (!closure.open) {
    return res.status(503).json({ success: false, message: closure.message });
  }

  // Zero-listener pause.
  await listeners.refresh();
  if (!listeners.djCallsAllowed()) {
    return res.status(503).json({
      success: false,
      message: requestsPausedMessage(),
    });
  }

  // req.body is already the parsed shape. Only the cleaned text reaches the
  // session/prompts/air; the raw text is kept on the entry for the operator log.
  // The schema has bounded both the original text and its NFKC expansion.
  const { text: rawText, name: rawName } = req.body as { text: string; name: string };
  const stripped = stripScriptedOpener(sanitizeRequestText(rawText));
  const text = stripped.text;
  if (!text) {
    // Distinguish "typed nothing" from "it was all staging directions", which an
    // ordinary listener can hit via a false positive. Never echo the text back.
    return res.status(400).json({
      error: stripped.injection
        ? "Couldn't read a song request in that — try just the artist, title, or a vibe."
        : 'Empty request',
    });
  }
  const literalRequest = modelFreeRequest(text);
  if (literalRequest.sort === 'latest' && !literalRequest.artist && !literalRequest.title && !literalRequest.album) {
    return res.status(400).json({ success: false, message: 'Which artist should I look up?' });
  }
  const s = settings.get() as any;
  const reservedNames = [
    'dj', 'admin', 'host', 'mod', 'moderator',
    s?.station || '',
    ...(Array.isArray(s?.personas) ? s.personas.map((p: any) => p?.name || '') : []),
  ];
  const requester = cleanRequesterName(rawName, reservedNames);

  const ip = clientIp(req);
  // Janitor runs BEFORE the gates: the one-pending hold returns 429 without
  // reaching the rest of the handler, so pruning later held an IP past the TTL.
  pruneRequests();
  const gate = checkRateLimit(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    return res.status(429).json({
      success: false,
      message: `Easy there — try again in ${gate.retryAfter}s.`,
      retryAfter: gate.retryAfter,
    });
  }
  const globalGate = checkGlobalRateLimit();
  if (!globalGate.ok) {
    res.setHeader('Retry-After', String(globalGate.retryAfter));
    return res.status(429).json({
      success: false,
      message: 'The request line is busy — try again in a few minutes.',
      retryAfter: globalGate.retryAfter,
    });
  }
  // Both queue-state refusals carry the COOLDOWN as Retry-After: checkRateLimit
  // already stamped it, so the caller genuinely cannot succeed before it expires.
  const retryAfter = Number(cfg.cooldownSec) > 0 ? Number(cfg.cooldownSec) : 60;
  if (cfg.onePendingPerIp !== false && stillInFlight(lastByIp.get(ip), queue.queuedIds())) {
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      success: false,
      message: 'Your last request is still queued — it airs first.',
      retryAfter,
    });
  }
  // LISTENER requests only — an operator's own studio push carries
  // `requestedBy: 'studio'` for the air-path exemptions and must not consume a
  // slot in the listener queue. See queue.pendingListenerRequests(). Requests
  // still resolving count too: they hold no queue slot yet, so a burst
  // accepted inside one resolution window would otherwise all pass. The brief
  // overlap between a push and its entry settling errs toward refusing.
  const pendingCount = queue.pendingListenerRequests() + resolvingRequestCount();
  if (pendingCount >= (Number(cfg.maxPending) || 6)) {
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      success: false,
      message: "The request queue's full — try again in a few minutes.",
      retryAfter,
    });
  }

  // Spend the hourly budgets only after the queue-state gates: those reject
  // without queueing, and charging them burned the station-wide cap to zero on
  // rejections alone. The per-IP cooldown was already spent by checkRateLimit.
  commitRateLimit(ip);
  commitGlobalRateLimit();

  const id = randomUUID();
  const entry: any = {
    id, status: 'pending', requester, text,
    provider: settings.get().search?.provider || 'duckduckgo',
    rawText: sanitizeRequestText(rawText),
    injection: stripped.injection,
    ack: null, track: null, queuePosition: null, message: null,
    createdAt: Date.now(),
  };
  requests.set(id, entry);
  lastByIp.set(ip, entry);
  queue.log('request', `${requester}: "${text}" (id ${id.slice(0, 8)})${stripped.injection ? ` [${stripped.injection} stripped]` : ''}`);
  webhooks.notify('request.received', { requestedBy: requester, text });

  // Hand back a receipt and let go of the connection.
  res.status(202).json({ success: true, requestId: id, status: 'pending' });

  resolveListenerRequest(entry).catch(err => {
    queue.log('error', `Request resolution crashed: ${err.message}`);
    entry.outcome = 'error';
    entry.status = 'failed';
    entry.message = 'Something went wrong in the booth — try again.';
    recordOutcome(entry);
  });
});

// Poll for the outcome of a submitted request.
router.get('/request/:id', (req, res) => {
  const entry = requests.get(req.params.id);
  if (!entry) {
    // Never existed, or pruned / lost to a restart; the UI stops polling.
    return res.status(404).json({ status: 'unknown' });
  }
  res.json({
    status: entry.status,
    success: entry.status === 'resolved',
    ack: entry.ack,
    track: entry.track,
    queuePosition: entry.queuePosition,
    outcome: entry.outcome,
    message: entry.message,
  });
});
