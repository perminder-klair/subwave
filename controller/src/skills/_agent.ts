import { preparationSkillAt, prepareEpisodeContext } from '../broadcast/show-preparation.js';
// Segment-director agent. agenticTick() (the talk table's 5-minute segment row)
// hands a tool-loop agent a snapshot of the moment plus real-world data tools
// (llm/segment-tools.js) and asks whether anything is worth saying between
// tracks; it writes ONE spoken line or stays silent. It is deliberately NOT
// given the track-pick session history, which derails small models into
// reasoning about music; its anti-repeat context is queue.getDjRecap().
//
// `runCapability()` is the /dj/skill manual override: the same loop forced to
// one capability with every automatic gate bypassed. The capability registry
// comes from skills/loader.js.
//
// Guard rails the autonomous tick cannot talk its way past (the operator
// override bypasses all of them): per-kind cooldown from SKILL.md, a
// frequency-derived floor on the gap between ANY two segments, disabled or
// persona-unowned capabilities, and window/provider gating.

import { lookAheadSourceMeta } from './look-ahead.js';
import { writingForLater } from '../broadcast/placed-line.js';
import { z } from 'zod';
import { queue } from '../broadcast/queue.js';
import { currentTalkAir } from '../broadcast/talk-air.js';
import { inOperatorPress } from '../broadcast/operator-lines.js';
import {
  aboutTrack,
  segmentLeadSec,
  segmentPosition,
  trackTiedStandDown,
  type SegmentPosition,
  type TrackRef,
} from '../broadcast/segment-position-policy.js';
import * as session from '../broadcast/session.js';
import * as settings from '../settings.js';
import { defineAgent } from '../llm/agent.js';
import { djObject, modelTolerant } from '../llm/sdk.js';
import { buildContextLines, CONTEXT_FIELDS, lengthMode, lengthPhrase, NO_INVENTED_REQUESTER_CLAUSE, onAirLocationGrounding } from '../llm/dj.js';
import { buildSegmentTools, fetchSegmentData, dataBlock } from '../llm/segment-tools.js';
import { recordCuriosity, recentAiredCuriosity } from './curiosity.js';
import { loadedCapabilities } from './loader.js';
import { skillAllowedForShow, skillEligible } from './eligibility.js';
import { searchKeyProblem } from './web-search.js';
import { searchKeyRequired } from './search-key-policy.js';
import { searchProviderEntry, withIndefiniteArticle } from '../schemas/settings.js';
import { groundingWatch, requiresGrounding, standDownReason } from './abstain-policy.js';
import { runCohostedCapability } from './cohosted.js';
import * as sfx from '../broadcast/sfx.js';
import { getWeatherOutlook } from '../context.js';
import { isWeatherNews, recordWeatherAired, weatherMention, type WeatherMention } from './weather-policy.js';
import type { WeatherCondition } from '../weather-codes.js';
import { skillDateDetail, type DateDetail } from '../broadcast/date-policy.js';
import { segmentLeg, type SegmentLegArgs } from './segment-state-journal.js';

// dataBlock lives in llm/segment-tools.js so the co-hosted pool path can share
// it without an import cycle; re-exported here for llm-bench's existing path.
export { dataBlock };

// Every skill loaded from state/skills, built-in and operator-dropped alike, on
// one footing. The autonomous tick, runCapability, skillCatalog and the admin
// toggles all iterate THIS. Read live so a rescan takes effect at once.
function allCapabilities() {
  return loadedCapabilities();
}

// The refused-key sentence when the search key is what's stopping this skill, or
// null. A skill that never asks about search isn't stopped by that key.
function refusedKeyProblem(cap: any): string | null {
  const problem = searchKeyProblem();
  return problem && cap.asksSearchReady?.() ? problem : null;
}

// Default per-skill context profile: every "right now" field EXCEPT weather.
// A capability sees weather only when it explicitly asks (#471).
const DEFAULT_SEGMENT_CONTEXT = (CONTEXT_FIELDS as readonly string[]).filter(f => f !== 'weather');

