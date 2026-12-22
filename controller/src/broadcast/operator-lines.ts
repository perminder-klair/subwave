// The operator's on-air presses as booth lines. Each press that lands writes
// one session turn, `role: 'event'`, `kind: 'operator'`, so a console or a
// listener booth reading GET /session can say what happened ("Skipped by the
// operator") rather than show a track ending early for no stated reason.
//
// The rules:
//   * One line per press that LANDED. A skip writes it once the mixer skipped,
//     a jingle once it is queued for the next safe boundary, a sound effect
//     once played, a takeover once set. A press that puts speech on air (say,
//     segment, skill) writes it when that speech airs: the route runs inside
//     withOperatorPress(), the first line the station accepts inside the scope
//     carries the press (claimOperatorPress, at the queue's three ways in), and
//     queue.onSpoken() writes the line beside the spoken one, with its airedAt.
//     A line that never airs (refused, superseded, dropped at the boundary)
//     writes nothing.
//     A press the station refuses writes nothing, with one exception, the
//     targeted skip that arrived too late: the operator meant to end a track
//     and it played on, and that is worth saying.
//   * `role: 'event'` on purpose. Clients older than this line draw an event
//     turn as a quiet system line or leave it out (web/lib/sessionFeed.ts
//     turnClass, the desktop's Booth kindOf); `segment` would draw it as the
//     host speaking, and `dj` as the host's own pick note.
//   * Words a listener-facing feed can carry. GET /session is public, so the
//     text names no person and no token (S6 adds who on an admin read), no
//     skill (skills stay off public reads): a track's title and artist and a
//     show's name, which the feed already shows, and a sound effect's name,
//     which is new to it (the old `sfx` turn never reached the feed). Effect
//     names are station production assets, kept on purpose.
//   * Stamped verbatim (prompt-memory.ts VERBATIM_META): no model wrote it,
//     and as a user turn in windowMessages() the agent would read a skip as an
//     instruction. So nothing the AI is handed changes.
//   * `meta.action` says which press it was, for a console that wants its own
//     words or an icon. `meta.airedAt` rides on a skip (the cut is the moment
//     it landed) and on a spoken press (the spoken line's own stamp, absent
//     when the mixer did not measure it), so a listener surface holds the line
//     until its buffer reaches the moment, as it does for spoken lines. A
//     jingle, an effect or a takeover has no such moment and shows at once.
//   * Carried across a show roll like the host's lines (booth-carry.ts), so a
//     takeover's own line survives the roll it causes.
//   * Queue edits (S2): play next, a move up or down, a remove, a clear. Each
//     names the track it moved or removed, which the public /state queue
//     already lists, and a clear only its count. Written once the edit landed;
//     a refused or stale edit writes nothing.
//   * Queueing (POST /dj/queue-track, POST /dj/queue-block): "Queued by the
//     operator" with the track, or a block's label and how many tracks of it
//     queued, which the public /state queue already lists (`block.label`).
//     Written once push() took it; a track the never-play list refused, or a
//     block it refused whole, writes nothing.
//   * A transition ask (POST /dj/seam/ask, #2511): the effect asked for and
//     the track it rides, which the public /state queue already lists, or
//     that the ask was cleared. An ask ahead of the next track names its seam
//     by the track it rides ("into" or "out of" it), never as "the next
//     track". Written once the ask is set on the track; the drain may still
//     take the gesture back, which the seam record says.
//   * No station-mode switch. When and why the mode changed is operator
//     activity, kept on the admin GET /dj/mode alone (broadcast.md, the
//     station mode); a public line would publish its change record.

import { AsyncLocalStorage } from 'node:async_hooks';
import { actorName } from '../access/actor.js';
import * as session from './session.js';
import { VERBATIM_META } from './prompt-memory.js';
import type { DjSegmentType, SkipRefusalReason } from '../schemas/dj.js';

export const OPERATOR_TURN_KIND = 'operator';

export const OPERATOR_ACTIONS = [
  'skip', 'skip-refused', 'jingle', 'sfx', 'say', 'drop', 'mic', 'segment', 'skill', 'takeover-start', 'takeover-end',
  'play-next', 'move', 'remove', 'clear', 'fade', 'queue', 'transition',
] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];

/** POST /dj/segment's types, in a listener's words. Keyed on the one list
 *  (schemas/dj.ts DJ_SEGMENT_TYPES), so a new type without a label does not
 *  compile (#2485). */
export const SEGMENT_LABELS: Record<DjSegmentType, string> = {
  'station-id': 'Station ID',
  hourly: 'Time check',
  link: 'Link',
  banter: 'Banter',
  'programme-intro': 'Programme intro',
  'programme-feature': 'Programme feature',
  'programme-outro': 'Programme outro',
};

