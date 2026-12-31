// The shared "right now" context block + narrative-variety helpers. Used by
// every generate* script, by matchRequest, and by the segment director
// (skills/_agent.js) — so they all show the model the same picture of the moment.
import { CONTEXT_FIELDS, type ContextField } from '../../../schemas/skill.js';
import { steerClause } from '../../../schemas/steer.js';
import { activeSteer } from '../../../settings/persona.js';
import { kindOpenersFor } from '../../../broadcast/kind-openers.js';

import { speakClockAllowed } from '../../../broadcast/clock-policy.js';
import { writingForLater } from '../../../broadcast/placed-line.js';
import { spokenContext } from '../../../settings.js';
import { dateDetailFor, fullDateText, type DateDetail } from '../../../broadcast/date-policy.js';

// Narrative angles per call type. One is picked at random and injected into the
// user prompt as "Tone for this segment:" so consecutive generations don't fall
// back to the same shape. Only the generate* callers consume these — the segment
// director gets its variety from its CAPABILITIES descriptions. Add freely — the
// more variety here, the less the DJ repeats itself.
export const ANGLES = {
  intro: [
    'Open with one specific image from right now (the time, the day, the season, the light) and slide into the track.',
    'Mention the artist in passing — one detail (era, scene, mood) — not a full title-and-artist back-announce.',
    'Skip the introduction entirely and start mid-thought, as if continuing a conversation.',
    'React to the request itself — what kind of request it is, what mood it suggests — before mentioning the track.',
    'Use a short personal observation about the moment (Tuesday energy, the slow drift of the afternoon, etc.) as the doorway.',
    'Lean into contrast: how this track sits against the time of day or the mood of the moment.',
    'Just say one true sentence and let the music start.',
  ],
  // Links are FORWARD-LOOKING — they introduce the track now starting and never
  // back-announce the previous one (it may not be what actually aired just
  // before this; see generateLink + dj-agent linkClause). So every angle here is
  // about the track coming on or the moment, never "that was…". Keep them varied
  // so the opener doesn't settle into one shape ("here's…", "coming up…").
  link: [
    'Open mid-thought, as if you never stopped talking — skip "here\'s" / "this is" / "coming up" entirely.',
    // No "the hour" here: a link is written one track before it airs, so a
    // clock reference is stale on air (issue #864) — the air-time clock, when
    // known, reaches the model through the event/prompt clause instead. No
    // "the weather" either: it isn't in the link context (issue #471), so the
    // model would only invent it.
    'Lead with one specific image from right now — the light, the day, the season — and let the track answer it.',
    'Drop one detail about the track now starting (its era, its scene, how its first seconds feel), woven into a sentence, not announced like a title card.',
    'Make one small, true observation that has nothing to do with music, then let the song pick it up.',
    'Name the artist only in passing, folded into a thought — never "this is X by Y".',
    'Pose a tiny question or thought and let the track be the answer.',
    'Acknowledge what this point in the day might feel like for a listener, using only the supplied current context, then ease in.',
    'Say one honest sentence about how this track lands right now, and get out of the way.',
    'React to the shift in the room as it comes on — how it lifts, settles, darkens, or opens things up.',
  ],
  station_id: [
    'Plain ident — say the station name and the DJ name, nothing else.',
    'Anchor the ident to the current moment (a Tuesday afternoon, a quiet evening, the slow part of Sunday).',
    'Make it a near-aside: like someone reminding themselves where they are.',
    'Open with the time of day, then drop the station name in the middle of the sentence.',
    'One small observation about the station itself — its scale, its late hours, its one-room intimacy — with the name woven in.',
    'Address the listener directly for once — wherever they are, whatever they\'re doing, they found the right place.',
    'Say it like a signature at the bottom of a letter — brief, warm, done.',
    'Fold the ident into a quiet promise of what the next stretch holds — more of this, whatever this is.',
  ],
  // No light, dark, season or weather: HOURLY_NO_WEATHER_RULE bans them (#2056).
  // Nobody asking either: NO_REQUEST_CLAUSE bans that (#2644).
  hourly: [
    'State the time as a small fact, then anchor it with one observation about the day.',
    'Treat the hour mark like a quiet check-in, not a bulletin.',
    'Open with where in the day we are (mid-afternoon lull, evening getting started, etc.) before the actual time.',
    'Just one short sentence that happens to mention the time.',
    'Acknowledge what kind of listener might be tuning in at this exact hour, without naming them.',
    'Note what this hour usually means — the kettle hour, the last-push hour, the winding-down hour — then land the time inside it.',
    'Mark the hour as a small milestone in the day: one down, or one to go, or the halfway point.',
    'Mention the time in passing — offhand, unbothered.',
    'Let the hour prompt a tiny aside about how fast or slow the day is moving, time folded in.',
  ],
};

