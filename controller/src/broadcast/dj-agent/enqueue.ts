// Turning an agent's chosen song into a queued track: the field projection the
// model sees, trimming a link back to an intro, and the enqueue itself.

import * as settings from '../../settings.js';
import * as session from '../session.js';
import type { HostSpeechStamp } from '../session.js';
import type { Persona, Track } from '../queue/types.js';
import * as subsonic from '../../music/subsonic.js';
import * as dj from '../../llm/dj.js';
import { stripThinking } from '../../llm/sdk.js';
import { recordPick } from '../../llm/log.js';
import { echoesRecentRequest } from '../../util/request-guard.js';
import { speechPaceScale } from '../../audio/tts.js';
import { normalizeForDisplay, normalizeForSpeech, spokenWordScale, stripSpeakerLabel } from '../../audio/speech-text.js';
import { logEvent } from '../../observability/events.js';
import { writerSources } from '../../util/script-leak-sources.js';
import { standInToken } from '../stand-in-policy.js';
import { introMsOf } from './runs.js';
import { releaseExtendedSleeveNoteReservation } from '../../sleeve-notes/link-selection.js';
import { VOCAL_RUNWAY_FLOOR_MS } from '../vocal-runway.js';
import { previewedShowHandover } from '../../context.js';
import type { PromptHandover } from '../host-name-guard.js';

export interface GeneratedHostLink {
  link: string | null;
  introPersona: Persona | null;
  hostSpeech: HostSpeechStamp | null;
  sleeveClaimUseId: string | null;
}

// The shared production seam for both picker paths: capture the author at the
// actual listener-facing model call, then invalidate its result if the active
// same-show host epoch changed while that call was in flight.
export async function generatePickLink(
  args: Record<string, unknown>,
  generate: (input: Record<string, unknown>) => Promise<string> = dj.generateLink,
): Promise<GeneratedHostLink> {
  const hostSpeech = session.captureHostSpeech();
  const introPersona = session.onAirPersona();
  const current = args.current as Track | undefined;
  const run = async (suppressExtendedSleeveNote = false) => {
    let sleeveClaimUseId: string | null = null;
    const generated = await generate({
      ...args,
      ...(suppressExtendedSleeveNote ? { suppressExtendedSleeveNote: true } : {}),
      persona: introPersona,
      onSleeveNoteUse: (id: string) => { sleeveClaimUseId = id; },
    });
    return { generated, sleeveClaimUseId };
  };
  const initial = await run();
  if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) {
    return {
      link: null, introPersona, hostSpeech,
      sleeveClaimUseId: initial.sleeveClaimUseId,
    };
  }
  const initialTrimmed = trimLinkToIntro(initial.generated, current, introPersona);
  if (initial.sleeveClaimUseId && !initialTrimmed) {
    // A measured vocal onset below the safety floor rejects every link, so a
    // vanilla retry cannot help. Otherwise retry once without the optional
    // Spark, then pass the fallback through the identical airtime trim.
    const firstVocalMs = dj.firstVocalMsFor(current);
    try { releaseExtendedSleeveNoteReservation(initial.sleeveClaimUseId); } catch {}
    if (firstVocalMs == null || firstVocalMs >= VOCAL_RUNWAY_FLOOR_MS) {
      const fallback = await run(true);
      const fallbackTrimmed = trimLinkToIntro(fallback.generated, current, introPersona);
      if (fallback.sleeveClaimUseId) {
        try { releaseExtendedSleeveNoteReservation(fallback.sleeveClaimUseId); } catch {}
      }
      const hostSpeechStillCurrent = !hostSpeech || session.isHostSpeechCurrent(hostSpeech);
      return {
        link: hostSpeechStillCurrent && fallbackTrimmed ? fallback.generated : null,
        introPersona, hostSpeech, sleeveClaimUseId: null,
      };
    }
    return { link: null, introPersona, hostSpeech, sleeveClaimUseId: null };
  }
  return {
    // Keep the original script for enqueue: upstream strips a speaker label
    // exactly once, and a second pass could remove a name that belongs in speech.
    link: initialTrimmed ? initial.generated : null,
    introPersona,
    hostSpeech,
    sleeveClaimUseId: initial.sleeveClaimUseId,
  };
}

export function trackFields(song) {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    year: song.year,
    // All genre tags, comma-joined.
    genre: subsonic.songGenres(song).join(', ') || null,
    // Seconds; the queue needs it to spot picks that will hit the max-track
    // cap. Field name varies by source: Subsonic `duration`, the picker tools'
    // slim projection `duration_sec`, library rows `durationSec`.
    duration: song.duration ?? song.duration_sec ?? song.durationSec ?? null,
    // Rides raw Subsonic songs (pool picks) but not the slim projection agent
    // picks resolve from — undefined there tells queue.applyLoudnessGain to
    // recover it with a getSong lookup.
    replayGain: song.replayGain,
  };
}

