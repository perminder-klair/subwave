// The public projections of GET /state and GET /session: explicit allowlists,
// never a spread of internal state. Both routes are unauthenticated, polled by
// every player, and open even on a private station, so a field reaches them
// only by being named here.
//
// What stays out, and why:
//   - `djLog` (the booth log) is operator diagnostics. Admin routes write
//     settings, blocklist and error detail into it, and publicError() parks the
//     internal error text it withholds there. The admin reads it from
//     GET /debug and GET /debug/dj-log. Withheld by leaving the key ABSENT: no
//     listener client has ever read it, and every shipped client tolerates it
//     missing.
//   - session turn meta beyond what a booth renders: the agent's `toolCalls`
//     and `steps` (tool arguments, results and backend error text) and
//     `promptSuffix` (model-only coaching). The admin sees tool trails in the
//     LLM call log on /debug.
//   - a line the operator stopped (#2759): its words are what was meant to be
//     said, and they may be why it was stopped. The console reads the same feed
//     with the line in it at GET /dj/session.
//
// Pure: no settings, queue or session imports.

import { normalizeForDisplay } from '../audio/speech-text.js';

/** Top-level keys of queue.snapshot() a listener may see. The queue items are
 *  already a projection (queue.snapshot()'s mapItem), so they pass through. */
const PUBLIC_QUEUE_KEYS = [
  'current',
  'upcoming',
  'airsAtIs',
  // What the on-air clock counts from (#2519): a constant, like airsAtIs.
  'airsAtFrom',
  // The upcoming order's revision (S2 queue editing). A hash of row ids, no
  // more than the order already on this read says.
  'queueRev',
  'history',
  'nextTransition',
  'autoPick',
  'autoLink',
  // The station mode (Auto / Assist / Manual) and what it runs as. The queue
  // puts only that here (station-mode.ts stationModePublic): when, why and from
  // which surface it last changed is operator activity, on GET /dj/mode.
  'mode',
  // The live mic (S20): armed, open or idle, and since when. Never whose: the
  // name stays on the admin GET /dj/mic.
  'mic',
  'pickerBusy',
] as const;

export type PublicQueueState = Partial<Record<(typeof PUBLIC_QUEUE_KEYS)[number], unknown>>;

/** queue.snapshot() reduced to its public keys. A key the snapshot lacks stays
 *  absent rather than becoming `undefined`. */
export function publicQueueState(snap: Record<string, unknown> | null | undefined): PublicQueueState {
  const out: PublicQueueState = {};
  if (!snap) return out;
  for (const k of PUBLIC_QUEUE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(snap, k)) out[k] = snap[k];
  }
  return out;
}

/** Session turn meta keys the booth renders, plus the persona id (already
 *  public on /personas) so a client can join a line to the roster. Readers:
 *  web/lib/sessionFeed.ts, the skins' BoothDrawer/MetaLine, and the app's
 *  lib/sessionFeed.ts + voice-turn.ts. */
const PUBLIC_TURN_META_KEYS = [
  'personaId',
  'personaName',
  'airedAt',
  'durationMs',
  'trackId',
  'title',
  'artist',
  'say',
  'requester',
  'requestedBy',
  'source',
  'carried',
  'carriedFrom',
  'boundary',
  // Which operator press a `kind: 'operator'` line records
  // (broadcast/operator-lines.ts). An enum, never a name.
  'action',
] as const;

export interface PublicTurn {
  t: unknown;
  role: unknown;
  kind: unknown;
  text: unknown;
  meta: Record<string, unknown>;
}

interface TurnLike {
  t?: unknown;
  role?: unknown;
  kind?: unknown;
  text?: unknown;
  meta?: unknown;
}

/** One booth turn reduced to the public shape. `meta` is always an object, as
 *  it always has been, so `turn.meta.x` reads keep working on old clients. */
export function publicSessionTurn(turn: TurnLike): PublicTurn {
  const src = turn?.meta && typeof turn.meta === 'object' ? (turn.meta as Record<string, unknown>) : {};
  const meta: Record<string, unknown> = {};
  for (const k of PUBLIC_TURN_META_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, k)) meta[k] = src[k];
  }
  return { t: turn?.t, role: turn?.role, kind: turn?.kind, text: turn?.text, meta };
}

const isCut = (turn: TurnLike): boolean => (turn?.meta as { cut?: unknown } | null | undefined)?.cut === true;

const spokenKey = (text: unknown): string =>
  typeof text === 'string' ? normalizeForDisplay(text).trim().toLowerCase() : '';

/** GET /session's turns: a line the operator stopped is left out, and so are its
 *  words wherever the DJ's own working repeats them (a pick turn carries the
 *  link it wrote as `meta.say`, a request turn may be the reply itself). Matched
 *  on the end of the text, because the spoken line has lost any speaker label. */
export function listenerBoothFeed(turns: readonly TurnLike[]): PublicTurn[] {
  const stopped = turns.filter(isCut).map(t => spokenKey(t.text)).filter(Boolean);
  const repeats = (text: unknown) => {
    const key = stopped.length ? spokenKey(text) : '';
    return !!key && stopped.some(words => key.endsWith(words));
  };
  return turns
    .filter(t => !isCut(t) && !(t?.role === 'dj' && repeats(t.text)))
    .map((turn) => {
      const out = publicSessionTurn(turn);
      if (repeats(out.meta.say)) delete out.meta.say;
      return out;
    });
}

/** GET /dj/session's turns: every line, a stopped one marked `meta.cut`. */
export function operatorBoothFeed(turns: readonly TurnLike[]): PublicTurn[] {
  return turns.map((turn) => {
    const out = publicSessionTurn(turn);
    if (isCut(turn)) out.meta.cut = true;
    return out;
  });
}