// Uniform random, but never the same entry twice running for a key — on an
// aggressive station (3 idents/hour) a ~20% consecutive-repeat chance made the
// segment shape audibly settle. The opener blocklist only guards first words;
// this guards the whole framing.
//
// One picker for both callers rather than two copies of the same four lines:
// the hourly time wording (#1602) needs exactly this rule, and the rule is the
// interesting part — a plain random pick repeats often enough to be heard.
const lastPickIdx = new Map<string, number>();

function pickVaried<T>(key: string, list: readonly T[] | null | undefined): T | null {
  if (!list || list.length === 0) return null;
  let idx = Math.floor(Math.random() * list.length);
  if (list.length > 1 && idx === lastPickIdx.get(key)) idx = (idx + 1) % list.length;
  lastPickIdx.set(key, idx);
  return list[idx];
}

function pickAngle(kind: string): string | null {
  return pickVaried<string>(`angle:${kind}`, (ANGLES as any)[kind]);
}

// Which wording of the rounded time the hourly check announces (#1602). The
// time itself is the code's — `time.ts` builds the band, every form in it says
// the same rounded time, and the prompt still dictates the ONE string this
// returns. Picking here rather than listing the band in the prompt is
// deliberate: a time clause that offers the model options is the latitude
// #1282 removed, and a model handed a list leans on its first entry anyway,
// which is the repetition being fixed.
export function pickTimePhrase(options: readonly string[] | null | undefined) {
  return pickVaried('time-phrase', options);
}

export function randomSeed() {
  return Math.floor(Math.random() * 1_000_000_000);
}

// The "right now" fields buildContextLines can emit — the vocabulary every
// per-skill / per-generator context allowlist is drawn from (issue #471). Order
// is the order the lines are emitted in. Keep in sync with the guards below.
//
// Homed in the shared skill schema and re-exported here: the admin skill editor
// renders one chip per entry and used to carry its own hand-maintained copy, so
// a new field meant editing this list and a web file that nothing linked to it.
export { CONTEXT_FIELDS };

// Normalise a contextFields spec (array | comma-string | null/undefined) to a
// Set of known field keys, or `null` meaning "every field" — the back-compat
// default for callers that pass nothing. `all` / `*` is an explicit "every
// field" too. Unknown tokens are dropped silently, so a typo in a SKILL.md
// just narrows the block rather than crashing the tick.
function normalizeContextFields(spec?: string | readonly string[] | null): Set<string> | null {
  if (spec == null) return null;
  const raw = Array.isArray(spec) ? spec : String(spec).split(',');
  const out = new Set<string>();
  for (const tok of raw as readonly string[]) {
    const k = String(tok).trim().toLowerCase();
    if (!k) continue;
    if (k === 'all' || k === '*') return null;
    if ((CONTEXT_FIELDS as readonly string[]).includes(k)) out.add(k);
  }
  return out;
}

// The operator's steer as one prompt line, or ''. Read from settings at the
// context's own instant and NEVER carried on the context object: GET
// /now-playing returns that object to every listener.
export function steerLine(context: any): string {
  const at = Date.parse(context?.at ?? '');
  return steerClause(activeSteer(Number.isFinite(at) ? at : Date.now())?.prompt).trim();
}

// The context block's day line: the weekday and the season, plus the day,
// month and year for a prompt given the full date (broadcast/date-policy.ts).
// The full date is date-policy.ts fullDateText, the same words a date-subject
// skill's `today` carries; a context missing the day or month gets the
// weekday line.
export function englishDateLine(date: any, detail: DateDetail): string {
  const full = detail === 'full' ? fullDateText(date) : null;
  return full ? `Day: ${full} (${date.season})` : `Day: ${date.dayLabel} (${date.season})`;
}

// The part of the day a prompt may name: a station ident's coarse phrase, with
// "late at night" before 05:00 so the small hours don't read as morning.
export function promptDaypart(clock: any): string | null {
  return (clock?.isLateNight ? 'late at night' : clock?.spokenDaypart) || null;
}

