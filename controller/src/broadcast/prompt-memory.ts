import { VOICE_KINDS, DEDUPE_KINDS } from './queue/kinds.js';
import { stripDateSentences } from './date-phrases.js';
import { stripClockSentences } from './clock-phrases.js';

// Pure selection policy for the speech memory injected into DJ prompts. The
// booth log is station-wide; editorial continuity belongs to the current
// session, whose turns are stamped only after speech reaches air.

export interface PromptMemoryTurn {
  t: string;
  role: string;
  kind: string;
  text: string;
  meta?: { personaId?: string; personaName?: string; verbatim?: boolean; [k: string]: unknown };
}

// Words the station aired that no model wrote (#1908): a RAW POST /dj/say (the
// admin Say box, MCP's subwave_dj_announce and Connect agents all reach it) and
// a jingle's own script, which the on-demand play exists to air as an
// announcement. The turn still lands in the session, so the booth, GET /session
// and the booth carry show it, and djLog keeps its line; no prompt reads it.
// Negative context is still context: listed under "already said, do not
// repeat", an operator's emergency notice became the next banter's topic. The
// session's two prompt readers, promptMemoryEntries() below and
// session.windowMessages(), both ask withheldFromPrompts().
export const VERBATIM_META = { verbatim: true } as const;

// A line the operator stopped mid-way (#2759, session.cutSpokenTurn) is withheld
// the same way: listeners heard only its start, so no later line may lean on it.
export function withheldFromPrompts(turn: { meta?: { verbatim?: unknown; cut?: unknown } | null } | null | undefined): boolean {
  return turn?.meta?.verbatim === true || turn?.meta?.cut === true;
}

// A mid-show host change (session.refreshHost: the operator moved the live
// show to another persona) keeps the editorial session, so the lines the
// previous host aired stay in it. Offered to the new host they read as a
// guest's words at best and as the station's voice at worst: the previous
// host's greeting naming the show before sat in a new host's "You said these
// things on-air recently" block, every ident by the new host then aired
// "with" the previous host, and each one fed the next prompt as the new
// host's own words. So the change is a prompt-memory boundary for spoken lines, the way a
// show handoff is: before the LATEST change, a line attributed to anyone but
// the current host (`meta.personaId`, which every automatic host path stamps)
// is withheld, so an A -> B -> A change keeps A's first lines and never B's.
// An unattributed line (a legacy turn, a caller that stamps no speaker) stays,
// as before: nothing says whose it was, and a recovered session's memory must
// not empty itself on a host repair. Should such a line name the previous
// host, the spoken-line guard (util/host-name-policy.ts) still keeps that
// name off the air.
// The turns stay in session.json, the booth and djLog; only prompts lose them.
// The change is the scenario turn refreshHost() writes, stamped
// `meta.hostChange`; a session persisted before the stamp is recognised by
// that turn's fixed wording. Both prompt readers, promptMemoryEntries() and
// session.windowMessages(), ask heldByHostChange().
export const HOST_CHANGE_META = 'hostChange';
const LEGACY_HOST_CHANGE = /^Host changed from .+ to .+ while the show continues\.$/;

function isHostChange(turn: { role?: unknown; kind?: unknown; text?: unknown; meta?: Record<string, unknown> | null } | null | undefined): boolean {
  if (turn?.role !== 'event' || turn?.kind !== 'scenario') return false;
  return turn.meta?.[HOST_CHANGE_META] === true
    || (typeof turn.text === 'string' && LEGACY_HOST_CHANGE.test(turn.text));
}

// Whether the turn at `index` of `turns` is held from prompts by a later host
// change. `personaId` is the session's current host.
export function heldByHostChange(
  turns: readonly ({ role?: unknown; kind?: unknown; text?: unknown; meta?: Record<string, unknown> | null } | null | undefined)[],
  personaId: string | null,
): (index: number) => boolean {
  let last = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (isHostChange(turns[i])) { last = i; break; }
  }
  if (last < 0) return () => false;
  return (index) => {
    if (index >= last) return false;
    const turn = turns[index];
    if (turn?.role !== 'segment') return false;
    const speakerId = turn.meta?.personaId;
    return typeof speakerId === 'string' && speakerId !== '' && speakerId !== personaId;
  };
}

export interface PromptMemoryEntry {
  t: string;
  kind: string;
  message: string;
  /** The words as aired, without a guest's attribution label (`message` carries it). */
  line?: string;
  // Not words that aired: HOURLY_CHECK_STRIPPED in place of a line memory
  // withheld whole. A recap shows it; the openers lists skip it.
  standIn?: true;
}

