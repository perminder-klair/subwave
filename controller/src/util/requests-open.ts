// Whether listener requests are open right now, and the line a listener reads
// when they are not. One decision for both sides of it: POST /request refuses
// on it, and GET /state publishes it so a player can say so BEFORE a listener
// types a request (a refusal after the fact wastes their time).
//
// Closed when the station turned requests off (REQUESTS_DISABLED, or
// settings.requests.enabled false), or the show on air closes them
// (show.closeRequests: a live set, an album played start to finish). The
// station check comes first and keeps its existing line.
//
// A DJ Hot Mix show also closes them unless its operator opened them
// (hotMix.closeRequests, on by default; music/hot-mix-policy.ts takesRequests),
// so the effective switch is show.closeRequests OR the Hot Mix rule, and a Hot
// Mix show keeps its own line. Same reason, same shape on the wire.
//
// Deliberately NOT here:
// - the zero-listener pause: it is about nobody listening, the page asking is
//   often the first listener, and it lifts the moment they tune in, so
//   publishing it would show a closed box to exactly the person about to open
//   it. POST /request still answers it on its own, after this check;
// - operator pushes (POST /dj/queue-track, /dj/queue-block): they reach
//   queue.push() without passing through POST /request, so a closed show never
//   holds them (manual triggers are exempt from every automatic gate).
//
// The refusal only stops new requests. A listener request queued before a
// closing show starts, or still being matched when it starts, is judged again
// at the drain (queue.closedShowHolding: by the show it would air in, the clean
// show's rule) and dropped, with a booth-log line, while the mixer does not
// have it yet. One the mixer already has plays.

import * as settings from '../settings.js';
import { REQUESTS_DISABLED } from '../middleware/ratelimit.js';
import { takesRequests } from '../music/hot-mix-policy.js';
import { BOUNDARY_MAX_HORIZON_SEC, nextShowBoundaryMs } from '../broadcast/show-boundary.js';

// The station-off line, unchanged from the one POST /request always sent.
export const REQUESTS_CLOSED_MESSAGE = 'Requests are temporarily closed.';

export type RequestsClosure =
  | { open: true }
  | { open: false; reason: 'station' | 'show'; message: string };

type ShowLike = { name?: unknown; closeRequests?: unknown; hotMix?: unknown } | null | undefined;

/** A show closes requests only on an explicit `true`: absent or malformed is
 *  open, as every show was before the switch existed. Or a Hot Mix show that
 *  closes them (takesRequests). */
export function showClosesRequests(show: ShowLike): boolean {
  return show?.closeRequests === true || !takesRequests(show);
}

/** Whether any show closes requests at all, so a station with none does no
 *  work at the drain. */
export function anyShowClosesRequests(shows: readonly ShowLike[] | null | undefined): boolean {
  return Array.isArray(shows) && shows.some(showClosesRequests);
}

/** The listener's line for a show that closes requests: one line of plain
 *  text a client shows as it is. The show name is the operator's own text, so
 *  its inner whitespace (a pasted line break or tab) folds to single spaces.
 *  "They reopen when the show ends" is a promise, so it is made only while the
 *  show after this one is not known to close them too (`nextShow`: the show at
 *  the next change, null for default programming, undefined when no change
 *  falls inside the look-ahead). */
export function showClosedMessage(show: ShowLike, nextShow?: ShowLike): string {
  const name = typeof show?.name === 'string' ? show.name.replace(/\s+/g, ' ').trim() : '';
  const during = name ? `during ${name}` : 'during this show';
  // A Hot Mix show that closes them says it is mixed live.
  if (!takesRequests(show)) {
    return `${name || 'This show'} is mixed live, track into track, so requests are closed until the set ends.`;
  }
  if (showClosesRequests(nextShow)) {
    return `Requests are closed ${during}, and the show after it keeps them closed.`;
  }
  return name
    ? `Requests are closed ${during}. They reopen when the show ends.`
    : `Requests are closed ${during}. They reopen when it ends.`;
}

export function requestsClosure(input: {
  disabledByEnv: boolean; stationEnabled: unknown; show: ShowLike; nextShow?: ShowLike;
}): RequestsClosure {
  if (input.disabledByEnv || input.stationEnabled === false) {
    return { open: false, reason: 'station', message: REQUESTS_CLOSED_MESSAGE };
  }
  if (showClosesRequests(input.show)) {
    return { open: false, reason: 'show', message: showClosedMessage(input.show, input.nextShow) };
  }
  return { open: true };
}

// Judged on the show on air now (schedule or takeover), the one a listener
// hears, like the clean show's request hold. A caller that has already
// resolved it (GET /state) passes it in rather than resolving it twice. The
// show after it is looked up only while this one closes requests, so an open
// station pays nothing for it; the look-ahead is the show boundary's own
// (at most seven hour marks, plus a takeover's edges).
export function requestsClosureNow(show: ShowLike = settings.resolveActiveShow()): RequestsClosure {
  const s = settings.get() as { requests?: { enabled?: unknown } } | null;
  let nextShow: ShowLike;
  if (showClosesRequests(show)) {
    const changeMs = nextShowBoundaryMs(Date.now(), BOUNDARY_MAX_HORIZON_SEC);
    nextShow = changeMs == null ? undefined : settings.resolveActiveShow(new Date(changeMs));
  }
  return requestsClosure({
    disabledByEnv: REQUESTS_DISABLED,
    stationEnabled: s?.requests?.enabled,
    show,
    nextShow,
  });
}

/** GET /state's `requests` field, an explicit allowlist: whether requests are
 *  open and, when closed, why and the line to show. Nothing else of the show
 *  or the request settings goes out. The same shape as the decision itself;
 *  publicRequestsState() is what keeps it to these keys. */
export type PublicRequestsState = RequestsClosure;

export function publicRequestsState(c: RequestsClosure): PublicRequestsState {
  return c.open ? { open: true } : { open: false, reason: c.reason, message: c.message };
}
