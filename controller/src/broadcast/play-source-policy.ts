// How a queued track got on air: the `source` stamped on the play when it
// starts, and carried everywhere a play is recorded (the booth `play` line's
// meta, /state's current and history, the event log's track.play, library.db
// plays, the track.play webhook). A push the mixer never resolved is recorded
// as a playback failure (queue.onPushResolveFailed) with the source it would
// have aired with, from the same rule. Untracked fallback plays are 'auto',
// set where they are seen (queue.onTrackStarted), never here.
//
//   'ai'        the AI's own pick (aiPicked), a steer's opening tracks included.
//   'operator'  a track or block the operator queued (POST /dj/queue-track,
//               POST /dj/queue-block: `operator: true`).
//   'request'   a listener's request, and any other tracked push.
//
// 'operator' is new: before it, an operator's track aired as 'request', like
// a listener's. A reader that knew only ai | request | auto still has
// `requestedBy: 'studio'` on the same play, which is unchanged, so a client
// that branches on requestedBy first (the desktop's Timeline) reads it as
// before; one that branches on source alone sees a value it does not know,
// and should treat it as it treats any other.

export type PlaySource = 'ai' | 'request' | 'operator' | 'auto';

export function playSource(item: { aiPicked?: boolean; operator?: boolean }): Exclude<PlaySource, 'auto'> {
  if (item.aiPicked) return 'ai';
  if (item.operator === true) return 'operator';
  return 'request';
}
