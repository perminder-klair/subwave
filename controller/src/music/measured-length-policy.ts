// Which length to believe for a track whose music server overstates it.
//
// Navidrome (or any source) reads a track's length from its tags or, for a VBR
// MP3 with no Xing/Info header, estimates it from the first frames' bitrate,
// and that estimate can be minutes long: on one station 28 files read more than
// 3 s longer than they decode, six of them by over 20 min (a 5:19 track listed
// at 31:41). The whole-file `edges` facet decodes every frame and stores the
// real length (`decoded_duration_ms`). On air the end point already comes from
// it (silence trim stamps cue_out from the decoded edges), but every forecast
// before the drain, the length cap and the cap's cue-out read the listed
// length, so a queue holding one such track predicted everything after it
// minutes late, and a show cap would have left a 5-minute track out.
//
// The rule: the decoded length replaces the listed one only when it was
// measured and is shorter by more than SOURCE_OVERSTATES_SEC. Within that the
// two agree (tag rounding, encoder padding) and the listed length stays, so
// every other track reads exactly as before. A decoded length LONGER than the
// listed one is left alone: no failure we have seen produces it, and a short
// listing never pushed a forecast late.

export const SOURCE_OVERSTATES_SEC = 3;

// The length to use, given the listed one and the decoded one. Either may be
// unknown (null, 0, non-finite): an unknown decoded length keeps the listed
// one, and an unknown listed length stays unknown (the decoded length alone is
// not promoted: a row that only the analyzer measured is not this case, and
// the ladder that calls this asks the library for its listed length first).
export function believedLengthSec(listedSec: number | null | undefined, decodedMs: number | null | undefined): number | null {
  const listed = Number.isFinite(listedSec) && (listedSec as number) > 0 ? (listedSec as number) : null;
  if (listed == null) return null;
  const decoded = Number.isFinite(decodedMs) && (decodedMs as number) > 0 ? (decodedMs as number) / 1000 : null;
  if (decoded == null) return listed;
  return listed - decoded > SOURCE_OVERSTATES_SEC ? decoded : listed;
}
