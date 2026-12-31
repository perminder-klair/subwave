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
// - `standInForNamedAsk`: the agent returned a track that is not the ask. Its
//   own lines decline a name the listener used (util/request-claim.ts
//   requestStandIn), or, read without any line, it looked the listener's words
//   up by name and the track it chose is nothing those words or its lookups
//   name. The second reading is what holds a stand-in announced with no
//   decline ("Here's a gem for Pete") or one declined in another language,
//   which the English cue list cannot read.
//
// Neither holds an open ask (`openAsk`): words asking for a kind of music
// ("some PJ Harvey", "something like the Eagles", "play something chill"), as
// they keep the honest alternative on the direct lane (asksForKindOfMusic), or
// words pointing at what is on air ("more like this"). Those keep the re-pick
// and the stand-in, which the route records as `substituted`.
//
// The line-free reading errs wide on purpose. The literal parse cannot tell
// "slow jams" from a title, so a mood ask the agent searched word for word and
// answered by feel goes to the direct lane too. That costs its interpreter
// call and never airs a wrong track; the other direction aired one as a match.
//
// A weak model that forgot the id while holding the track the listener named
// is still salvaged: a candidate that answers the request keeps the re-pick.
// When they named a title and an artist, only that recording answers it: a
// lookup for "Sahib" finds "Sahibaan" too, and reading its credit as the
// library's spelling of the ask re-picked it for "Standard by Sahib". A
// misspelt ask goes to the direct lane, which matches spellings itself.
import { asksForKindOfMusic, requestedRecording } from '../../music/request-match.js';
import { answersRequest, lookedUpListenerWords, pointsAtOnAir, type ClaimTrack } from '../../util/request-claim.js';

type ToolCall = { name?: string | null; args?: unknown; result?: unknown } | null | undefined;

const asSong = (track: ClaimTrack) => ({ id: '', title: track.title ?? undefined, artist: track.artist ?? undefined, album: track.album ?? undefined });

function openAsk(requestText: string): boolean {
  return asksForKindOfMusic(requestText) || pointsAtOnAir(requestText);
}

export function admitsNamedMiss(opts: {
  id: string | null | undefined;
  toolCalls: ReadonlyArray<ToolCall>;
  requestText: string;
  lookups: readonly string[];
  candidates: Iterable<ClaimTrack>;
  onAir?: ClaimTrack | null;
}): boolean {
  if (opts.id || openAsk(opts.requestText)) return false;
  if (!lookedUpListenerWords(opts.toolCalls, opts.requestText).length) return false;
  const ask = requestedRecording(opts.requestText);
  for (const track of opts.candidates) {
    if (ask?.titleAndArtist ? ask.isExact(asSong(track)) : answersRequest({ track, requestText: opts.requestText, lookups: opts.lookups, onAir: opts.onAir })) return false;
  }
  return true;
}

export function standInForNamedAsk(opts: {
  // requestStandIn's reading of the run's own lines.
  standIn: boolean;
  track: ClaimTrack;
  toolCalls: ReadonlyArray<ToolCall>;
  requestText: string;
  lookups: readonly string[];
  onAir?: ClaimTrack | null;
}): boolean {
  if (openAsk(opts.requestText)) return false;
  if (opts.standIn) return true;
  return lookedUpListenerWords(opts.toolCalls, opts.requestText).length > 0
    && !answersRequest({ track: opts.track, requestText: opts.requestText, lookups: opts.lookups, onAir: opts.onAir });
}