/** Why a skip did not land, in a listener's words. */
const SKIP_REFUSED_LINES: Record<SkipRefusalReason, string> = {
  'track-changed': 'A skip from the operator arrived after that track had ended, so nothing was skipped',
  'jingle-on-air': 'A skip from the operator arrived as a jingle took over, so nothing was skipped',
  'bed-on-air': 'A skip from the operator arrived as the track ended into a bed, so nothing was skipped',
  'break-on-air': 'A skip from the operator arrived as the track ended into a break, so nothing was skipped',
  'programme-paused': 'A skip from the operator arrived while the programme was paused, so nothing was skipped',
};

const quoted = (track: { title?: string | null; artist?: string | null } | null | undefined): string => {
  const title = track?.title?.trim();
  if (!title) return '';
  const artist = track?.artist?.trim();
  return artist ? `"${title}" by ${artist}` : `"${title}"`;
};

const withTrack = (lead: string, track: TrackName | null | undefined): string => {
  const what = quoted(track);
  return what ? `${lead}: ${what}` : lead;
};

export type OperatorPress =
  | { action: 'skip'; track?: { title?: string | null; artist?: string | null } | null }
  | { action: 'skip-refused'; reason: SkipRefusalReason }
  | { action: 'jingle' }
  | { action: 'sfx'; name: string }
  | { action: 'say' }
  | { action: 'drop' }
  | { action: 'mic' }
  | { action: 'segment'; type: DjSegmentType }
  | { action: 'skill' }
  | { action: 'takeover-start'; show: string | null }
  | { action: 'takeover-end' }
  | { action: 'play-next'; track?: TrackName | null }
  | { action: 'move'; direction: 'up' | 'down'; track?: TrackName | null }
  | { action: 'remove'; track?: TrackName | null }
  | { action: 'clear'; removed: number }
  | { action: 'fade'; track?: TrackName | null }
  | { action: 'queue'; track?: TrackName | null; block?: { label: string; size: number } | null }
  // `ahead`: the ask is on a track behind the next one, so the line does not
  // call its target "the next track".
  | { action: 'transition'; effect: TransitionAskWord | null; side: 'entry' | 'exit'; track?: TrackName | null; ahead?: boolean };

/** The effects an operator can ask for, in a listener's words. */
type TransitionAskWord = 'sweep' | 'washout' | 'blend' | 'dissolve' | 'chop' | 'loop' | 'normal';
const TRANSITION_WORDS: Record<TransitionAskWord, string> = {
  sweep: 'Sweep', washout: 'Washout', blend: 'Blend', dissolve: 'Dissolve', chop: 'Chop', loop: 'Loop', normal: 'Plain crossfade',
};

type TrackName = { title?: string | null; artist?: string | null };

/** The line's text. Pure, so the words are pinned in one place. */
export function operatorLineText(press: OperatorPress): string {
  switch (press.action) {
    case 'skip': {
      const what = quoted(press.track);
      return what ? `Skipped by the operator: ${what}` : 'Skipped by the operator';
    }
    case 'skip-refused': return SKIP_REFUSED_LINES[press.reason];
    case 'jingle': return 'Jingle queued by the operator';
    case 'sfx': return press.name ? `Sound effect played by the operator: ${press.name}` : 'Sound effect played by the operator';
    case 'say': return 'A line put on air by the operator';
    case 'drop': return 'A voice drop put on air by the operator';
    case 'mic': return 'The operator went live on the mic';
    // The fallback guards only a press restored from disk (a held clip's meta)
    // naming a type a later release removed; the type system covers the rest.
    case 'segment': return `${SEGMENT_LABELS[press.type] ?? 'Segment'} fired by the operator`;
    case 'skill': return 'Segment run by the operator';
    case 'takeover-start': return `Takeover started by the operator: ${press.show || 'Default programming'}`;
    case 'takeover-end': return 'Takeover ended by the operator, back to the weekly schedule';
    case 'play-next': return withTrack('Moved to play next by the operator', press.track);
    case 'move': return withTrack(`Moved ${press.direction} the queue by the operator`, press.track);
    case 'remove': return withTrack('Removed from the queue by the operator', press.track);
    case 'fade': return withTrack('Faded out by the operator', press.track);
    case 'transition': {
      const into = press.side === 'entry' ? 'into' : 'out of';
      const ahead = press.ahead ? quoted(press.track) : '';
      if (ahead) {
        if (press.effect == null) return `Transition ${into} ${ahead} left to the DJ`;
        return `${TRANSITION_WORDS[press.effect] ?? 'Transition'} ${into} ${ahead}, asked by the operator`;
      }
      if (press.effect == null) return withTrack(`Transition ${into} the next track left to the DJ`, press.track);
      return withTrack(`${TRANSITION_WORDS[press.effect] ?? 'Transition'} ${into} the next track, asked by the operator`, press.track);
    }
    case 'clear': return `Queue cleared by the operator: ${press.removed} track${press.removed === 1 ? '' : 's'} removed`;
    case 'queue': {
      const block = press.block;
      if (block?.label?.trim()) return `Queued by the operator: "${block.label.trim()}", ${block.size} track${block.size === 1 ? '' : 's'}`;
      return withTrack('Queued by the operator', press.track);
    }
  }
}

