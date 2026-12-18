// When the request agent's answer is a miss on something the listener NAMED
// (#2552, #2614). The direct lane has held a named miss to `no-match` since
// #2069 (routes/request.ts `heldToName`); the agent lane queued a stand-in and
// the route recorded it as `matched`: "Hotel California by Eagles" aired a
// Punjabi track, and "play PJ Harvey please" aired Van Morrison's "Whatever
// Happened to P.J. Proby" at confidence 1.
//
// This module does not decide what a named ask is. Whether the words name
// music at all needs a reading (the literal parse calls "slow jams" a title),
// and the direct lane's reading and rule already exist. It decides only when
// the agent's own answer says "what they named is not here", so the run ends
// as a RequestIdentificationMiss and the route hands the request to that
// lane, where one rule answers `no-match` or takes the honest alternative.
//
// Two answers say it:
//
// - `admitsNamedMiss`: the agent returned no id after looking the listener's
//   own words up by name, and nothing it surfaced is what those words name.
//   The unknown-id salvage used to overrule that with a forced re-pick among
//   searchLibrary's neighbours by feel, which has no "none" to choose.
// - `standInForNamedAsk`: the agent returned a track and its own lines decline
//   a name the listener used (util/request-claim.ts requestStandIn). Words
//   asking for a kind of music ("some PJ Harvey", "something like the Eagles")
//   keep the stand-in, as they keep the honest alternative on the direct lane
//   (asksForKindOfMusic); the route records it as `substituted`.
//
// A weak model that forgot the id while holding the track the listener named
// is still salvaged: a candidate that answers the request keeps the re-pick.
import { asksForKindOfMusic } from '../../music/request-match.js';
import { answersRequest, lookedUpListenerWords, type ClaimTrack } from '../../util/request-claim.js';

type ToolCall = { name?: string | null; args?: unknown; result?: unknown } | null | undefined;

export function admitsNamedMiss(opts: {
  id: string | null | undefined;
  toolCalls: ReadonlyArray<ToolCall>;
  requestText: string;
  lookups: readonly string[];
  candidates: Iterable<ClaimTrack>;
  onAir?: ClaimTrack | null;
}): boolean {
  if (opts.id) return false;
  if (!lookedUpListenerWords(opts.toolCalls, opts.requestText).length) return false;
  for (const track of opts.candidates) {
    if (answersRequest({ track, requestText: opts.requestText, lookups: opts.lookups, onAir: opts.onAir })) return false;
  }
  return true;
}

export function standInForNamedAsk(opts: { standIn: boolean; requestText: string }): boolean {
  return opts.standIn && !asksForKindOfMusic(opts.requestText);
}
