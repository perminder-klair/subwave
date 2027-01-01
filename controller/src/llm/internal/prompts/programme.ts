// Episode beats share a plan generated at session start. If planning fails,
// plan:null falls back to the topic brief without cross-references.

import { z } from 'zod';
import * as settings from '../../../settings.js';
import { soulBrief } from '../core/pure.js';
import { djText } from '../strategy/text.js';
import { djObject } from '../strategy/object.js';
import { djSystem, lengthPhrase } from './system.js';
import { buildContextLines, decoratePrompt, randomSeed } from './context.js';
import { clipText } from '../core/pure.js';
import { onAirLocationGrounding } from './grounding.js';
import { namedSubjectLine } from '../../../broadcast/preparation-subject-wording.js';
import { countRuChatMentions, findRuSpeechViolations, hasRuDoubleSignoff, isRussianPersona, isRussianShowName, normalizeRuExchangeLines, ruSpeechRetryNote, shouldAcceptRuRetry } from './ru-speech-guard.js';
import { clipEpisodeBriefDraft, episodeBriefDraftSchema, episodeBriefPrompt, type EpisodeBrief } from '../../../broadcast/episode-brief.js';
import { programmeFormatPrompt } from '../../../broadcast/programme-format.js';
import { impressionGroundingRule } from './dialogue.js';
import { stripEpisodeCta } from '../../../broadcast/episode-cta.js';
import { completeProgrammeExchange } from '../../../broadcast/programme-exchange-policy.js';

// Same field set as the free-text script generators (scripts.ts): ambient
// weather stays out (issue #471); the dedicated weather skill owns that beat.
const PROGRAMME_CONTEXT_FIELDS = ['date', 'clock', 'time'];

// A plan is bounded: one feature per scheduled hour, capped so a marathon
// scheduling mistake can't make the producer write a 24-item rundown.
const MAX_FEATURES = 8;

// The grounding rule every programme beat carries (issue #1301).
//
// These beats talk about music while being shown none of it:
// PROGRAMME_CONTEXT_FIELDS deliberately carries no track fields, and the beats
// that need specifics — the feature above all — are told to be concrete. With
// a music topic and no music in the prompt, the only route to "concrete" is a
// record the model knows from training. Live incident: a straight-talk feature
// aired "Nirvana's Smells Like Teen Spirit from Nevermind blasts in, with
// Butch Vig's punchy production…" sixteen seconds into an Anika track.
//
// The failure was the FRAMING, not the fact — Butch Vig did produce Nevermind,
// and it is guitar-forward. What broke was present-tense on-air language
// ("blasts in") for a record that was never on the playout, which a listener
// parses as a cue for what they are hearing. So the rule bans the cue framing
// rather than the title: a feature on the birth of grunge that cannot name
// Nevermind is not a feature. Certainty is asked for as a SEPARATE half, and
// that half is what covers a genuinely invented credit or date — the two
// failure modes are independent and a rule for one does not cover the other.
//
// One constant, appended by all four beats, so the rule can't drift between
// them — the same "policy lives in exactly one place" split as
// broadcast/voice-policy.ts. Pinned by scripts/programme-grounding.test.ts.
export const PROGRAMME_GROUNDING_RULE =
  'You are talking ABOUT music, not introducing it: never describe a track as playing now, starting, coming up, or just heard. Nothing you name is on the station\'s playout — a listener is hearing something else while you speak, so any "here it comes" or "I will play it next" framing is simply wrong — you do not control the queue here, so NEVER promise to put a specific track on next. Naming a record, artist or credit is fine when you are certain of it; when you are not, describe the sound, the scene or the era instead of reaching for a title.';

// ---------------------------------------------------------------------------
// PRODUCER PLAN — one djObject call per episode
// ---------------------------------------------------------------------------

// Character caps for the plan's free-text fields. Kept as data so the wire
// schema (the plain z.object below) and the pre-validation clip stay in sync.
// The producer writes at temperature 0.9, and a "one sentence" angle routinely
// lands a handful of chars over its cap — that overflow must NOT throw away the
// whole plan and drop the episode to brief-only fallback (a 207-char angle vs
// the 200 cap did exactly that). So the caps stay advertised to the model but
// are enforced by clipping, not rejection.
const ANGLE_MAX = 200;
const NOTE_MAX = 240;
const TOPIC_MAX = 240;