// Echo guard on the PICK path: the session window quotes listener request text
// verbatim for ~40 turns, so an injected phrasing can resurface in a later
// pick's link. Policy lives in util/request-guard.ts; this applies it and logs.
// Exported because callers also apply it BEFORE enqueuePick, so the session
// turn records the line as it will air. Re-running it is safe: a pre-applied
// drop short-circuits, and a trim only ever shortens to a prefix, which cannot
// turn a no-hit into a hit.
export function dropEchoedLink(link: string | null, queue: any): string | null {
  if (!link || !echoesRecentRequest(link, session.windowRequestTexts())) return link;
  queue.log('request-guard', `pick link echoed recent listener request text — link dropped`);
  return null;
}

// Talk-within-the-intro budget (#962), applied to a between-track link in DJ
// mode: trim to the pick's measured intro runway — sentence/clause-complete or
// dropped (null), never a fragment. Outside DJ mode there is no budget, only
// the reader's cleanup.
//
// Returns the DISPLAY form (#1186): it becomes introScript, which is
// booth-logged, remembered in the session and shown in the player's feed. The
// pronunciation layer is applied separately by speak() at render time.
export function trimLinkToIntro(
  text: string | null | undefined,
  song: any,
  persona: Persona | null = null,
  queue: {
    log?: (kind: string, message: string) => void;
    withoutScriptLeak?: (text: string, kind: string, opts: { persona?: Persona | null; names?: readonly unknown[] }) => string;
    withoutWrongHost?: (text: string, kind: string, opts: { persona?: Persona | null; names?: readonly unknown[]; handover?: PromptHandover }) => string;
  } | null = null,
  // The nod the link's prompt carried (host-name-guard.ts); undefined reads the live one.
  handover: PromptHandover | undefined = undefined,
): string | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  const speaker = persona ?? settings.getEffectivePersona();
  // Budget the words that will air, using the author captured at generation.
  const clean = stripSpeakerLabel(stripThinking(raw), speaker?.name ? [speaker.name] : []);
  // The stand-in test wants the words as written (stand-in-policy), and the
  // line below is where a pick link stops being that: by push() a long
  // template has lost its brackets and reads as prose.
  const token = standInToken(clean);
  if (token) {
    queue?.log?.('scheduler', `link: dropped a stand-in line ("${token}") instead of airing it`);
    logEvent('speech.standInDropped', { kind: 'link', token });
    return null;
  }
  let display = normalizeForDisplay(clean);
  // A word from another writing system goes here too, before the budget and
  // before the caller records the line as the pick's `say` (queue.speakable
  // is the rule's gate; the free-text writer has had its one retry).
  // A line carrying only look-alike letters comes back mended.
  if (display && queue?.withoutScriptLeak) {
    display = queue.withoutScriptLeak(display, 'link', { persona: speaker, names: [song?.title, song?.artist, song?.album, ...writerSources(raw)] });
    if (!display) return null;
  }
  // So does a line naming another station presenter who is not on the air
  // (queue.withoutWrongHost, util/host-name-policy.ts).
  if (display && queue?.withoutWrongHost) {
    display = queue.withoutWrongHost(display, 'link', { persona: speaker, names: [song?.title, song?.artist, song?.album], handover });
    if (!display) return null;
  }
  // Non-DJ personas skip the budget but not the cleanup.
  if (!speaker?.djMode) return display || null;
  // A DURATION budget, so it is counted on the words the engine will read.
  // spokenWordScale folds the display/spoken difference into the pace scale, so
  // the ceiling stays a spoken-word ceiling while the trim lands on the display
  // text's sentence boundaries. firstVocalMsFor arms the drop when a measured
  // vocal entry leaves no runway.
  const spoken = normalizeForSpeech(clean, settings.get().tts?.corrections, String(speaker.language || ''));
  const pace = speechPaceScale('link', speaker) * spokenWordScale(display, spoken);
  return dj.enforceIntroBudget(display, introMsOf(song), pace, dj.firstVocalMsFor(song)) || null;
}