export function buildContextLines(
  context: any,
  { recentTracks, contextFields, steer = false, date = dateDetailFor(null), clockReading = true }: {
    recentTracks?: any[];
    contextFields?: string | readonly string[] | null;
    // How much of the date the prompt sees (broadcast/date-policy.ts): the
    // weekday unless the caller's writer is given the full date. Ask the
    // policy; never pass 'full' by hand.
    date?: DateDetail;
    // The operator's steer, opted into by the links and segments a steer leans
    // (a song intro, a segment, banter, a programme feature) and by nothing
    // else. Never a prompt built around a listener's own words, whose output
    // goes straight back to that listener, nor anything whose output is kept
    // past the steer (the programme plan, published as the episode angle).
    steer?: boolean;
    // false withholds the clock reading and keeps its tags, as a station with
    // the clock off does: for a line that must not state a time (a handoff).
    clockReading?: boolean;
  } = {},
) {
  // `allow === null` means no gating (every field) — the historical behaviour
  // for callers that don't pass contextFields.
  const allow = normalizeContextFields(contextFields);
  const on = (f: ContextField) => allow === null || allow.has(f);
  const lines: string[] = [];
  if (typeof context?.episodeEditorial === 'string' && context.episodeEditorial) lines.push(context.episodeEditorial);
  // Not behind a context field: an operator's steer is not something a skill
  // opts out of.
  const steerText = steer ? steerLine(context) : '';
  if (steerText) lines.push(steerText);
  if (on('date') && context?.date) {
    lines.push(englishDateLine(context.date, date));
  }
  if (on('clock') && context?.clock) {
    const tags: string[] = [];
    // "before dawn" in the small hours ahead of first light, else "after dark"
    // (util/daylight-policy.ts); a clock without the word is an older reading.
    if (context.clock.isDark) tags.push(context.clock.darkness === 'before dawn' ? 'before dawn' : 'after dark');
    if (context.clock.isWeekend) tags.push('weekend');
    if (context.clock.isLateNight) tags.push('late night');
    // No 'commute hour' tag: stapling it to every spoken segment (alongside the
    // drive-time period label) made the DJ read as a traffic-report station for
    // two hours a day. isCommute still gates commute-window skills and the
    // energy pacing in code (context.ts) — it just isn't prompt fodder anymore.
    // `display` follows the operator's locale (en-US → "1:05 pm") — the model
    // speaks whatever clock shape it sees, so raw 24-hour hhmm here put
    // "thirteen oh five" on air for AM/PM stations. hhmm kept as fallback for
    // callers that build a bare clock object.
    //
    // With the clock switched off (broadcast/clock-policy.ts) the numerals go
    // but the tags stay: they are daypart colour rather than a clock reading,
    // and isDark is what stops the DJ describing daylight after sunset. The
    // heading moves with them, because "Local time:" carrying no time reads as
    // a bug rather than as a setting.
    // A line placed in the queue airs later than it is written
    // (broadcast/placed-line.ts): its clock reading would be wrong by then,
    // so it gets the tags alone, as a station with the clock off does.
    if (!clockReading || !speakClockAllowed() || writingForLater()) {
      if (tags.length) lines.push(`Vibe: ${tags.join(' · ')}`);
    } else {
      lines.push(`Local time: ${context.clock.display || context.clock.hhmm}${tags.length ? ' · ' + tags.join(' · ') : ''}`);
    }
  }
  if (on('time') && context?.time) {
    // The internal period key ("early-morning", "drive-time") never reaches a
    // model: it is a mood-schedule bucket with fixed hours, and the DJ spoke it
    // ("early" at 08:00, #2410). The time of day is promptDaypart's.
    //
    // A show's pinned mood overrides the autonomous mood chain (context.ts),
    // but the daypart vibe ("wind down") was still riding into every script
    // prompt and pulling the talk against the show's brief — a high-energy
    // evening show kept mellowing out. With a mood pinned, keep the time of
    // day (the clock is real) and stand the vibe down; the show line below
    // carries the tone instead.
    const daypart = promptDaypart(context?.clock);
    const vibe = context?.activeShow?.moods?.length ? null : context.time.vibe;
    if (daypart) lines.push(`Time of day: ${daypart}${vibe ? ` (${vibe})` : ''}`);
    else if (vibe) lines.push(`Time of day: ${vibe}`);
  }
  // A place the operator withholds (#2099) leaves the reading unattributed.
  const weather = spokenContext(context)?.weather;
  if (on('weather') && weather && weather.condition && weather.condition !== 'unknown') {
    // Spoken form ("24 degrees Celsius"), not display form ("24°C") — the
    // model echoes whatever unit shape the prompt uses, and a °F/°C echo
    // reaches TTS as "seventy-six F" (issue #963). The speech-text normalizer
    // is the backstop; this stops the most common case at the source.
    const unitWord = (weather.tempUnit || 'C') === 'F' ? 'Fahrenheit' : 'Celsius';
    const heading = 'location' in weather ? `Weather in ${weather.location}` : 'Weather';
    // The forecast's own wording when known ("mainly clear"), else the coarse
    // condition word.
    const sky = typeof weather.detail === 'string' && weather.detail ? weather.detail : weather.condition;
    lines.push(`${heading}: ${sky}${weather.temp != null ? `, ${weather.temp} degrees ${unitWord}` : ''}`);
  }
  if (on('festival') && context?.festival) {
    const note = context.festival.description ? ` — ${context.festival.description}` : '';
    lines.push(`Festival: ${context.festival.name}${note}`);
  }
  if (on('show') && context?.activeShow) {
    const topic = context.activeShow.topic ? ` — ${context.activeShow.topic}` : '';
    // A programme episode's angle (set by the producer plan, riding on
    // getFullContext) keeps mid-show links and segments on today's line, not
    // just the standing brief.
    const angle = context.activeShow.episodeAngle ? ` Today's episode angle: ${context.activeShow.episodeAngle}.` : '';
    // The pinned moods already steer the pick pool via dominantMood, but the
    // talk prompts never saw them — say them here so the delivery follows the
    // show's brief, not the hour's default.
    const showMoods: string[] = context.activeShow.moods ?? [];
    const mood = showMoods.length
      ? ` Its mood is ${showMoods.join(' / ')} — let that set the tone, not the time of day.`
      : '';
    lines.push(`On now: the show "${context.activeShow.name}"${topic}.${angle}${mood} Stay loosely on its theme.`);
  }
  if (on('listeners') && context?.listeners?.count != null) {
    const n = context.listeners.count;
    lines.push(n === 0
      ? `No one is tuned in right now.`
      : `Listeners tuned in right now: ${n}.`);
  }
  if (recentTracks && recentTracks.length) {
    const list = recentTracks.slice(0, 5).map((t: any) => `"${t.title}" by ${t.artist || 'unknown'}`).join('; ');
    lines.push(`Recently played (do not mention these artists or titles): ${list}`);
  }
  return lines;
}