// Clip every over-length text field on the raw payload BEFORE validation. This
// runs as a TOP-LEVEL preprocess over the plain object (see clipText's note):
// the inner z.object stays the untouched wire contract — every field intact in
// `required` under io:'input', maxLength still advertised — whereas a per-field
// clip would silently drop the field from `required` on the forced-tool path.
function clipPlanText(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...(raw as Record<string, unknown>) };
  out.angle = clipText(stripEpisodeCta(out.angle), ANGLE_MAX);
  out.introNote = clipText(stripEpisodeCta(out.introNote), NOTE_MAX);
  out.outroNote = clipText(stripEpisodeCta(out.outroNote), NOTE_MAX);
  out.episodeBrief = clipEpisodeBriefDraft(out.episodeBrief);
  if (Array.isArray(out.features)) {
    out.features = out.features.map((f) =>
      f && typeof f === 'object' && !Array.isArray(f)
        ? { ...(f as Record<string, unknown>), topic: clipText(stripEpisodeCta((f as Record<string, unknown>).topic), TOPIC_MAX) }
        : f);
  }
  return out;
}

export const planSchema = (maxFeatures: number) => z.preprocess(clipPlanText, z.object({
  angle: z.string().min(1).max(ANGLE_MAX)
    .describe("today's editorial line for the episode — the specific take on the show's brief this airing runs with. One sentence."),
  introNote: z.string().min(1).max(NOTE_MAX)
    .describe('what the opening establishes and teases (including a nod to the feature) — a note to the host, not the spoken line itself'),
  features: z.array(z.object({
    topic: z.string().min(1).max(TOPIC_MAX)
      .describe('what this feature segment covers — concrete and specific, not a category'),
    kind: z.string().nullable()
      .describe('the segment capability kind to build it with, from the kinds offered in the prompt — or null to let the host talk it straight'),
  })).min(1).max(maxFeatures)
    .describe('one feature segment per scheduled hour of the show, in air order'),
  outroNote: z.string().min(1).max(NOTE_MAX)
    .describe('how the sign-off wraps the episode — call back to the angle or the feature; a note to the host'),
  episodeBrief: episodeBriefDraftSchema.describe('the one episode-wide theme, question, three semantic blocks, hook, callback and known uncertainties used by intro, feature and outro'),
}));

// The producer only picks WHICH capability builds each feature; the full
// SKILL.md brief is applied by the segment director when the beat actually
// runs. Offering whole briefs here made the menu the bulk of the plan prompt
// (a dozen kinds × multi-sentence briefs), enough to sink small local models
// on the structured call — so each kind gets one line: its first sentence,
// word-capped.
const MENU_DESC_MAX = 160;
function menuDesc(text: string): string {
  const flat = stripEpisodeCta(text);
  const sentence = (flat.match(/^.*?[.!?](?=\s|$)/) || [flat])[0];
  if (sentence.length <= MENU_DESC_MAX) return sentence;
  return `${sentence.slice(0, MENU_DESC_MAX).replace(/\s+\S*$/, '')}…`;
}

// How the producer is told to fill each feature's `kind`. Exported pure so the
// grounding test can pin the null-choice guidance without a model call.
//
// `kind: null` is a legitimate plan choice (straight talk from the host), not
// an error state — but it is also the ONLY path with no data behind it, which
// is where #1301's fabricated cue came from. So the menu branch says what null
// is FOR: topics the host can carry from the brief alone. This lowers how often
// the ungrounded beat fires; PROGRAMME_GROUNDING_RULE is the actual guard when
// it does, since the beat is also reachable by a capability throwing at air
// time (broadcast/programme.ts runFeature), which no plan wording can prevent.
//
// The pinned and no-capability branches take no such advice: neither offers the
// producer a choice to steer.
export function featureKindsClause(skillKinds: { kind: string; desc: string }[] = [], pinnedKind: string | null = null): string {
  if (pinnedKind) {
    return `Every feature segment is built with the "${pinnedKind}" capability — write each feature topic as a brief for it.`;
  }
  if (!skillKinds.length) {
    return 'No data capabilities are available — set every feature "kind" to null (straight talk from the host).';
  }
  return `Feature segments may be built with one of these capabilities (set "kind", or null for straight talk):\n${
    skillKinds.map((k) => `- ${k.kind}: ${menuDesc(k.desc)}`).join('\n')
  }\nA feature whose topic needs specific facts — dates, credits, releases, news, anything the host would otherwise have to recall — must name a capability. Leave "kind" null only for a topic the host can honestly carry from the brief and the moment alone.`;
}

