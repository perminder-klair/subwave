// Which prompts see the full calendar date (day of the month and the month)
// and which see only the weekday. One decision, made here for every writer.
//
// Models say whatever the prompt hands them. With "Day: Monday, 30 November"
// in every context block, a Greek station aired the full date in 12 links and
// a handoff greeting in one day, against a house rule asking for it only in
// the hourly time check. A rule in the persona cannot outweigh a fact the
// prompt supplies every time, so the fact is withheld instead: the hourly
// check is the one spoken writer that is handed the date, and every other
// spoken line (links, intros, idents, sign-offs, handoff greetings, ad-libs,
// banter, programme beats and plan, segments) gets the weekday and the season.
//
// Exempt, because the date is their subject:
// - a skill whose subject is the date (`DATE_SUBJECT_SKILLS`: curiosity's "on
//   this day", album-anniversary). Keyed by kind in code, not read from the
//   skill's files, for the reason abstain-policy.ts gives: state/skills is
//   seeded once, so an upgraded station keeps its old SKILL.md. An operator
//   settles it per skill with a `fullDate: true|false` frontmatter line, which
//   wins. The autonomous director, which offers many skills in one prompt,
//   gets the weekday; a date-subject skill's own tool data carries the date
//   (segment-tools.ts withSkillDate), so the date arrives only when that skill
//   is used.
// - operator-facing prompts nobody hears (`operator`: the say suggestions).
//
// Tool data keeps its own dates (a feed item's `published` day, the weather
// forecast's days): those are facts the skill fetched, not this block.
//
// The year was never in the block, so "full" here is weekday, day and month,
// byte-identical to the block every writer had before.

import { declaredBool } from '../skills/abstain-policy.js';

export type DateDetail = 'full' | 'weekday';

// Prompt writers handed the full date. Everything else, including a writer
// that names nothing, gets the weekday: a new spoken prompt that forgets to
// ask must not bring the date back.
const FULL_DATE_WRITERS: ReadonlySet<string> = new Set(['hourly-check', 'operator']);

export function dateDetailFor(writer?: string | null): DateDetail {
  return writer && FULL_DATE_WRITERS.has(writer) ? 'full' : 'weekday';
}

const DATE_SUBJECT_SKILLS: ReadonlySet<string> = new Set(['curiosity', 'album-anniversary']);

export interface DatedSkill {
  kind?: unknown;
  config?: Record<string, unknown> | null;
}

/** Whether a skill's subject is the date: its own prompt and tool data carry it. */
export function skillWantsFullDate(cap: DatedSkill | null | undefined): boolean {
  const operator = declaredBool(cap?.config?.fullDate);
  if (operator !== undefined) return operator;
  return DATE_SUBJECT_SKILLS.has(String(cap?.kind ?? ''));
}

/** The date detail of a prompt written for one skill. */
export function skillDateDetail(cap: DatedSkill | null | undefined): DateDetail {
  return skillWantsFullDate(cap) ? 'full' : 'weekday';
}