// The recap's line for an hourly check whose every sentence stated the date
// or the time.
export const HOURLY_CHECK_STRIPPED = '(the top-of-the-hour time check aired here; its words are withheld)';

// `personaId` is the session's OWN persona. A foreign speaker is either the
// mic-pass sign-off or a guest co-host, treated differently below.
export function promptMemoryEntries(
  turns: readonly PromptMemoryTurn[],
  personaId: string | null = null,
): PromptMemoryEntry[] {
  const out: PromptMemoryEntry[] = [];
  const held = heldByHostChange(turns, personaId);
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (turn?.role !== 'segment') continue;
    if (withheldFromPrompts(turn)) continue;
    if (held(i)) continue;
    // recover() validates the array but not each turn, and getDjRecap() runs
    // synchronously inside request/DJ routes: a hand-edited state file must
    // not turn into a 500.
    const aired = typeof turn.text === 'string' ? turn.text.trim() : '';
    let text = promptMemoryText(aired);
    // An hourly check that only stated the date or the time strips to
    // nothing, but that it aired is still news to the next prompt (the recap's
    // "[hourly]" line says the time check is done). A stand-in line keeps
    // that, marked so the openers list never offers it as a way a line began.
    const stoodIn = !text && Boolean(aired) && turn.kind === 'hourly-check';
    if (stoodIn) text = HOURLY_CHECK_STRIPPED;
    if (!text) continue;
    const speakerId = turn.meta?.personaId;
    const foreign = Boolean(speakerId) && speakerId !== personaId;
    // The sign-off is the OUTGOING DJ's last line but lands in the session that
    // just started, so feeding it back is the cross-show bridge #1479 closes.
    // It stays in djLog and windowMessages(), which name its real speaker.
    if (foreign && turn.kind === 'handoff') continue;
    // Everything else foreign is a guest co-host. Carry the attribution so the
    // recap doesn't hand the host a guest's words as their own.
    const speaker = foreign ? (turn.meta?.personaName || 'another host') : null;
    const standIn = stoodIn ? { standIn: true as const } : {};
    out.push(speaker
      ? { t: turn.t, kind: turn.kind, message: `${speaker}: ${text}`, line: text, ...standIn }
      : { t: turn.t, kind: turn.kind, message: text, ...standIn });
  }
  return out.reverse();
}

// Shared recap policy. Callers supply the live DJ behaviour values; rendering
// can differ, but line count, lookback, kinds, dedupe and truncation cannot.
export function promptRecapEntries(
  entries: readonly PromptMemoryEntry[],
  { limit, withinMinutes, maxChars }: { limit: number; withinMinutes: number; maxChars: number },
  now = Date.now(),
): PromptMemoryEntry[] {
  if (limit <= 0 || withinMinutes < 0 || maxChars < 1) return [];
  const cutoff = now - withinMinutes * 60_000;
  const kinds = new Set<string>();
  const picked: PromptMemoryEntry[] = [];
  for (const entry of entries) {
    if (!VOICE_KINDS.has(entry.kind)) continue;
    const at = Date.parse(entry.t);
    if (!Number.isFinite(at) || at > now) continue;
    if (at < cutoff) break;
    if (DEDUPE_KINDS.has(entry.kind)) {
      if (kinds.has(entry.kind)) continue;
      kinds.add(entry.kind);
    }
    const message = typeof entry.message === 'string' ? entry.message.replace(/\s+/g, ' ').trim() : '';
    if (!message) continue;
    picked.push({ ...entry, message: message.length > maxChars ? message.slice(0, maxChars - 1) + '…' : message });
    if (picked.length >= limit) break;
  }
  return picked;
}

// An aired line as prompt memory may replay it: every sentence that states a
// calendar date gone (date-phrases.ts), because only the hourly check is
// handed the date (date-policy.ts) and a model copies a date it is shown word
// for word; and every sentence that states a clock time (clock-phrases.ts),
// because a time replayed from an earlier line is stale and a model copies it
// over the reading it was given, or the ban it was given (#2763). The one
// strip both prompt readers apply: promptMemoryEntries() above (so the recap
// and the openers lists) and session.windowMessages(). '' when nothing is
// left; the caller drops the line.
export function promptMemoryText(text: string): string {
  return stripClockSentences(stripDateSentences(text));
}