export function programmePlanSystem(language?: string, show: any = null): string {
  const langClause = language
    ? ` Write all text fields (angle, introNote, topic, outroNote) in natural ${language} radio editorial language — never use untranslated English jargon like "feature" or "deep cut", and never use clichés like «без лишних слов».`
    : "";
  const audienceClause = " CRITICAL GROUNDING: You do NOT see or control the tracklist. NEVER promise specific countries, regions, or songs (like Iceland, Caribbean, acoustic finale, or holiday specials) in angle/introNote/outroNote, and NEVER invent fictional band/studio stories in feature.topic (for music-story skills, write a short brief to dig into whichever artist/track is playing on air). Keep outroNote focused on the episode callback without assuming what the final song sounds like.";
  return `You are the producer of an author's music radio programme. Given the show's standing brief and the moment, write today's episode plan and one EpisodeBrief. The openingHook must promise the mainQuestion without listing genres; the feature blocks must develop that question; closingCallback must return to it. Keep facts in the plan limited to supplied verified episode-source data, and put missing knowledge in uncertainties. Never invent biography, credits, quotes, meetings, concerts, personal experience, listener messages, callers, guest presence, future releases or playout.${langClause}${audienceClause} Notes are internal editorial cues for a live human-sounding host — concrete, natural, grounded in the brief. Never promise a specific sound or rundown. Vary the angle from episode to episode.\n\n${onAirLocationGrounding()}${programmeFormatPrompt(show)}`;
}

// `skillKinds` is the capability menu the plan may build features from
// (already filtered to enabled + host-owned + ready by the caller). When the
// show pins `segmentSkill`, the caller passes just that one and the plan is
// told every feature uses it.
export async function generateProgrammePlan({
  show, spanHours = 1, host = null, guests = [], context = null,
  previousAngle = null, skillKinds = [], pinnedKind = null,
}: any) {
  const featureCount = Math.max(1, Math.min(MAX_FEATURES, spanHours));
  // Never the operator's steer: the plan outlives it for the whole episode,
  // and its angle rides the public context (GET /now-playing, context.ts).
  const ctxLines = buildContextLines(context, { contextFields: PROGRAMME_CONTEXT_FIELDS, steer: false });
  const cast = [
    `Host: ${host?.name || 'the DJ'}`,
    ...(guests || []).map((g: any) => `Guest co-host: ${g.name}`),
  ].join('\n');

  const kindsClause = featureKindsClause(skillKinds, pinnedKind);

  const system = programmePlanSystem(host?.language || 'Russian', show);

  const promptLines = [
    `The show: "${show.name}"${spanHours > 1 ? ` — ${spanHours} hours on air` : ' — one hour on air'}.`,
    stripEpisodeCta(show.topic) ? `Standing brief: ${stripEpisodeCta(show.topic)}` : 'Standing brief: (none — build the episode from the moment and the cast)',
    cast,
    previousAngle ? `Last episode's angle (take a DIFFERENT one today): ${previousAngle}` : null,
    kindsClause,
    ctxLines.length ? `\nThe moment:\n${ctxLines.join('\n')}` : null,
    `\nWrite the plan — exactly ${featureCount} feature${featureCount > 1 ? 's' : ''}, in air order.`,
  ].filter(Boolean);

  const plan = await djObject({
    system,
    prompt: promptLines.join('\n'),
    schema: planSchema(featureCount),
    temperature: 0.9,
    kind: 'generateProgrammePlan',
  });
  return narrowPlanKinds(plan, skillKinds.map((k: { kind: string }) => k.kind), pinnedKind);
}

// The schema takes any string for `kind`, so a producer can name a capability
// it was never offered — a built-in word like "news" is an easy guess for a
// small model. Anything outside the menu (or the pinned kind) becomes null,
// i.e. straight talk. broadcast/programme.ts runFeature re-checks at air time,
// because the plan outlives the menu it was built from.
export function narrowPlanKinds<T extends { features?: { kind?: string | null }[] }>(
  plan: T,
  offered: string[],
  pinnedKind: string | null = null,
): T {
  if (!plan || !Array.isArray(plan.features)) return plan;
  const allowed = new Set(pinnedKind ? [pinnedKind] : offered);
  return {
    ...plan,
    features: plan.features.map((f) =>
      (f?.kind != null && !allowed.has(f.kind) ? { ...f, kind: null } : f)),
  };
}