// Append rotating angle + recap + opener blocklist to the user prompt.
// `kindOpeners` asks for the same-kind list too (broadcast/kind-openers.ts):
// the short frames the last few lines of THIS segment kind (`of`, a session
// kind such as 'station-id') opened on, kept however much other speech aired
// since. `label` names the segment ("station IDs"), `note` is its own reminder
// (an ident must still carry the station name); `openers` overrides the
// session's frames and is used as given (kindOpenersFor() filters and caps the
// session's). No frames, no section.
export interface KindOpeners { of: string; label: string; openers?: readonly string[] | null; note?: string }

export function decoratePrompt(
  prompt: string,
  { kind, recap, recentOpeners, kindOpeners = null }: { kind: string; recap?: string | null; recentOpeners?: string[] | null; kindOpeners?: KindOpeners | null },
) {
  const out: string[] = [prompt];
  const angle = pickAngle(kind);
  if (angle) out.push(`\nTone for this segment: ${angle}`);
  if (recap) out.push(`\nYou said these things on-air recently (do not repeat phrasing or topics):\n${recap}`);
  if (recentOpeners && recentOpeners.length) {
    const list = recentOpeners.slice(0, 6).map((o: string) => `"${o}…"`).join(', ');
    out.push(`\nDo not start your line with any of these openers (vary the first words): ${list}`);
  }
  const frames = kindOpeners ? (kindOpeners.openers ?? kindOpenersFor(kindOpeners.of)) : [];
  if (kindOpeners && frames.length) {
    const list = frames.map((o) => `"${o}…"`).join(', ');
    out.push(`\nRecent ${kindOpeners.label} opened like this — start differently and don't reuse their frame: ${list}${kindOpeners.note ? ` ${kindOpeners.note}` : ''}`);
  }
  return out.join('\n');
}