// Context fields for one capability's situation block. cap.contextFields may be
// an array or a comma-string (straight from SKILL.md frontmatter); absent or
// empty means the default profile.
export function effectiveContextFields(cap: { contextFields?: unknown } | null | undefined): string[] {
  const raw = cap?.contextFields;
  if (raw == null) return DEFAULT_SEGMENT_CONTEXT;
  const list = Array.isArray(raw)
    ? raw.map((s: unknown) => String(s).trim()).filter(Boolean)
    : String(raw).split(',').map(s => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_SEGMENT_CONTEXT;
}

// The director makes ONE decision over many capabilities, so it sees a field if
// ANY offered capability wants it. On ticks where the weather skill isn't
// eligible the director never sees weather and can't tempt a line into it.
function unionContextFields(caps): string[] {
  const out = new Set<string>();
  for (const c of caps) for (const f of effectiveContextFields(c)) out.add(f);
  return [...out];
}

// Schema factories, resolved per run (defineAgent's function-schema form) so the
// spoken-line length follows the persona's scriptLength.
//
// Field order is deliberate: models generate JSON in property order, so `reason`
// comes FIRST (justify before writing), then `air`, then the segment. The
// boolean is the unambiguous silence token — small models encoded silence
// through a nullable nested object as bare top-level `null` or prose instead
// (isBareNullSilent / isSilentFailure below).
function segmentSchema() {
  return modelTolerant(z.object({
    reason: z.string().describe('one short internal sentence on why this segment (or why silent) — never shown to the listener; write this BEFORE deciding the segment'),
    air: z.boolean().describe('true to air one segment now, false to stay silent — silence is a perfectly good answer, often the best one, when the data is dull, stale, unchanged, or there is nothing fresh worth a listener\'s attention'),
    // NOT .nullable(): a nullable nested object loses its `properties` in
    // llama.cpp's peg-gemma4 tool serializer (#906). Silence rides entirely on
    // the `air` boolean, so a non-null segment on a silent tick is ignored at
    // the consumption site.
    segment: z.object({
      // A free string, not an enum, so operator-dropped skills get valid kinds
      // too. agenticTick drops any kind it wasn't offered.
      kind: z.string()
        .describe('the segment kind — MUST be one of the kinds offered in the system prompt for this tick'),
      text: z.string().describe(`the spoken line in the DJ voice — ${lengthPhrase('segment')}`),
      sfx: z.string().nullable().describe('the exact name of one sound effect from the catalogue in the system prompt to play under this line, or null for no effect (null is usually right — most segments need none)'),
    }).describe('the segment to air when air is true; ignored when air is false (empty strings for kind/text, null sfx when silent)'),
  }), {
    // A missing or double-JSON-encoded `segment` would throw under a plain
    // required object, which djAgent cannot tell from "the model never called
    // done" and which burns a full recovery cascade on a call that succeeded.
    // modelTolerant rescues the double-encoded form; this fallback covers the
    // rest, safe because the consumption site treats an empty segment as
    // silence regardless of `air`.
    objectFallbacks: { segment: { kind: '', text: '', sfx: null } },
    // Log content-bearing discards so /debug can tell "we threw a written
    // segment away" from "the model chose silence".
    onDiscard: (field, value) => {
      let preview = '';
      try { preview = JSON.stringify(value).slice(0, 200); } catch { preview = String(value).slice(0, 200); }
      console.warn(`[djAgentSegment] discarding malformed ${field} from model output: ${preview}`);
    },
  });
}

// Operator-override schema: the kind is already known, so only the spoken line
// comes back. `mayAbstain` (decided by skills/abstain-policy.ts) adds the same
// reason-then-decide pair, so a skill speaking from fetched data can say "that
// data was unusable" rather than invent a line (#1412). On a run that can't
// abstain the field is ABSENT, not false: offering a silence token to a segment
// the operator explicitly asked for is a new way for an explicit action to
// produce nothing.
export function forcedSchema({ mayAbstain = false }: { mayAbstain?: boolean } = {}) {
  const line = {
    text: z.string().describe(`the spoken line in the DJ voice — ${lengthPhrase('segment')}`),
    sfx: z.string().nullable().describe('the exact name of one sound effect from the catalogue in the system prompt to play under this line, or null for no effect'),
  };
  if (!mayAbstain) return modelTolerant(z.object(line));
  // Same field order as segmentSchema: reason, air, then the line.
  return modelTolerant(z.object({
    reason: z.string().describe('one short internal sentence on why this segment (or why you are standing down) — never shown to the listener; write this BEFORE the line'),
    air: z.boolean().describe('true to air the line; false ONLY when the source data you were given is empty, or is about something other than what this segment covers — standing down beats inventing'),
    ...line,
  }));
}

// Optional sound-effects block for the system prompt. '' when the library is
// empty, so the feature stays invisible to the agent.
function sfxBlock(sfxCatalog) {
  if (!sfxCatalog || !sfxCatalog.length) return '';
  const list = sfxCatalog.map((s) => {
    const dur = s.durationSec ? ` (~${s.durationSec}s)` : '';
    return `- ${s.name}${dur}: ${s.description}`;
  }).join('\n');
  return `

SOUND EFFECTS: you may optionally play ONE sound effect underneath your voice for this segment. Use one only when it genuinely sharpens the line — most segments need none, and an effect on every break gets old fast. Set "sfx" to the exact name of an effect below, or null:
${list}`;
}

let tickBusy = false;
const lastFired = new Map<string, number>(); // kind → ms timestamp of last aired segment
const lastUnavailable = new Map<string, number>(); // kind → ms timestamp of the last run with nothing to air: an unusable fetch, a co-hosted stand-down or a stand-in line

// An unavailable source shouldn't retry on the very next 5-minute tick, nor
// inherit a multi-hour on-air cooldown when the next track may change its
// answer. Capped at 15 min, and a shorter operator cooldown wins.
const UNAVAILABLE_RETRY_BACKOFF_MS = 15 * 60 * 1000;
function unavailableRetryBackoffMs(cap: { cooldownMs?: unknown }): number {
  const cooldownMs = Number(cap.cooldownMs);
  if (!Number.isFinite(cooldownMs) || cooldownMs < 0) return UNAVAILABLE_RETRY_BACKOFF_MS;
  return Math.min(cooldownMs, UNAVAILABLE_RETRY_BACKOFF_MS);
}

// Dedup memory carried across ticks, passed straight into the segment tools.
// Curiosity dedup is NOT here: it lives in the durable ledger in
// skills/curiosity.js (#577) so it survives a restart.
interface SegmentState {
  seenHeadlines: Set<string>;
  // Burn-on-read memory for the generic feed tool (skills/feed.ts), keyed by
  // kind so two feed skills can't suppress each other's items.
  feedSeen: Map<string, Set<string>>;
  lastWeatherCondition: WeatherCondition | null;
  // The outlook key (weather-policy.ts outlookKey) the last aired weather
  // segment's tool returned; null until one returned an outlook.
  lastWeatherOutlook: string | null;
  lastSearchedArtist: string | null;
  lastAnySegment: number;
}

const segmentState: SegmentState = {
  seenHeadlines: new Set<string>(),
  feedSeen: new Map<string, Set<string>>(),
  lastWeatherCondition: null,
  lastWeatherOutlook: null,
  lastSearchedArtist: null,
  lastAnySegment: 0,
};

// Whether the weather is news this tick: the sky or its outlook changed since
// the last aired weather segment. Both gates below ask this, and the weather
// tool asks the same helper through services.weatherNews (weather-policy.ts).
function weatherIsNews(ctx) {
  return isWeatherNews({ condition: ctx?.weather?.condition, kinds: getWeatherOutlook().kinds }, segmentState);
}

// One run's view of the weather tool. `onData` sees every tool result the run
// gets (the agent's tool loop, or the direct fetch), and `aired` records what
// the weather tool actually returned, rather than re-reading a forecast that the
// model call and TTS may have given time to move on. One per run, since an
// operator press can overlap a tick.
function weatherRun() {
  let mention: WeatherMention | null = null;
  return {
    onData: (kind: string, data: unknown) => {
      if (kind !== 'weather') return;
      const seen = weatherMention(data);
      if (seen) mention = seen;
    },
    // A failed failover leg's reading must not be recorded as what aired (#2920).
    reset: () => { mention = null; },
    aired: (ctx) => recordWeatherAired(segmentState, ctx?.weather?.condition, mention),
  };
}

// What one run was handed to write from, as text: the situation it was briefed
// with and every tool result it got. queue.announce() hands these to the speech
// gate as the line's `names`, so a name the skill's data carries in another
// script (a headline, an artist fact) airs, and only a word the model slipped
// in from another writing system is dropped (util/script-leak-policy.ts). The
// agent path's counterpart of what djText remembers for a free-text writer.
function runSources(...briefs: unknown[]) {
  const texts: string[] = [];
  let briefCount = 0;
  const add = (value: unknown) => {
    if (value == null) return;
    if (typeof value === 'string') { if (value) texts.push(value); return; }
    try {
      const json = JSON.stringify(value);
      if (json) texts.push(json);
    } catch { /* an unserialisable result names nothing */ }
  };
  for (const brief of briefs) add(brief);
  briefCount = texts.length;
  return {
    texts,
    add,
    brief: (value: unknown) => { add(value); briefCount = texts.length; },
    onData: (_kind: string, data: unknown) => add(data),
    // Keep the brief both models were given; drop the failed leg's results (#2920).
    reset: () => { texts.length = briefCount; },
  };
}

// Minimum gap between ANY two segments, by station frequency. Infinity for
// silent: the auto tick never airs (forced runs bypass this).
function frequencyFloorMs(freq: string) {
  if (freq === 'silent') return Infinity;
  if (freq === 'quiet') return 30 * 60 * 1000;
  if (freq === 'chatty') return 8 * 60 * 1000;
  if (freq === 'aggressive') return 0;
  return 15 * 60 * 1000; // moderate
}

// A skill's own TTS voice override (SKILL.md voiceEngine/voiceId/voiceProvider).
// Returns the speaker with only its tts engine, voice and provider replaced, for
// this clip: id, name, gain and speed stay the speaker's. With no override,
// `overridden` is false and the speaker comes back as the same object. Both
// solo sites always have a speaker (a Run now that names none speaks as the
// on-air persona); the `|| {}` only keeps a missing one from throwing.
// `cap.voice` is the loader's normalizeSkillVoice output, so all three of its
// fields are set. Co-hosted skills never reach here: each line speaks in its
// own roster persona's voice. Exported for scripts/skill-voice.test.ts.
//
// The speaker's language MIX (`alsoSpeaks`) does not ride along: it was declared
// for the speaker's own voice, and the pinned one may be an English-only local
// voice that reads kana as character names. Dropping it here puts tts.speak()'s
// CJK scrub and single-language cloud hint back on the primary language alone,
// the same rule a rescue voice gets (audio/tts.ts). The prompt that WRITES the
// segment follows the same rule (skillWriterFor), so write time and speak time
// agree: a mix written for a voice that then scrubs it airs with holes.
// A co-hosted skill never pins: it is written by skills/cohosted.ts and each
// line airs in its own roster voice, so its `voice` never reaches speech.
export function skillPinsVoice(cap): boolean {
  return Boolean(cap?.voice?.engine) && !cap?.cohosts;
}

const andList = new Intl.ListFormat('en', { type: 'conjunction' });

// The persona a skill's segment prompt is written as: the speaker, minus its
// language mix when the skill pins a voice. A speaker with no mix comes back
// as the same object, so every one-language prompt is byte-identical.
export function skillWriterFor(cap, speaker) {
  if (!speaker || !skillPinsVoice(cap) || !settings.personaLanguages(speaker).mix.length) return speaker;
  return { ...speaker, alsoSpeaks: '' };
}

export function skillVoiceFor(cap, speaker) {
  const v = cap?.voice;
  if (!skillPinsVoice(cap)) return { persona: speaker, overridden: false };
  const base = speaker || {};
  const baseTts = (base.tts && typeof base.tts === 'object' ? base.tts : {});
  return {
    persona: {
      ...base,
      alsoSpeaks: '',
      tts: {
        ...baseTts,
        engine: v.engine,
        voice: v.voice,
        cloudProvider: v.cloudProvider,
        gainDb: typeof baseTts.gainDb === 'number' ? baseTts.gainDb : 0,
        speed: typeof baseTts.speed === 'number' ? baseTts.speed : 1,
      },
    },
    overridden: true,
  };
}

// Capabilities on offer this tick: enabled, owned by the on-air persona,
// off-cooldown, and in-window. A track-tied skill is also held back when its
// line would land as the track on air ends (trackTiedStandDown): asked last,
// so the log line says it only when nothing else had already ruled it out.
function availableCapabilities(ctx, now: Date, onAir: OnAirMoment) {
  const s = settings.get();
  const enabled = s.skills?.enabled || {};
  const { host: persona, guests, show } = settings.getOnAirRoster(now);
  const eligibleSkillNames = settings.subShowSkillAllowlist(show?.id);
  const out: ReturnType<typeof allCapabilities> = [];
  for (const cap of allCapabilities()) {
    // Enabled + host-owned + roster-compatible. In skills/eligibility.ts
    // because the cron timer owes the same answers and reaches runCapability()
    // without passing through here.
    if (!skillEligible({
      preparationSkill: preparationSkillAt(ctx),
      seeded: cap.seeded,
      skill: cap.skill,
      enabled,
      personaSkills: persona?.skills,
      eligibleSkillNames,
      requiresCohosts: !!cap.cohosts && !cap.toolCast && !cap.specialGuestNames?.length,
      hasCohosts: !!persona && guests.length > 0,
    }).allowed) continue;
    // cronOnly withholds the skill from the director entirely: it fires only
    // from its dedicated cron, which calls runCapability() directly.
    if (cap.cronOnly) continue;
    if (now.getTime() - (lastFired.get(cap.kind) || 0) < cap.cooldownMs) continue;
    if (now.getTime() - (lastUnavailable.get(cap.kind) || 0) < unavailableRetryBackoffMs(cap)) continue;
    // Custom skills opt into commute-hours-only firing via `window: commute`
    // in their SKILL.md frontmatter.
    if (cap.window === 'commute' && !ctx.clock?.isCommute) continue;
    if (cap.ready && !cap.ready()) continue;
    const late = trackTiedStandDownNow(cap, onAir);
    if (late) {
      queue.log('scheduler', `[segment] ${cap.kind} not offered — ${late}`);
      continue;
    }
    out.push(cap);
  }
  return out;
}

// Ultra-minimal: persona plus per-tick context only. Response shape, length and
// tool exploration are conveyed through the AI SDK's own channels (tool and
// schema field descriptions, the done tool, the buildSituation() user message),
// same principle as pickSystem.
export function directorSystem(speaker, caps, freq: string, sfxCatalog) {
  const capList = caps.map((c) => `- ${c.kind}: ${c.desc}`).join('\n');
  const tone = stationTone(freq);
  // The director writes before it picks a kind, so a pinned skill voice
  // (skillWriterFor) is settled per tick: every offered kind pinned writes
  // without the mix; a mix of pinned and unpinned keeps it and names the
  // pinned kinds as primary-language only. No mix: byte-identical.
  const { primary, mix } = settings.personaLanguages(speaker);
  const pinned = mix.length ? caps.filter(skillPinsVoice).map((c) => c.kind) : [];
  const allPinned = pinned.length > 0 && pinned.length === caps.length;
  const persona = allPinned && speaker ? { ...speaker, alsoSpeaks: '' } : speaker;
  const pinnedClause = pinned.length && !allPinned
    ? `\n\nException: ${andList.format(pinned)} air${pinned.length === 1 ? 's' : ''} in a different voice that reads only ${primary}. If you pick ${pinned.length === 1 ? 'it' : 'one of those'}, write the "text" line entirely in ${primary}, with no other language and no script ${primary} does not use.`
    : '';

  return `${settings.agentPersonaPreamble(persona)}
${onAirLocationGrounding()}

${NO_INVENTED_REQUESTER_CLAUSE}

Your job: decide whether to air ONE spoken segment, or stay silent. You are NOT choosing music. ${tone}

Capabilities available this tick (pick one of these kinds, or stay silent):
${capList}${sfxBlock(sfxCatalog)}${settings.agentLanguageReminder(persona, 'the "text" line')}${pinnedClause}`;
}

// 'silent' never reaches the auto tick (the frequency floor blocks it); a
// forced run treats it like quiet.
function stationTone(freq: string) {
  return freq === 'quiet' || freq === 'silent'
    ? 'This is a quiet station — silence is your default.'
    : freq === 'aggressive'
      ? 'This is a lively station — frequent presence welcome, never filler.'
      : freq === 'chatty'
        ? 'This is a talkative station — a good segment is usually welcome, but never filler.'
        : 'This is a measured station — speak only when there is something worth saying.';
}

// Wall-clock ceiling for one director run, resolved live. Same source and
// default as the picker's agentDeadline.
function segmentDeadline(): number {
  return settings.get().llm?.agentTimeoutMs ?? 45000;
}

// What a segment agent runs on. The per-leg fields are named, so a run that
// leaves `grounding` out is a type error, not a leg that is never reset (#2895).
type SegmentAgentArgs = SegmentLegArgs & Record<string, any>;

// The autonomous segment director. Schema, prompt and tool builder bundled
// here; agenticTick only feeds the dynamic per-tick state.
export const directorAgent = defineAgent<SegmentAgentArgs>({
  kind: 'djAgentSegment',
  schema: () => segmentSchema(),
  // Discovery (step 0) + exactly one committed done-tool attempt (step 1), same
  // reasoning as pickerAgent.maxSteps: a taller budget only grows an "I already
  // declined" trail on providers that don't comply first time, and burned the
  // full agentTimeoutMs before recovery got a turn. The per-provider discovery
  // widening is opt-in precisely so it can't override this; the director does
  // not opt in. On a stable-tool-list leg (local Ollama, #2483) the cap grows
  // only by refused early `done`s (at most two, commit-gate-policy.ts); a
  // declined, invalid or late answer still hands off to recovery at once.
  maxSteps: 2,
  // Kept open (#2795): on this 2-step cap, step 1 is a real second fetch.
  // A search there still runs, and the done-tool rescue commits with its
  // results in view (another skill's data, a retry after an unavailable
  // answer). Closing it would cost that fetch, and is unmeasured.
  answerOnLastStep: false,
  // Deciding to stay silent reads no data, so a native "air: false" with no
  // tool call is a finished answer, not a miss. Only silence: a line that
  // airs may need a data tool, and the forced agents never opt in.
  settledWithoutTools: (object) => object?.air === false,
  // Wall-clock ceiling. Without it a model that ignores toolChoice can drive the
  // done-tool recovery into a multi-step stall (#555) and hang the tick; the
  // deadline turns that into a clean throw, handled as silence below.
  timeoutMs: segmentDeadline,
  legToolState: segmentLeg,
  buildSystem: ({ persona, caps, freq, sfxCatalog }) =>
    directorSystem(persona, caps, freq, sfxCatalog),
  buildTools: ({ ctx, segmentState, caps, persona, onData }) => ({
    // Co-hosted skills run their own cast-shaped tool loop after selection.
    // Their data tools must not be called in this generic selection pass.
    tools: buildSegmentTools(ctx, segmentState, caps.filter((cap) => !cap.cohosts && !cap.notebook), { speakerPersonaId: persona?.id, onResult: onData }),
  }),
});

// The track on air as a run about to write a line sees it, and where that line
// lands on it (broadcast/segment-position-policy.ts). Read once per run, before
// anything is written: the situation's on-air line and the track-tied
// stand-down read the same answer, and a held track-tied segment is stamped
// with this track, not the one on air when its words come back.
export interface OnAirMoment {
  track: TrackRef | null;
  remainingSec: number | null;
  position: SegmentPosition;
}

export function onAirMoment(): OnAirMoment {
  // A line placed in the queue airs at a later change (broadcast/placed-line.ts),
  // when this track is long gone, so it is not written around it.
  const track = writingForLater() ? null : queue.current?.track ?? null;
  const remainingSec = track ? queue.remainingSecOnAir() : null;
  return {
    track,
    remainingSec,
    position: segmentPosition({ talkAir: currentTalkAir(), remainingSec, leadSec: segmentLeadSec(segmentDeadline()) }),
  };
}

// The stand-down for a skill about the track on air. Manual operator triggers
// are exempt from every automatic gate; theirs is worded `ending` instead.
function trackTiedStandDownNow(cap: { kind?: string }, onAir: OnAirMoment): string | null {
  return trackTiedStandDown({
    kind: cap.kind,
    position: onAir.position,
    manual: inOperatorPress(),
    remainingSec: onAir.remainingSec,
    title: onAir.track?.title,
  });
}

// The `about` stamp for a held segment (segment-position-policy.ts aboutTrack),
// spread into the delivery options only when there is one, so a segment about
// no track is handed over exactly as before.
function withAbout(kind: string, onAir: OnAirMoment): { about?: TrackRef } {
  const about = aboutTrack(kind, onAir.track);
  return about ? { about } : {};
}

// The situation's on-air line, worded for where the line lands. Mid-track is
// the line as it always was.
export function onAirLine({ track, position }: OnAirMoment): string | null {
  if (!track) return null;
  const named = `"${track.title}" by ${track.artist || 'unknown'}`;
  if (position === 'after') {
    return `On air now, and over by the time this airs: ${named} (this line waits for a change between songs and airs after it ends: if you mention it, speak of it as already played, a back-announce, never as starting, playing next or coming up)`;
  }
  if (position === 'ending') {
    return `On air now, and ending as this airs: ${named} (this line lands in its last seconds or just after it: if you mention it, speak of it as ending or just played, never as starting, playing next or coming up)`;
  }
  return `On air now: ${named}`;
}

// The situation handed to the agent as its single user turn: what is on air plus
// queue.getDjRecap(), never the track-pick session history.
// `date` is the situation's date detail (broadcast/date-policy.ts): a prompt
// written for one skill asks skillDateDetail(cap); the director, offering
// many, gets the weekday, and a date-subject skill's tool data carries the
// date instead (segment-tools.ts withSkillDate). `onAir` is the run's own
// reading (onAirMoment); without one the situation reads it now.
export function buildSituation(ctx, { forced = false, contextFields, recentCuriosity, date, onAir }: { forced?: boolean; contextFields?: string[]; recentCuriosity?: string[]; date?: DateDetail; onAir?: OnAirMoment } = {}) {
  const lines = ['The current moment:'];
  const ctxLines = buildContextLines(ctx, { contextFields, steer: true, date });
  if (ctxLines.length) lines.push(...ctxLines);
  const onAirText = onAirLine(onAir ?? onAirMoment());
  if (onAirText) lines.push(onAirText);
  // Scale the recap cap with the persona's verbosity: at the default 140 chars
  // a long persona's segment is cut after its first sentence, hiding a repeated
  // topic from the anti-repeat instruction.
  const RECAP_CHARS: Record<string, number> = { extended: 360, storyteller: 520 };
  // undefined (concise) falls through to the station's saved recapChars setting.
  const recap = queue.getDjRecap({ maxChars: RECAP_CHARS[lengthMode()] });
  if (recap) {
    lines.push(`\nWhat you have already said on air recently (do NOT repeat these topics or phrasing):\n${recap}`);
  }
  // Durable curiosity history (#577): with the Wikipedia pool exhausted the
  // agent falls back to free generation, which has no memory of what it aired
  // and repeats the same factoid, sometimes reworded.
  if (recentCuriosity && recentCuriosity.length) {
    const list = recentCuriosity.map(t => `- ${t}`).join('\n');
    lines.push(`\nCuriosity topics already aired in the last few days (openings shown; if you air a curiosity segment, pick a genuinely different subject — do NOT revisit any of these, even reworded):\n${list}`);
  }
  lines.push(forced
    ? '\nWrite the segment the operator has asked for now.'
    : '\nDecide now: air one segment, or stay silent.');
  return lines.join('\n');
}

function buildCohostedSituation(ctx, cap, { forced = false, brief = null, onAir }: { forced?: boolean; brief?: string | null; onAir?: OnAirMoment } = {}) {
  const recentCuriosity = cap.kind === 'curiosity' ? recentAiredCuriosity() : undefined;
  let situation = buildSituation(ctx, { forced, contextFields: effectiveContextFields(cap), recentCuriosity, date: skillDateDetail(cap), onAir });
  const openers = queue.getRecentOpeners();
  if (openers.length) situation += `\n\nRecent opening words (start the first contribution differently): ${openers.join(' | ')}`;
  if (brief) situation += `\n\n${brief}`;
  return situation;
}

// Simple (non-agentic) director, the direct-mode counterpart of directorAgent.
// The explicit `settings.llm.segmentRuntime` choice keeps the segment path
// independent from the track picker. Code picks the capability, calls its data tool directly,
// inlines the result and asks for the same {air, text, sfx} decision, so the
// model still gets to choose silence. Everything downstream is shared with
// agenticTick.

// Which capability the simple path airs. Weather wins when it is news (the sky
// or its outlook changed: the one segment with a hard freshness signal) and is
// dropped entirely when it isn't; otherwise the least-recently-aired
// capability, random among ties so the rotation spreads across the catalogue.
export function chooseCapability(caps, ctx) {
  const weatherNew = weatherIsNews(ctx);
  const pool = caps.filter(c => c.kind !== 'weather' || weatherNew);
  if (!pool.length) return null;
  if (weatherNew) {
    const weather = pool.find(c => c.kind === 'weather');
    if (weather) return weather;
  }
  let best: ReturnType<typeof allCapabilities> = [];
  let bestAt = Infinity;
  for (const c of pool) {
    const at = lastFired.get(c.kind) || 0;
    if (at < bestAt) { bestAt = at; best = [c]; }
    else if (at === bestAt) best.push(c);
  }
  return best[Math.floor(Math.random() * best.length)];
}

// Same decision surface as segmentSchema minus `kind` (code already chose it)
// and the nested object (djObject's own repair layers cover a flat shape).
export function simpleSegmentSchema() {
  return modelTolerant(z.object({
    reason: z.string().describe('one short internal sentence on why this segment (or why silent) — never shown to the listener; write this BEFORE deciding'),
    air: z.boolean().describe('true to air this segment now, false to stay silent — silence is a perfectly good answer when the data is dull, stale, unchanged, or not worth a listener\'s attention'),
    text: z.string().describe(`the spoken line in the DJ voice — ${lengthPhrase('segment')}; empty string when air is false`),
    sfx: z.string().nullable().describe('the exact name of one sound effect from the catalogue in the system prompt to play under this line, or null for no effect (null is usually right)'),
  }));
}

export function simpleSystem(speaker, cap, freq: string, sfxCatalog) {
  const persona = skillWriterFor(cap, speaker);
  return `${settings.agentPersonaPreamble(persona)}
${onAirLocationGrounding()}

${NO_INVENTED_REQUESTER_CLAUSE}

Your job: decide whether to air ONE spoken "${cap.kind}" segment, or stay silent. You are NOT choosing music. ${stationTone(freq)}

${cap.desc}${sfxBlock(sfxCatalog)}${settings.agentLanguageReminder(persona, 'the "text" line')}`;
}

// Wall-clock guard for the simple path's single djObject call: djObject has no
// deadline of its own, and a grammar-constrained model can ramble inside an
// unbounded string field all the way to the output-token cap (~380s observed).
// The abort turns that into a bounded failure; the tick treats a throw as
// silence.
async function deadlinedSegmentObject(args: Record<string, unknown>) {
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(new Error(`segment call exceeded ${segmentDeadline()}ms deadline`)),
    segmentDeadline(),
  );
  try {
    return await djObject({ ...args, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

// One tick of the simple path: choose, fetch, and — only when the source is
// usable or the skill permits free generation — one djObject call. Returns the
// same shape agenticTick consumes from the agent, seg null for silence. Unusable
// data is silence with no model call at all.
async function runSimpleDirector(ctx, { caps, speaker, freq, sfxCatalog, onData, onAir, onBrief = (_brief: string) => {} }) {
  const cap = chooseCapability(caps, ctx);
  if (!cap) return { seg: null, exchange: null, reason: 'nothing fresh to say' };
  if (cap.cohosts || cap.notebook) {
    const { host, guests } = settings.getOnAirRoster();
    if (!host || (cap.cohosts && !guests.length && !cap.toolCast && !cap.specialGuestNames?.length)) return { seg: null, exchange: null, reason: 'requires a co-hosted show' };
    const result = await runCohostedCapability({
      capability: cap, host, guests, context: ctx,
      situation: buildCohostedSituation(ctx, cap, { onAir }),
      segmentState, forced: false, onData,
    });
    if (result.aired) lastUnavailable.delete(cap.kind);
    else lastUnavailable.set(cap.kind, Date.now());
    return {
      seg: null,
      exchange: result.aired ? { kind: cap.kind, lines: result.lines || [], castNames: (result.lines || []).map(line => line.persona.name || line.persona.id) } : null,
      reason: result.reason || undefined,
      skippedBeforeLlm: undefined,
    };
  }
  const data = await fetchSegmentData(cap, ctx, segmentState, { speakerPersonaId: speaker?.id });
  onData(cap.kind, data);
  const blocked = standDownReason(cap, data);
  if (blocked || data?.error) {
    lastUnavailable.set(cap.kind, Date.now());
    return {
      seg: null,
      exchange: null,
      reason: blocked || `${cap.kind} data fetch failed (${data.error})`,
      skippedBeforeLlm: cap.kind,
    };
  }
  lastUnavailable.delete(cap.kind);
  const recentCuriosity = cap.kind === 'curiosity' ? recentAiredCuriosity() : undefined;
  const situation = buildSituation(ctx, { contextFields: effectiveContextFields(cap), recentCuriosity, date: skillDateDetail(cap), onAir });
  onBrief(situation);
  const out = await deadlinedSegmentObject({
    system: simpleSystem(speaker, cap, freq, sfxCatalog),
    prompt: situation + dataBlock(data),
    schema: simpleSegmentSchema(),
    temperature: 0.9,
    kind: 'generateSegment',
  });
  const text = out?.air ? String(out?.text || '').trim() : '';
  if (!text) return { seg: null, exchange: null, reason: out?.reason || 'nothing to add' };
  return { seg: { kind: cap.kind, text, sfx: out?.sfx ?? null }, exchange: null, reason: out?.reason };
}

// Called by the scheduler's 5-minute cron. Picks at most one segment to air,
// or stays silent. Never throws — failures are logged and the tick ends.
export async function agenticTick(ctx) {
  if (tickBusy) return;

  const now = new Date();
  // Cadence and capability gating key off the HOST persona (stable per show);
  // only the VOICE rotates. What is on offer and how often the station talks
  // never depends on who won the mic.
  const persona = settings.getEffectivePersona(now);
  const pickedSpeaker = settings.pickOnAirSpeaker(now);
  const { persona: speaker, hostSpeech } = session.captureAutomaticHostSpeech(pickedSpeaker, now);
  const freq = settings.effectiveFrequency(persona);

  // Floor on the gap between any two spoken breaks. lastAnySegment sees only
  // what THIS agent aired, but the scheduler's idents and hourly checks share
  // the voice and land on this tick, so without queue's view the DJ could talk
  // twice in a minute (#310). Narrowed to the wall-clock talkers on purpose:
  // track-tied links/intros fire every few tracks and would mute the director
  // outright under a 15-minute floor.
  const lastSpoke = Math.max(
    segmentState.lastAnySegment,
    queue.getLastVoiceAt(['station-id', 'hourly-check', 'handoff', 'banter']),
  );
  if (now.getTime() - lastSpoke < frequencyFloorMs(freq)) return;

  // Read before anything is offered or written (onAirMoment): what is offered,
  // how the situation words the track on air and what a held segment is
  // stamped as being about all follow this one reading.
  const onAir = onAirMoment();
  const caps = availableCapabilities(ctx, now, onAir);
  if (caps.length === 0) return;

  // Weather alone and not news (neither the sky nor its outlook changed, or no
  // reading at all) is provably nothing to say; skip the LLM call.
  if (caps.length === 1 && caps[0].kind === 'weather' && !weatherIsNews(ctx)) return;

  const weather = weatherRun();
  const sources = runSources();
  const grounding = groundingWatch(ctx);
  const onData = (kind: string, data: unknown) => {
    weather.onData(kind, data);
    sources.onData(kind, data);
    grounding.onResult(kind, data);
  };
  tickBusy = true;
  try {
    // Empty catalogue when SFX are disabled — the agent is never offered effects.
    const sfxCatalog = settings.get().sfx?.enabled === false ? [] : await sfx.catalog();

    let seg: { kind: string; text: string; sfx: string | null } | null = null;
    let exchange: { kind: string; lines: Array<{ persona: any; text: string; meta?: Record<string, unknown> }>; castNames: string[] } | null = null;
    let silentReason: string | undefined;
    let skippedBeforeLlm: string | undefined;
    if (settings.get().llm?.segmentRuntime === 'direct') {
      ({ seg, exchange, reason: silentReason, skippedBeforeLlm } = await runSimpleDirector(ctx, { caps, speaker, freq, sfxCatalog, onData, onAir, onBrief: sources.brief }));
    } else {
      // Brief the agent with aired curiosity so a pool-exhausted fallback
      // doesn't repeat itself (#577).
      const recentCuriosity = caps.some(c => c.kind === 'curiosity') ? recentAiredCuriosity() : undefined;
      const situation = buildSituation(ctx, { contextFields: unionContextFields(caps), recentCuriosity, onAir });
      sources.brief(situation);
      const { object } = await directorAgent.run({
        messages: [{ role: 'user', content: situation }],
        persona: speaker, caps, freq, sfxCatalog,
        ctx, segmentState, onData, grounding, sources, weather,
      });
      // `air: false` is the explicit silence signal; a missing segment despite
      // air=true degrades to silence rather than erroring.
      seg = object?.air ? object?.segment : null;
      silentReason = object?.reason;
      const selectedKind = seg?.kind;
      const selected = selectedKind ? caps.find(c => c.kind === selectedKind) : null;
      if (selected && (selected.cohosts || selected.notebook)) {
        const { host, guests } = settings.getOnAirRoster();
        if (!host || (selected.cohosts && !guests.length && !selected.toolCast && !selected.specialGuestNames?.length)) {
          seg = null;
          silentReason = 'requires a co-hosted show';
        } else {
          const result = await runCohostedCapability({
            capability: selected, host, guests, context: ctx,
            situation: buildCohostedSituation(ctx, selected, { onAir }),
            segmentState, forced: false, onData: weather.onData, weather,
          });
          exchange = result.aired ? { kind: selected.kind, lines: result.lines || [], castNames: (result.lines || []).map(line => line.persona.name || line.persona.id) } : null;
          if (result.aired) lastUnavailable.delete(selected.kind);
          else lastUnavailable.set(selected.kind, Date.now());
          seg = null;
          silentReason = result.reason || undefined;
        }
      }
    }

    if (exchange) {
      // A co-hosted skill takes a pauseTalk show's silent break like a solo
      // one (#2435); banter and programme beats keep their ducked delivery.
      const delivery = await queue.deliverExchange(
        exchange.lines.map(line => ({ ...line, meta: { ...line.meta, ...lookAheadSourceMeta(ctx, exchange.kind) } })),
        exchange.kind, { castNames: exchange.castNames, pauseTalkEligible: true, ...withAbout(exchange.kind, onAir) },
      );
      // Losing the boundary is a stand-down, not a render failure (#2259).
      if (!delivery.accepted && delivery.reason === 'boundary-taken') {
        queue.log('scheduler', `[segment] ${exchange.kind} stood down — the next track boundary is already taken`);
        return;
      }
      // Nor is a tease whose schedule changed while it rendered.
      if (!delivery.accepted && delivery.reason === 'withdrawn') {
        queue.log('scheduler', `[segment] ${exchange.kind} stood down — what it was written from changed before air`);
        return;
      }
      if (!delivery.accepted) throw new Error(`co-hosted skill "${exchange.kind}" failed to render`);
      lastFired.set(exchange.kind, Date.now());
      segmentState.lastAnySegment = Date.now();
      if (exchange.kind === 'weather') weather.aired(ctx);
      if (exchange.kind === 'curiosity') recordCuriosity(exchange.lines.map((line) => line.text).join(' '), { aired: true });
      return;
    }

    if (!seg || !seg.text || !seg.text.trim()) {
      if (skippedBeforeLlm) {
        queue.log('scheduler', `[segment] ${skippedBeforeLlm} → unavailable → skipped before LLM — ${silentReason}`);
      } else {
        queue.log('scheduler', `Segment agent stayed silent — ${silentReason || 'nothing to add'}`);
      }
      return;
    }

    // The agent must pick a kind it was actually offered.
    const cap = caps.find(c => c.kind === seg.kind);
    if (!cap) {
      queue.log('error', `Segment agent returned unoffered kind "${seg.kind}" — dropping`);
      return;
    }

    // Enforced here and not only in the prompt: a small model handed an empty
    // search writes the line anyway, from memory (#2757). Backs off like the
    // direct path's unusable fetch.
    const ungrounded = grounding.standDown(cap);
    if (ungrounded) {
      lastUnavailable.set(cap.kind, Date.now());
      queue.log('scheduler', `[segment] ${cap.kind} → unavailable → line dropped — ${ungrounded}`);
      return;
    }

    let selectedSfx: string | null = null;
    if (seg.sfx) {
      if (sfxCatalog.some(s => s.name === seg.sfx)) selectedSfx = seg.sfx;
      else queue.log('error', `Segment agent picked unknown sfx "${seg.sfx}" — dropping`);
    }

    // The speaker's id rides in meta so session.windowMessages names a guest's
    // turn as theirs rather than the host's own words. A skill voice override
    // changes only the voice (skillVoiceFor).
    const voiced = skillVoiceFor(cap, speaker);
    const delivery = await queue.announce(seg.text.trim(), seg.kind, {
      persona: voiced.persona,
      meta: { personaId: speaker?.id, personaName: speaker?.name, ...lookAheadSourceMeta(ctx, seg.kind) },
      pauseTalkEligible: true,
      sfx: selectedSfx,
      hostSpeech,
      names: sources.texts,
      ...withAbout(seg.kind, onAir),
    });
    if (!delivery.accepted) {
      // A stand-in means the skill had nothing to say: back off like the
      // "nothing to say" stand-down, or the segment row re-runs the director
      // and the skill model every few minutes for a line dropped again.
      if (delivery.reason === 'stand-in') lastUnavailable.set(seg.kind, Date.now());
      return;
    }

    // Reserve the kind as soon as it owns an air path so a held segment is not
    // generated twice. Durable "aired" facts wait for the voice lifecycle.
    lastFired.set(seg.kind, Date.now());
    segmentState.lastAnySegment = Date.now();
    if (seg.kind === 'weather') weather.aired(ctx);

    // Record what aired so the durable ledger keeps both the tool and the
    // fallback path from repeating it after a restart (#577).
    if (seg.kind === 'curiosity') {
      void delivery.completed.then(aired => {
        if (aired) recordCuriosity(seg.text.trim(), { aired: true });
      });
    }
  } catch (err) {
    // A model that couldn't produce parseable JSON was most likely trying to
    // stay silent and expressing it wrong, and the listener-facing outcome is
    // the same, so report it as silence with a parse note. Real failures
    // (network, model not loaded, retries exhausted) still log as errors.
    if (isBareNullSilent(err)) {
      queue.log('scheduler', `Segment agent stayed silent — model emitted bare null (treating as intended silence)`);
    } else if (isSilentFailure(err)) {
      queue.log('scheduler', `Segment agent stayed silent — output not parseable (${err.message.slice(0, 80)})`);
    } else {
      queue.log('error', `Segment agent failed: ${err.message}`);
    }
  } finally {
    tickBusy = false;
  }
}

// "No parseable object" errors, which usually mean the model wanted to stay
// silent but botched the JSON. Used by agenticTick only: the operator override
// demands real output, so a parse failure there IS a failure. `did not call the
// done tool` (#555) is included for the same reason — on the autonomous tick a
// botched done call is the model staying silent in prose.
function isSilentFailure(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('no object generated')
      || msg.includes('no output generated')
      || msg.includes('did not match schema')
      || msg.includes('did not call the done tool');
}

// The "model emitted bare `null`" pattern: silence encoded at the wrong nesting
// level. Treated as intentional silence — same outcome, cleaner logs.
function isBareNullSilent(err) {
  const text = String(err?.text || '').trim();
  if (text !== 'null') return false;
  const cause = String(err?.cause?.message || '').toLowerCase();
  return cause.includes('expected object') && cause.includes('received null');
}

// Operator-override variant of directorSystem: exactly one capability, and the
// segment is mandatory unless mayAbstain. Same ultra-minimal treatment.
export function forcedSystem(speaker, cap, sfxCatalog, { mayAbstain = false }: { mayAbstain?: boolean } = {}) {
  const persona = skillWriterFor(cap, speaker);
  // The mandatory phrasing is right for a segment written from the moment
  // itself. A grounded skill gets the opposite instruction: "you must produce a
  // line" turned an empty search into a recycled hallucination (#1412), and the
  // recycling must be named explicitly, since the model's own recent output is
  // in its window and "don't invent" alone leaves reaching back looking like
  // compliance.
  const mandate = mayAbstain
    ? 'write it from the source data you were given, and nothing else. If that data is empty, or turns out to be about something other than what this segment covers, set "air" to false and say nothing — standing down is the right answer, and a fabricated line is far worse than no segment. Never fill the gap from memory, from what you said earlier in the show, or from what sounds plausible.'
    : 'you must produce a line, silence is not an option.';
  return `${settings.agentPersonaPreamble(persona)}
${onAirLocationGrounding()}

${NO_INVENTED_REQUESTER_CLAUSE}

The operator asked you to air ONE ${cap.kind} segment now — ${mandate} You are NOT choosing music.

${cap.desc}${sfxBlock(sfxCatalog)}${settings.agentLanguageReminder(persona, 'the "text" line')}`;
}

// The operator-override variant of directorAgent. Two module-level agents rather
// than one reading mayAbstain per run: defineAgent resolves `schema` with no run
// arguments, so the abstention field can only vary by defining the pair.
//
// `onData` is how runCapability sees what the skill's tool returned — the agent
// calls the tool itself, so without a recorder the "was there anything to write
// from" check would exist only in the prompt. Optional: it must not be
// load-bearing for a run that doesn't pass one.
function defineForcedAgent(mayAbstain: boolean) {
  return defineAgent<SegmentAgentArgs>({
    kind: 'djAgentSegment',
    schema: () => forcedSchema({ mayAbstain }),
    // djAgent's default cap (8) leaves seven tool rounds open, so the last
    // step answers (#2795). A search there still reached the rescue with its
    // results, but only as an eighth round.
    answerOnLastStep: true,
    // Same wall-clock ceiling as the autonomous director (#555).
    timeoutMs: segmentDeadline,
    legToolState: segmentLeg,
    buildSystem: ({ persona, cap, sfxCatalog }) =>
      forcedSystem(persona, cap, sfxCatalog, { mayAbstain }),
    buildTools: ({ ctx, segmentState, cap, onData, persona }) => ({
      tools: buildSegmentTools(ctx, segmentState, [cap], { onResult: onData, speakerPersonaId: persona?.id }),
    }),
  });
}

export const forcedDirectorAgent = defineForcedAgent(false);
// Grounded variant: same run, plus the option to stand down when the skill's own
// data tool came back with nothing usable (#1412).
export const groundedDirectorAgent = defineForcedAgent(true);

// The outcome of a forced run. A held segment is `queued: true`, `aired: false`
// until its boundary; a grounded stand-down is false for both. This lets an
// operator distinguish "waiting for its break" from "nothing will play".
export interface CapabilityRun {
  aired: boolean;
  queued: boolean;
  deferred: boolean;
  text: string | null;
  reason: string | null;
}

// Forced capability core shared by POST /dj/skill, per-skill crons and the
// programme feature beat. All bypass cooldowns, the frequency floor, persona
// ownership and the enable toggle; automatic callers opt into host-epoch
// ownership and the Sub/Shows eligibility list; the operator route remains
// unstamped and bypasses that list. Programme
// beats also pass `brief` (the episode feature topic) and `persona` (the rotated
// speaker, keeping voice, prompt seat and attribution together).
//
// Throws on an unknown/unready capability, or on empty output from a skill with
// no grounds to stand down. Returns `{ aired: false, reason }` when a grounded
// skill's data came back unusable (#1412, skills/abstain-policy.ts).
export async function runCapability(
  which,
  ctx,
  { brief = null, persona = null, pauseTalkEligible = true, automaticHostSpeech = false }:
    { brief?: string | null; persona?: { id?: string; name?: string; skills?: string[]; tts?: unknown } | null; pauseTalkEligible?: boolean; automaticHostSpeech?: boolean } = {},
): Promise<CapabilityRun> {
  const cap = allCapabilities().find(c => c.kind === which || c.skill === which);
  if (!cap) throw new Error(`unknown skill: ${which}`);
  if (automaticHostSpeech) {
    const { show } = settings.getOnAirRoster(session.contextDate(ctx));
    if (!skillAllowedForShow({ skill: cap.skill, eligibleSkillNames: settings.subShowSkillAllowlist(show?.id) })) {
      return { aired: false, queued: false, deferred: false, text: null, reason: 'not eligible for Sub/Shows' };
    }
  }
  if (automaticHostSpeech && cap.skill === preparationSkillAt(ctx)) {
    return { aired: false, queued: false, deferred: false, text: null, reason: 'reserved for episode preparation' };
  }
  ctx = await prepareEpisodeContext(ctx);
  const weather = weatherRun();
  if (cap.ready && !cap.ready()) {
    // Hint at the missing key when the capability is keyed.
    let hint = '';
    const searchProvider = settings.get().search?.provider || 'duckduckgo';
    const keyProblem = refusedKeyProblem(cap);
    if (keyProblem) {
      hint = ` — ${keyProblem}. Paste one into Settings → Web search`;
    } else if (cap.kind === 'web-search' && searchKeyRequired(searchProvider)) {
      const name = searchProviderEntry(searchProvider)?.keyName || searchProvider;
      hint = ` — set SEARCH_API_KEY or paste ${withIndefiniteArticle(name)} key into the admin UI`;
    } else if (cap.toolPending && !cap.toolFn) {
      hint = ' — its tool.mjs is awaiting your review in /admin/skills';
    } else if (cap.requiresKey) {
      hint = ` — set ${cap.requiresKey}`;
    }
    throw new Error(`skill "${cap.skill}" is not ready${hint}`);
  }

  // Read once, before anything is written (onAirMoment). An automatic run of a
  // skill about the track on air (a cron fire, a programme beat) stands down
  // when its line would land as that track ends. An operator's press is exempt
  // from automatic gates and is worded for where it lands instead.
  const onAir = onAirMoment();
  const late = trackTiedStandDownNow(cap, onAir);
  if (late) {
    queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${late}`);
    return { aired: false, queued: false, deferred: false, text: null, reason: late };
  }
  const about = withAbout(cap.kind, onAir);

  if (cap.cohosts) {
    const { host, guests } = settings.getOnAirRoster();
    // A solo hour is a normal, transient state, not a misconfiguration, so it
    // reports `{aired: false, reason}` and Run now answers 200. Contrast
    // cap.ready() above, which throws because a missing key needs fixing.
    if (!host || (cap.cohosts && !guests.length && !cap.toolCast && !cap.specialGuestNames?.length)) {
      const reason = 'requires a co-hosted show';
      queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
      return { aired: false, queued: false, deferred: false, text: null, reason };
    }
    const situation = buildCohostedSituation(ctx, cap, { forced: true, brief, onAir });
    const result = await runCohostedCapability({
      capability: cap, host, guests, context: ctx, situation, segmentState, forced: true,
      onData: weather.onData, weather,
    });
    if (!result.aired || !result.lines) {
      // The same backoff as a solo forced run that wrote a stand-in, below.
      if (result.standIn) lastUnavailable.set(cap.kind, Date.now());
      const reason = result.reason || 'nothing usable to discuss';
      queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
      return { aired: false, queued: false, deferred: false, text: null, reason };
    }
    // The caller's opt-in, as the solo announce below takes it: a programme
    // beat passes false and keeps its ducked placement on a co-hosted show too.
    const delivery = await queue.deliverExchange(
      result.lines.map(line => ({ ...line, meta: { ...line.meta, ...lookAheadSourceMeta(ctx, cap.kind) } })),
      cap.kind, { castNames: [host, ...guests].map(p => p.name), pauseTalkEligible, ...about },
    );
    // Losing the boundary is a stand-down, not a render failure (#2259): a cron
    // fire or a programme beat whose exchange met a clip already waiting there.
    if (!delivery.accepted && delivery.reason === 'boundary-taken') {
      const reason = 'the next track boundary is already taken';
      queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
      return { aired: false, queued: false, deferred: false, text: null, reason };
    }
    // Nor is a tease whose schedule changed while it rendered.
    if (!delivery.accepted && delivery.reason === 'withdrawn') {
      const reason = 'what it was written from changed before air';
      queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
      return { aired: false, queued: false, deferred: false, text: null, reason };
    }
    if (!delivery.accepted) throw new Error(`skill "${cap.skill}" co-hosted exchange failed to render`);
    lastFired.set(cap.kind, Date.now());
    segmentState.lastAnySegment = Date.now();
    if (cap.kind === 'weather') weather.aired(ctx);
    if (cap.kind === 'curiosity') recordCuriosity(result.lines.map((line) => line.text).join(' '), { aired: true });
    const text = result.lines.map((line) => `${line.persona.name || 'DJ'}: ${line.text}`).join('\n');
    return { aired: true, queued: true, deferred: false, text, reason: result.reason };
  }

  let speaker = persona || settings.getEffectivePersona(new Date());
  const speechOwner = automaticHostSpeech
    ? session.captureAutomaticHostSpeech(speaker)
    : { persona: speaker, hostSpeech: null };
  speaker = speechOwner.persona;
  // Empty catalogue when SFX are disabled — the agent is never offered effects.
  const sfxCatalog = settings.get().sfx?.enabled === false ? [] : await sfx.catalog();
  const recentCuriosity = cap.kind === 'curiosity' ? recentAiredCuriosity() : undefined;
  const situation = buildSituation(ctx, { forced: true, contextFields: effectiveContextFields(cap), recentCuriosity, date: skillDateDetail(cap), onAir })
    + (brief ? `\n\n${brief}` : '');
  const sources = runSources(situation);

  // Whether this skill may stand down at all: decided once, applied identically
  // to both paths below.
  const mayAbstain = requiresGrounding(cap);
  // Logged here rather than at each caller, so the booth log carries one
  // wording whichever forced caller fired the skill.
  const standDown = (reason: string): CapabilityRun => {
    queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
    return { aired: false, queued: false, deferred: false, text: null, reason };
  };

  let object: { reason?: string; air?: boolean; text?: string; sfx?: string | null } | undefined;
  if (settings.get().llm?.segmentRuntime === 'direct') {
    // Pool mode: fetch the data directly, one structured call. A skill that
    // writes from the moment survives a failed fetch (it writes from the brief
    // and the moment alone); a GROUNDED skill does not, since its whole segment
    // was to be about what the fetch didn't return, so there is no model call.
    const data = await fetchSegmentData(cap, ctx, segmentState, { speakerPersonaId: speaker?.id });
    weather.onData(cap.kind, data);
    sources.add(data);
    const blocked = standDownReason(cap, data);
    if (blocked) return standDown(blocked);
    object = await deadlinedSegmentObject({
      system: forcedSystem(speaker, cap, sfxCatalog, { mayAbstain }),
      prompt: situation + (data && !data.error ? dataBlock(data) : ''),
      schema: forcedSchema({ mayAbstain }),
      temperature: 0.9,
      kind: 'generateSegment',
    });
  } else {
    // Agent mode: the agent calls the tool itself, so the check runs on what
    // the tool reported (onData). Enforced in code, not only in the prompt — a
    // model handed nothing and speaking anyway is the whole bug.
    const grounding = groundingWatch(ctx);
    ({ object } = await (mayAbstain ? groundedDirectorAgent : forcedDirectorAgent).run({
      messages: [{ role: 'user', content: situation }],
      persona: speaker, cap, sfxCatalog,
      ctx, segmentState, grounding, sources, weather,
      onData: (kind: string, data: unknown) => {
        weather.onData(kind, data);
        sources.add(data);
        grounding.onResult(kind, data);
      },
    }));
    const ungrounded = grounding.standDown(cap);
    if (ungrounded) return standDown(ungrounded);
  }

  // An explicit decline, reachable only when the schema offered `air` at all.
  if (mayAbstain && object?.air === false) {
    return standDown(object?.reason?.trim() || 'nothing usable to write the segment from');
  }

  const text = object?.text?.trim();
  if (!text) {
    // A grounded skill returning nothing has effectively declined: same silence,
    // and a red booth-log error would be wrong. Anything else is a real failure.
    if (mayAbstain) return standDown('the DJ wrote no line for this segment');
    throw new Error(`skill "${cap.skill}" produced no text`);
  }

  let selectedSfx: string | null = null;
  const pick = object?.sfx;
  if (pick) {
    if (sfxCatalog.some(s => s.name === pick)) selectedSfx = pick;
    else queue.log('error', `Segment agent picked unknown sfx "${pick}" — dropping`);
  }

  // A rotated speaker rides through announce so voice and session attribution
  // agree (windowMessages names foreign speakers by meta id). A Run now names
  // no persona: `speaker` is then the on-air persona announce() resolves for
  // itself, so it is not passed and the turn carries no speaker meta. A skill
  // voice override changes only the voice. Its slot has to ride on a persona,
  // so a Run now with one passes the on-air persona carrying it, still with no
  // meta; the queued and spoken events, which name a passed persona, then name
  // the persona that was speaking anyway.
  const voiced = skillVoiceFor(cap, speaker);
  const pinsSpeaker = Boolean(persona) || Boolean(automaticHostSpeech);
  const delivery = await queue.announce(text, cap.kind, pinsSpeaker
    ? {
        persona: voiced.persona,
        meta: { personaId: speaker?.id, personaName: speaker?.name, ...lookAheadSourceMeta(ctx, cap.kind) },
        pauseTalkEligible,
        sfx: selectedSfx,
        hostSpeech: speechOwner.hostSpeech,
        names: sources.texts,
        ...about,
      }
    : {
        ...(voiced.overridden ? { persona: voiced.persona } : {}),
        pauseTalkEligible,
        sfx: selectedSfx,
        meta: lookAheadSourceMeta(ctx, cap.kind),
        names: sources.texts,
        ...about,
      });
  if (!delivery.accepted) {
    if (delivery.reason === 'stand-in') {
      // Nothing was rendered: the model wrote a stand-in, not speech. Other
      // forced stand-downs leave the backoff alone. A stand-in sets it, here and
      // on the co-hosted path, so the director is not offered a skill that has
      // just written one.
      lastUnavailable.set(cap.kind, Date.now());
      return standDown('the DJ wrote a stand-in, not a line, so nothing aired');
    }
    // A stray word from another writing system is one bad draft, not a skill
    // with nothing to say: no backoff, so the next run may air.
    if (delivery.reason === 'script-leak') {
      return standDown('the DJ\'s line slipped into another writing system, so nothing aired');
    }
    // So is a line naming another presenter who is not on the air.
    if (delivery.reason === 'wrong-host') {
      return standDown('the DJ\'s line named another presenter who is not on the air, so nothing aired');
    }
    const reason = 'the station could not queue the rendered segment';
    queue.log('scheduler', `[skills] "${cap.kind}" stood down — ${reason}`);
    return { aired: false, queued: false, deferred: false, text: null, reason };
  }

  // Reserve the capability once it has an air path; the durable ledger below
  // waits for actual post-air completion.
  lastFired.set(cap.kind, Date.now());
  segmentState.lastAnySegment = Date.now();
  if (cap.kind === 'weather') weather.aired(ctx);

  // Record an operator-fired curiosity line in the ledger too (#577).
  if (cap.kind === 'curiosity') {
    void delivery.completed.then(aired => {
      if (aired) recordCuriosity(text, { aired: true });
    });
  }
  return {
    aired: !delivery.deferred,
    queued: true,
    deferred: delivery.deferred,
    text,
    reason: object?.reason?.trim() || null,
  };
}

// Skill metadata for the admin command-center UI.
export function skillCatalog() {
  const s = settings.get();
  const enabledMap = s.skills?.enabled || {};
  const searchProvider = s.search?.provider || 'duckduckgo';
  return allCapabilities().map(c => {
    // web-search's key requirement depends on the active provider: a keyed one
    // (the catalogue's key: 'required') needs SEARCH_API_KEY and links to its
    // catalogue keyUrl; DuckDuckGo, SearXNG and Keenable need nothing.
    let requiresKey = c.requiresKey || null;
    let keyUrl = c.keyUrl || null;
    let hint: string | null = null;
    if (c.kind === 'web-search') {
      if (searchKeyRequired(searchProvider)) {
        requiresKey = 'SEARCH_API_KEY';
        keyUrl = searchProviderEntry(searchProvider)?.keyUrl || null;
      } else if (searchProvider === 'searxng') {
        requiresKey = null;
        keyUrl = null;
        hint = 'SearXNG self-hosted meta-search. Configure base URL in admin → Settings → Search.';
      } else if (searchProvider === 'parallel') {
        requiresKey = null;
        keyUrl = null;
        hint = 'Parallel web search, keyless via MCP. Free-tier rate limits apply.';
      } else if (searchProvider === 'keenable') {
        requiresKey = null;
        keyUrl = null;
        hint = 'Keenable web search, keyless. An optional Keenable key (SEARCH_API_KEY) raises the rate limit.';
      } else {
        requiresKey = null;
        keyUrl = null;
      }
    }
    const ready = typeof c.ready === 'function' ? !!c.ready() : true;
    return {
      name: c.skill,
      hasTool: typeof c.toolFn === 'function',
      // Imported/restored code waiting for the operator's review; never loaded.
      toolPending: !!c.toolPending,
      label: c.label || c.skill,
      description: c.desc || '',
      kind: c.kind,
      cooldownMs: c.cooldownMs || 0,
      // Seeded built-ins default on; operator skills stay off until flipped on.
      enabled: c.seeded ? enabledMap[c.skill] !== false : enabledMap[c.skill] === true,
      // `custom` is the API's name for "not seeded", so the admin UI can badge
      // an operator-authored skill and explain the off-by-default behaviour.
      custom: !c.seeded,
      // `ready` is false when a required env key isn't set; `requiresKey` names
      // it and `keyUrl` links to its source. `keyProblem` is set instead when a
      // key is on file and the search provider refuses it, so setting the env
      // var wouldn't help.
      ready,
      requiresKey,
      keyUrl,
      keyProblem: ready ? null : refusedKeyProblem(c),
      hint,
      // The "right now" fields this situation may include (#471), resolved to
      // the default profile when unset so the admin UI needn't guess.
      contextFields: effectiveContextFields(c),
      // Freeform tags from SKILL.md frontmatter, for the admin list filter.
      tags: c.tags || [],
      cohosts: !!c.cohosts,
      toolCast: !!c.toolCast,
      hasSpecialGuest: !!c.specialGuestNames?.length,
      notebook: !!c.notebook,
    };
  });
}