// ---------------------------------------------------------------------------
// SOLO BEAT SCRIPTS — free text in the host's voice
// ---------------------------------------------------------------------------

function planClause(plan: any, note: string | null) {
  const angle = stripEpisodeCta(plan?.angle);
  const cleanNote = stripEpisodeCta(note);
  if (!angle) return '';
  return `\nToday's focus: ${angle}${cleanNote ? `\nFor this moment: ${cleanNote}` : ''}`;
}

// The three solo beats' task lines are exported pure builders so the grounding
// test can assert the rule actually reaches each rendered prompt, rather than
// merely that the constant exists — a constant nothing appends is the exact
// regression this guards against.
export function introTask({ show, plan = null, speaker = null, episodeSubject = null, episodeBrief = null }: any): string {
  const cleanTopic = stripEpisodeCta(show?.topic);
  const brief = cleanTopic ? ` The show's brief: ${cleanTopic}.` : '';
  // A chosen but ungrounded subject, while the plan is still pending (#2321).
  const subject = episodeSubject && !plan?.angle ? `\n${namedSubjectLine(String(episodeSubject))}` : '';
  const arc = episodeBrief ? `\n${episodeBriefPrompt(episodeBrief)}` : '';
  return `Task: open your show "${show.name}" on air — this is the top of the programme.${brief}${planClause(plan, plan?.introNote)}${subject}${arc}\n` +
    `Briefly and naturally welcome listeners and introduce the show (e.g. «шоу „${show.name}“» or «программа „${show.name}“»). Set up the episode's question naturally, not as a genre list, studio breakdown or case study. ${impressionGroundingRule(speaker?.language)} NEVER read producer cues or rubric labels aloud. ${lengthPhrase('link', speaker)}. A real FM host starting the hour, not an announcer reading a rundown. ${PROGRAMME_GROUNDING_RULE}`;
}

export async function generateProgrammeIntro({ show, plan = null, episodeBrief = null, persona = null, context = null, recap = null, recentOpeners = null, episodeSubject = null }: any) {
  const speaker = persona || settings.getEffectivePersona();
  const isRu = isRussianPersona(speaker);
  const ctxLines = buildContextLines(context, { contextFields: PROGRAMME_CONTEXT_FIELDS });
  ctxLines.push(introTask({ show, plan, episodeBrief, speaker, episodeSubject }));
  if (isRu) {
    ctxLines.push('Открой тему и вопрос выпуска, не перечисляй жанры. Без приветствий по времени суток («добрый вечер/утро/день»).');
  }
  return djText({
    system: djSystem(speaker),
    prompt: decoratePrompt(ctxLines.join('\n'), { kind: 'programme-intro', recap, recentOpeners }),
    temperature: 0.95, topP: 0.92, repeatPenalty: 1.2, seed: randomSeed(),
    kind: 'generateProgrammeIntro',
    speaker,
  });
}

export function outroTask({ show, plan = null, speaker = null, nextShowName = null, episodeBrief = null }: any): string {
  const afterClause = nextShowName
    ? ` "${nextShowName}" is up next — give it a quick nod. Music keeps playing after you.`
    : ' The broadcast pauses after this show until the next programme — simply say a brief, natural goodbye. Never say that music keeps playing or moves to another room or hall.';
  const arc = episodeBrief ? `\n${episodeBriefPrompt(episodeBrief)}` : '';
  return `Task: your show "${show.name}" is wrapping up in the next few minutes — sign the episode off.${planClause(plan, plan?.outroNote)}${arc}\n` +
    `Wrap the hour briefly and naturally — return to the episode's question using only observations that this episode actually carried. ${impressionGroundingRule(speaker?.language)} Do not repeat opening metaphors or generic clichés.${afterClause} ${lengthPhrase('link', speaker)}. ${PROGRAMME_GROUNDING_RULE}`;
}