// `link` is attached to the queued item so the queue airs it at the transition
// INTO this track, not over whatever is on air when the pick is made (#189).
// `linkPrev` is the track the link back-announces, so the queue can drop a
// stale link if a request jumps ahead. `linkClockAt` is the air moment the line
// was written to speak, present only when a clock was offered; the queue drops
// the line if the real seam drifts too far from it (#1314).
//
// A pick the AI chose by itself is withdrawn here if the station left Auto
// while it was being chosen (queue.stationHoldsPicks): this is the last moment
// before the queue, and every pick path funnels through it. `byOperator` marks
// a pick an operator asked for (a steer's opening tracks), which no mode holds.
//
// Returns the queue position, or -1 when the pick was withdrawn or push()
// dropped it (dedup or blocklist). On -1 neither the ai-pick log nor the durable picks-log record is
// written, and callers fall through (agent → pool → auto.m3u).
export async function enqueuePick(
  queue, song, reason, source,
  link: string | null = null,
  linkPrev: any = null,
  { sweep = false, washout = false, blend = false, dissolve = false, chop = false, loop = false }: { sweep?: boolean; washout?: boolean; blend?: boolean; dissolve?: boolean; chop?: boolean; loop?: boolean } = {},
  { linkClockAt = null, introPersona = null, hostSpeech = null, sleeveClaimUseId = null, showAt = null, steerKey = null, introByOperator = false, byOperator = false }: {
    linkClockAt?: Date | null;
    introPersona?: Persona | null;
    hostSpeech?: HostSpeechStamp | null;
    sleeveClaimUseId?: string | null;
    showAt?: Date | null;
    steerKey?: string | null;
    introByOperator?: boolean;
    byOperator?: boolean;
  } = {},
): Promise<number> {
  if (!byOperator && queue.stationHoldsPicks?.()) {
    queue.log('picker', `${song.title} — ${song.artist} not queued: the station left Auto while it was being picked`);
    return -1;
  }
  // Single chokepoint for the intro budget: every pick path funnels its link
  // through here, so a new caller can't skip it. Near-idempotent for callers
  // that already trimmed — this pass recomputes spokenWordScale on the kept
  // text and can trim slightly further, so air always honours the budget while
  // the session turn may carry the marginally longer reading.
  const introLink = hostSpeech && !session.isHostSpeechCurrent(hostSpeech)
    ? null
    : dropEchoedLink(trimLinkToIntro(link, song, introPersona, queue, showAt ? previewedShowHandover(showAt) : undefined), queue);
  if (!introLink && sleeveClaimUseId) {
    try { releaseExtendedSleeveNoteReservation(sleeveClaimUseId); } catch {}
  }
  const track: any = trackFields(song);
  // Transition effects (DJ mode only); getAnnotatedUri stamps the liq_* flags
  // and radio.liq ramps them. sweep muffles the crossfade INTO this pick;
  // dissolve/chop act on the PREVIOUS track under this pick; washout rings this
  // track out as it ENDS.
  if (sweep) track.sweep = true;
  if (washout) track.washout = true;
  if (blend) track.blend = true;
  if (dissolve) track.dissolve = true;
  if (chop) track.chop = true;
  if (loop) track.loop = true;
  const pos = await queue.push({
    track,
    requestedBy: null,
    intent: reason || 'ai pick',
    introScript: introLink,
    introLabelChecked: true,
    introKind: 'link',
    // Pin the author captured at generation. Never relabel an old script with
    // whoever happens to be live when the queue write finally runs.
    introPersona: introLink ? introPersona : null,
    introHostSpeech: introLink ? hostSpeech : null,
    sleeveClaimUseId: introLink ? sleeveClaimUseId : null,
    aiPicked: true,
    linkPrev,
    linkClockAt,
    selectionShowAt: showAt,
    // Marks one of a steer's opening tracks (queue/types.ts); private.
    steer: steerKey,
    // The operator asked for this line by hand (a steer's introduction).
    introByOperator: !!introLink && introByOperator,
  });
  if (pos === -2) {
    if (sleeveClaimUseId) {
      try { releaseExtendedSleeveNoteReservation(sleeveClaimUseId); } catch {}
    }
    // Never-play blocklist refused the pick (library-db candidates can slip
    // past the subsonic filter). Same "didn't queue" signal as dedup.
    queue.log('ai-pick', `${song.title} — ${song.artist} refused (never-play blocklist)`, { reason, source });
    return -1;
  }
  if (pos === -1) {
    if (sleeveClaimUseId) {
      try { releaseExtendedSleeveNoteReservation(sleeveClaimUseId); } catch {}
    }
    return -1;
  }
  queue.log('ai-pick', `${song.title} — ${song.artist}`, { reason, source });
  recordPick({ song, reason, source });
  return pos;
}