/** Write the press into the live session as a booth line. Never throws: a
 *  booth line is a record of an action that already happened, and its failure
 *  must not turn the operator's success into an error. A skip is stamped at
 *  the moment it is written; any other press only with the `airedAt` it is
 *  handed (a spoken press's measured stamp), never an invented one. */
export function recordOperatorPress(press: OperatorPress & { by?: string }, { airedAt }: { airedAt?: number | null } = {}): void {
  try {
    const meta: Record<string, unknown> = { ...VERBATIM_META, action: press.action };
    // Who sent it: an operator token's name (S6), for the admin booth log. Off
    // the public turn allowlist (util/public-feed.ts), so no public read names
    // it; the line's own words never do.
    const by = press.by ?? actorName();
    if (by) meta.by = by;
    // A skip, and a fade's start, land at the moment they are written: the
    // mixer acts at the live edge.
    const at = press.action === 'skip' || press.action === 'fade' ? Date.now() : airedAt;
    if (at != null && Number.isFinite(at)) meta.airedAt = new Date(at).toISOString();
    if (press.action === 'skip' || press.action === 'fade' || press.action === 'play-next' || press.action === 'move' || press.action === 'remove' || press.action === 'queue' || press.action === 'transition') {
      if (press.track?.title) meta.title = press.track.title;
      if (press.track?.artist) meta.artist = press.track.artist;
    }
    if (press.action === 'transition') {
      meta.effect = press.effect;
      meta.side = press.side;
    }
    if (press.action === 'queue' && press.block) {
      meta.label = press.block.label;
      meta.tracks = press.block.size;
    }
    session.appendTurn({ role: 'event', kind: OPERATOR_TURN_KIND, text: operatorLineText(press), meta });
  } catch (err) {
    console.error(`[operator-lines] could not record ${press.action}: ${(err as Error).message}`);
  }
}

// A press that puts speech on air is written when that speech airs, so the
// line sits beside the spoken one and carries its airedAt.
type SpokenPress = Extract<OperatorPress, { action: 'say' | 'drop' | 'segment' | 'skill' }> & { by?: string };
interface PressScope { press: SpokenPress; claimed: boolean; open: boolean }
const pressScope = new AsyncLocalStorage<PressScope>();

/** The spoken turn's meta key that carries its press to queue.onSpoken(). Off
 *  the public turn allowlist (util/public-feed.ts), so it is never published. */
export const OPERATOR_PRESS_META = 'operatorPress';

/** Run a spoken press. The first line the station accepts inside it carries
 *  the press; the scope closes when `fn` settles, so work it left running
 *  (a fire-and-forget drain) never claims it later. */
export async function withOperatorPress<T>(press: SpokenPress, fn: () => Promise<T>): Promise<T> {
  // Its sender is taken now, inside the request: the line is written when the
  // speech airs, after the request has gone.
  const by = press.by ?? actorName();
  const scope: PressScope = { press: by ? { ...press, by } : press, claimed: false, open: true };
  try {
    return await pressScope.run(scope, fn);
  } finally {
    scope.open = false;
  }
}

/** Meta for a line the station has just accepted: the open press, once, or
 *  nothing. Called by the queue's three ways in (announce's immediate line,
 *  deliverExchange's first line, holdForNextTrack's first clip), so a press
 *  rides exactly one line however it is placed. */
export function claimOperatorPress(): Record<string, unknown> {
  const scope = pressScope.getStore();
  if (!scope || !scope.open || scope.claimed) return {};
  scope.claimed = true;
  return { [OPERATOR_PRESS_META]: scope.press };
}

/** Whether this code runs inside an operator's spoken press, claimed or not:
 *  its speech is exempt from the automatic gates. */
export function inOperatorPress(): boolean {
  return pressScope.getStore()?.open === true;
}

/** queue.onSpoken(), after the spoken turn: write the press that line carried,
 *  with the line's own airedAt (null when unmeasured, so the line shows at once
 *  rather than at an invented moment). */
export function recordSpokenPress(meta: Record<string, unknown> | null | undefined, airedAt: number | null): void {
  const press = meta?.[OPERATOR_PRESS_META] as SpokenPress | undefined;
  if (!press || typeof press !== 'object' || typeof press.action !== 'string') return;
  recordOperatorPress(press, { airedAt });
}

/** Is this turn an operator's press? */
export function isOperatorTurn(turn: { role?: unknown; kind?: unknown } | null | undefined): boolean {
  return turn?.role === 'event' && turn?.kind === OPERATOR_TURN_KIND;
}