export async function generateProgrammeOutro({ show, plan = null, episodeBrief = null, persona = null, context = null, recap = null, recentOpeners = null, nextShowName = null }: any) {
  const speaker = persona || settings.getEffectivePersona();
  const isRu = isRussianPersona(speaker);
  const ctxLines = buildContextLines(context, { contextFields: PROGRAMME_CONTEXT_FIELDS });
  ctxLines.push(outroTask({ show, plan, episodeBrief, speaker, nextShowName }));
  if (isRu) {
    ctxLines.push('Закрой содержательную часть спокойно и просто: без выдуманных итогов и дежурного «спасибо, что были с нами».');
  }
  return djText({
    system: djSystem(speaker),
    prompt: decoratePrompt(ctxLines.join('\n'), { kind: 'programme-outro', recap: isRu ? null : recap, recentOpeners }),
    temperature: 0.95, topP: 0.92, repeatPenalty: 1.2, seed: randomSeed(),
    kind: 'generateProgrammeOutro',
    speaker,
  });
}

// Straight-talk feature — the floor when the beat has no data capability
// behind it (plan said kind: null, the pinned/planned kind is stale or
// unready, or the forced director path failed). No tools: the host just talks
// the topic in character, so the beat still airs.
//
// This is the beat #1301 fired on: the only one told to be "concrete and
// specific" with no data block behind it. Its own no-invented-data clause stays
// — it covers dates/quotes/statistics — and the grounding rule lands after it,
// covering the on-air framing that clause never spoke to.
export function featureTask({ show, topic, plan = null, speaker = null, episodeBrief = null }: any): string {
  const arc = episodeBrief ? `\n${episodeBriefPrompt(episodeBrief)}` : '';
  return `Task: the feature segment of your show "${show.name}". Today's feature: ${stripEpisodeCta(topic)}.${stripEpisodeCta(plan?.angle) ? ` Today's focus: ${stripEpisodeCta(plan?.angle)}.` : ''}${arc}\n` +
    `Develop the relevant part of the discussion and its question in character — concrete and specific, something a listener leaves knowing or feeling. ${lengthPhrase('segment', speaker)}. Only what you actually know: no invented dates, quotes, statistics; no invented biography, credits, meetings, concerts, listener messages, personal experience, guest presence, or events. ${impressionGroundingRule(speaker?.language)} ${PROGRAMME_GROUNDING_RULE}`;
}

export async function generateProgrammeFeature({ show, topic, plan = null, episodeBrief = null, persona = null, context = null, recap = null, recentOpeners = null }: any) {
  const speaker = persona || settings.getEffectivePersona();
  const ctxLines = buildContextLines(context, { contextFields: PROGRAMME_CONTEXT_FIELDS, steer: true });
  if (recap) ctxLines.push(`Already said on air recently (do not repeat these topics or phrasing):\n${recap}`);
  ctxLines.push(featureTask({ show, topic, plan, episodeBrief, speaker }));
  ctxLines.push('Solo segment: you are alone on the mic for this beat. Address the listener directly; NEVER address a co-host by name or ask them a question.');
  return djText({
    system: djSystem(speaker),
    prompt: decoratePrompt(ctxLines.join('\n'), { kind: 'programme-feature', recap, recentOpeners }),
    temperature: 0.95, topP: 0.92, repeatPenalty: 1.2, seed: randomSeed(),
    kind: 'generateProgrammeFeature',
    speaker,
  });
}

// ---------------------------------------------------------------------------
// GUEST-SHOW BEAT EXCHANGES — multi-voice intro/outro
// Same construction as generateBanter (per-call persona-id enum, whole
// exchange in one structured call, air-ready [{persona, text}] lines), but the
// framing is a show open / close rather than mid-show chat.
// ---------------------------------------------------------------------------

const MIN_EXCHANGE_LINES = 3;
const MAX_EXCHANGE_LINES = 5;

// The exchange's system prompt. Exported pure for the same reason as the solo
// task builders — the grounding rule has to be provably ON this path too. A
// guest open/close is the beat most likely to reach for a record ("wait till
// you hear what we've got"), and it had only the listener-messages clause.
//
// The station house rules land here as well (#1420): this prompt goes through
// neither renderDjPrompt nor agentPersonaPreamble, so without the explicit
// append an operator's TTS-tag or number-spelling rules reached every solo
// beat of the show and were silently dropped from the open and the close.
export function exchangeSystem({ host = null, show, castBlock, beatTask }: any): string {
  const lang = String(host?.language || '').trim() || 'English';
  // Primary language only, as in banter.ts: each line airs in its speaker's voice.
  const langClause = ` Everyone speaks ${lang} on air. ${settings.spokenProperNounDirective({ language: lang })}`;
  return `You write short on-air exchanges between the hosts of "${show.name}" on a personal internet radio station.

The cast (persona id — name (role): voice notes):
${castBlock}

Rules:
- ${MIN_EXCHANGE_LINES} to ${MAX_EXCHANGE_LINES} lines total, at least two speakers; the host carries the room.
- ${settings.castSpeakerIdRule()}
- Each speaker stays in THEIR OWN character per the voice notes.
- ${beatTask}
- Plain spoken words only: no stage directions, no asterisks, no emoji. No invented listener messages, callers, or events.
- ${onAirLocationGrounding()}
- ${impressionGroundingRule(host?.language)}
- ${PROGRAMME_GROUNDING_RULE}${langClause}${settings.castHouseRulesBlock()}`;
}

// The guest exchange's prompt lines, a pure builder for the same reason as
// introTask: the test renders what the model is actually sent. The intro is
// given the chosen subject while the plan is pending (#2321), and its producer
// note only alongside an angle, as the solo intro's planClause does.
export interface ExchangeContextArgs {
  beat: 'intro' | 'outro';
  show?: { name?: string; topic?: string | null } | null;
  plan?: { angle?: string | null; introNote?: string | null; outroNote?: string | null } | null;
  context?: Parameters<typeof buildContextLines>[0];
  recap?: string | null;
  recentOpeners?: string[] | null;
  episodeSubject?: string | null;
  episodeBrief?: EpisodeBrief | null;
}

export function exchangeContextLines({
  beat, show, plan = null, context = null, recap = null, recentOpeners = null, episodeSubject = null, episodeBrief = null,
}: ExchangeContextArgs): string[] {
  const ctxLines = buildContextLines(context, { contextFields: PROGRAMME_CONTEXT_FIELDS });
  if (stripEpisodeCta(show?.topic)) {
    ctxLines.push(isRussianShowName(show?.name)
      ? `Внутренняя справка о программе (только ориентир по музыке часа, НЕ пересказывай и НЕ зачитывай список жанров вслух): ${stripEpisodeCta(show?.topic)}`
      : `The show's brief: ${stripEpisodeCta(show?.topic)}`);
  }
  if (stripEpisodeCta(plan?.angle)) ctxLines.push(`Today's focus: ${stripEpisodeCta(plan?.angle)}`);
  else if (beat !== 'outro' && episodeSubject) ctxLines.push(namedSubjectLine(String(episodeSubject)));
  // The intro's producer note rides with the angle, as in the solo intro's
  // planClause: an opening that withheld the angle (preparationOpening) gets no
  // note written alongside it either.
  const note = beat === 'outro' ? plan?.outroNote : plan?.angle ? plan?.introNote : null;
  if (stripEpisodeCta(note)) ctxLines.push(`For this moment: ${stripEpisodeCta(note)}`);
  if (episodeBrief) ctxLines.push(episodeBriefPrompt(episodeBrief));
  if (recap) ctxLines.push(`Already said on air recently (do not repeat these topics or phrasing):\n${recap}`);
  if (recentOpeners?.length) ctxLines.push(`Recent opening words (start the first line differently): ${recentOpeners.join(' | ')}`);
  return ctxLines;
}

export async function generateProgrammeExchange({
  beat, show, plan = null, episodeBrief = null, host, guests,
  context = null, recap = null, recentOpeners = null, nextShowName = null, episodeSubject = null,
}: any) {
  const cast = [host, ...guests];
  const ids = cast.map((p: any) => p.id);
  const schema = z.object({
    lines: z.array(z.object({
      speaker: z.enum(ids as [string, ...string[]]).describe('the persona id of who says this line, from the cast list'),
      text: z.string().min(1).max(400).describe('the spoken line — one or two short conversational sentences, plain speech, no stage directions'),
    })).min(MIN_EXCHANGE_LINES).max(MAX_EXCHANGE_LINES).describe('the exchange, in air order — the host opens and closes it'),
  });

  // Briefs, not full souls — same reasoning as banter.ts castBlock: one entry
  // per cast member, and the block places people in the room rather than
  // handing each of them their whole character document.
  const castBlock = [
    `- ${host.id} — ${host.name} (HOST): ${stripEpisodeCta(soulBrief(host.soul)) || 'no notes'}`,
    ...guests.map((g: any) => `- ${g.id} — ${g.name} (GUEST): ${stripEpisodeCta(soulBrief(g.soul)) || 'no notes'}`),
  ].join('\n');

  const isRu = isRussianPersona(host);
  const beatTask = isRu
    ? (beat === 'outro'
      ? `Финал программы «${show.name}»: 2–5 коротких живых реплик. Вернитесь к вопросу выпуска естественным выводом; отличайте свою оценку от того, что действительно известно. Не выдумывайте итог, гостей, встречи, цитаты или события.${nextShowName ? ` Коротко назовите следующую программу «${nextShowName}».` : ''} Содержательную часть заканчивает последний спикер; не обещайте дальнейший эфир.`
      : `Начало программы «${show.name}»: 2–5 живых реплик. Назовите программу, представьте ведущего и соведущего по именам и естественно поставьте вопрос выпуска, не перечисляя жанры и не обещая конкретные треки, студийные сюжеты или гостей. Без приветствий по времени суток.`)
    : (beat === 'outro'
      ? `The show is wrapping up in the next few minutes: sign the episode off together — quick, natural wrap and thanks between hosts, without repeating opening metaphors.${nextShowName ? ` "${nextShowName}" is up next; the host may give it a quick nod. Music keeps playing after.` : ' The broadcast pauses after this show — simply say goodbye until the next programme, never say music keeps playing or moves to another room or hall.'}`
      : `This is the TOP of the show: name the programme, introduce the host and co-host by name, and set up what this episode is about. The guest(s) chip in as themselves. Tease what's coming without over-promising.`);

  const system = exchangeSystem({ host, show, castBlock, beatTask });

  const ctxLines = exchangeContextLines({
    beat,
    show,
    plan,
    episodeBrief,
    context,
    recap: isRu && beat === 'outro' ? null : recap,
    recentOpeners,
    episodeSubject,
  });

  const prompt = `${ctxLines.join('\n')}\n\nWrite the exchange.`;
  const kind = beat === 'outro' ? 'generateProgrammeOutroExchange' : 'generateProgrammeIntroExchange';
  const byId = new Map(cast.map((p: any) => [p.id, p]));
  const mapLines = (rawOut: any) => {
    const mapped = (rawOut?.lines || [])
      .map((l: any) => ({ persona: byId.get(l.speaker), text: String(l.text || '').trim() }))
      .filter((l: any) => l.persona && l.text);
    return isRu ? normalizeRuExchangeLines(mapped) : mapped;
  };

  const out = await djObject({
    system,
    prompt,
    schema,
    temperature: isRu ? 0.88 : 0.95,
    kind,
  });

  let lines = mapLines(out);
  if (isRu && lines.length) {
    const showNameLow = String(show?.name || '').trim().toLowerCase();
    const evalExchange = (ls: any[]) => {
      const joined = ls.map((l: any) => l.text).join('\n');
      const v = findRuSpeechViolations(joined, {
        recap,
        ignoreNames: [show?.name].filter(Boolean),
      });
      if (beat === 'intro' && showNameLow && !joined.toLowerCase().includes(showNameLow)) {
        v.push(`в открытии не названа программа «${show.name}»`);
      }
      const chatMentions = countRuChatMentions(ls);
      if (beat === 'intro' && chatMentions > 0) v.push('служебное приглашение попало в открытие шоу');
      if (beat === 'outro' && chatMentions > 0) v.push('служебное приглашение попало в содержание финала');
      if (beat === 'outro' && hasRuDoubleSignoff(ls)) {
        v.push('двойное прощание в двух репликах подряд (попрощаться должен только последний спикер)');
      }
      return v;
    };
    const violations = evalExchange(lines);
    if (violations.length) {
      const draftText = lines.map((l: any) => `${l.persona?.name || 'DJ'}: ${l.text}`).join('\n');
      try {
        const retried = await djObject({
          system,
          prompt: `${prompt}${ruSpeechRetryNote(violations, draftText)}`,
          schema,
          temperature: 0.85,
          kind,
        });
        const retryLines = mapLines(retried);
        if (retryLines.length) {
          const retryViolations = evalExchange(retryLines);
          if (shouldAcceptRuRetry(violations, retryViolations)) lines = retryLines;
        }
      } catch {
        // Keep sanitized first exchange on retry failure.
      }
    }
  }
  if (!completeProgrammeExchange(lines, host?.id)) return null;
  return lines;
}
