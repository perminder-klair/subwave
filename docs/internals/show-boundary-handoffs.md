# Show-boundary handoffs

## Why this needs a boundary model

Show changes are audible editorial boundaries, not merely a different prompt
context for the next picker run. A listener should hear one coherent final
outgoing-show track, a natural handoff during that track, then the incoming
show. Preparing the next track ahead of time must not make the incoming show
or its host appear on air early.

The controller's playback queue, session identity, presenter roster, and
spoken-segment scheduling therefore need an explicit distinction between a
**planned** boundary and an **on-air** boundary.

## Observed failure modes

### Early handoff

The picker uses a look-ahead time to decide which show's constraints apply to
a future pick. When that same look-ahead immediately rolls the live session,
the outgoing presenter can sign off several minutes before the scheduled
change. The new host and show then become the active identity while the final
outgoing-show track is still playing.

### Cross-boundary speech

Track-linked speech is rendered and queued ahead of playback. If it survives
an early identity roll, an outgoing presenter can speak after the handoff, or
an incoming presenter can describe the outgoing programme as though they
already host it. A handoff must be the outgoing presenter's final ordinary
spoken contribution.

### Host/guest inversion

Two adjacent shows may deliberately reverse the same presenters' roles. For
example, presenter A may host the outgoing show with presenter B as a guest,
while B hosts the incoming show with A as the guest. Applying the incoming
roster while the outgoing show is still on air produces contradictory IDs,
links, and banter even when each generated line follows its prompt correctly.

### Repeated schedule mentions

This is not a vanilla SUB/WAVE behaviour. It applies only when an optional
context integration supplies next-show or remaining-show facts to every speech
request. In that configuration, the facts invite repetition unless the
integration has a cadence policy. They are useful near a boundary, but are
programme beats rather than default material for every link, ident, segment,
or co-host exchange.

## Required on-air sequence

1. Identify and queue the final track that still belongs to the outgoing show.
2. Let that track's linked intro play, when one exists.
3. Prepare one atomic outgoing-sign-off/incoming-greeting pair without rolling
   the live session early.
4. With normal talk placement, air that pair during the final track. With
   **Talk only between tracks**, prefer the first real track seam at or after
   the scheduled boundary. That preference has one absolute two-minute
   deadline: if the pair is already rendered, release it through the light-duck
   intro channel; if it has not started rendering because the final track is
   still live, generate and duck it over that track instead.
5. After the handoff is claimed, suppress ordinary outgoing-presenter speech.
6. At the real changeover, activate the incoming session and roster; its first
   track then starts under the new show's identity. There is no mandatory
   spacer track between the two halves of a handoff.

Pair-drain discovers the incoming pick while the track before the final one is
still live. That look-ahead may arm the record and prepare the incoming episode,
but it cannot publish speech. The record carries the final outgoing track's
identity; only the corresponding `now-playing.json` transition authorises the
pair. `airIntro()` is awaited to the handoff-write boundary first, which puts the
final track's own line ahead of the handoff on the shared voice serialiser.

The pick forecast may look one attribution window beyond a track's expected
start, but it is capped at one such window beyond the next real show boundary;
it cannot accumulate through a run of picks into the following programme. A
handoff is stricter still: its anchor's expected end must reach that boundary.
When a track-start cycle arms its own current track, it re-checks that anchor in
the same cycle because the normal start-marker pass has already occurred.

The boundary must be driven by confirmed playback state where possible. A
queued URI is only handed to Liquidsoap, not proof that a listener has reached
the corresponding on-air moment.

The generation deadline still waits for the current track's complete intro
publication and rechecks that track and the pending handoff after context
loading. It only changes placement for an eligible pair. It cannot confirm or
replace a final-track anchor, and its timer does not keep the controller process
alive during shutdown.

If the recorded final track remains unconfirmed six minutes after the scheduled
boundary, the next confirmed music start may replace its identity, including an
untracked auto-playlist fallback. Read/debug/pick paths do not relax this gate.
The replacement remains recorded while the pair renders so generic callers
cannot bypass the confirmed runner's placement policy. A newly armed pair on a
track already playing uses that same runner, awaiting the track's complete
intro-publication promise, including any pending TTS. If another track starts
while that intro is pending, the old runner yields to the newer track.

## Design constraints

- Keep look-ahead selection: it is needed to choose music appropriate for the
  upcoming show.
- Do not use look-ahead selection as permission to roll the live session,
  switch the on-air roster, or speak a handoff.
- Preserve listener-request handling and manual operator actions.
- Keep the outgoing sign-off and incoming greeting as the only intentional
  cross-persona handoff speech.
- A top-of-hour check postponed by between-tracks placement must be generated
  under the incoming identity and current clock once the handoff has cleared.
- A pair rendered for a future seam is **queued**, not aired. `session.json`
  persists that lifecycle and the regeneration fallback; `queue.json` persists
  the rendered clip manifest and its absolute post-boundary deadline. After a
  controller restart, valid WAVs are reclaimed without another model/TTS run
  and the remaining wait is re-armed (or fires immediately when overdue). A
  missing or invalid manifest/audio leaves the session record eligible for the
  established regeneration path. Only the final line's stream-edge marker
  settles the complete pair as aired.
- The same absolute deadline also covers an **unrendered** durable handoff.
  This prevents a long final track from postponing generation until a seam many
  minutes into the incoming show. At expiry the normal immediate voice path is
  used, so the pair is ducked over the current track; pending-state checks and
  the handoff runner's claim keep a late seam or a concurrent trigger from
  duplicating it.
- If the wall-clock session roll wins the race with the final-track marker, the
  armed record transfers to the incoming session and generic roll/drain hooks
  still leave it for the confirmed-track runner.
- Both halves take the incoming persona and show name from the record
  captured at arm time, never from the live session or the clock: before the
  roll those still name the outgoing host and the show that is ending. A null
  incoming show is a show → autonomous boundary and stays null. An incoming
  persona deleted before the pair renders drops the pair. The greeting's prompt
  context and show preparation still come from the context the caller passes,
  which is the live one on a record with no confirmed final track.
- Neither half states a clock time (#2724). Both prompts used to show the raw
  reading (`Local time: 16:00`) and say nothing about it, and a handoff aired
  "Six-forty Pee-Emm" at 16:00. `buildContextLines` now gets
  `clockReading: false`, which keeps the tags ("after dark"), and
  `handoffClockClause` allows only the part of the day. The two go together: a
  model that is only denied the time invents one. With the clock switched off,
  or a boundary whose time is unknown, the clause is a flat ban.
- The outgoing half reads the still-live outgoing session; the incoming half
  starts with clean prompt memory. If the incoming show is a programme, its plan
  is prepared onto the boundary record and transferred at the real roll so the
  greeting carries the incoming angle and durably replaces the standalone intro.
  That plan waits for the incoming show's preparation to settle, and the
  greeting takes its angle only while the occurrence and subject the plan was
  written from still match; otherwise it greets without one rather than hold
  the boundary (`broadcast.md`, Episode preparation research, #2321). While the
  preparation is unsettled but its skill has already chosen a subject, the
  greeting names that subject with no angle and no facts
  (`preparationOpening`, which the standalone intro also reads); with no
  subject chosen it names neither. This
  is the incoming show's own preparation data, not outgoing speech, so the
  clean-memory rule for the incoming half holds.
- Episode research for the outgoing half is saved on the session and copied into
  the handoff record. Both ordinary post-roll and armed handoffs recover that
  source snapshot after restart. Preparing an incoming occurrence cannot replace
  the live outgoing snapshot. A legacy record without source data omits it rather
  than reconstructing the outgoing episode from a roll timestamp.
- Handoff suppression applies only inside the scheduled-talk scope. Manual
  operator speech remains immediate, and listener-request intros remain governed
  by their request/session rules rather than by the handoff lifecycle.
- Treat a missing/unknown duration conservatively: never invent an exact
  boundary time or delay music waiting for one.

## The mixer's jingle list

When the mixer counts the jingle rotate, it draws from `jingles.m3u`, which the
controller keeps as the on-air show's jingle list (#2367,
`broadcast/jingle-show-sync.ts`). The stinger at the seam between the outgoing
show's final track and the incoming show's first belongs to the **incoming**
show, like any opening ident. That seam is decided before any roll can run, so
the list cannot wait for the roll:

```
T(n-1) ends ── seam ──▶ [outgoing stinger, if due] ──▶ final outgoing track F
                now-playing(F): the boundary record's final track, confirmed
                → jingles.m3u = the incoming show's list, jingles.reload at once
                  (a stinger on air: reloaded in place, plays out;
                   between stingers: a fresh playlist, the prepared clip dropped)
F plays ...      the next seam is decided about a crossfade before F's end
F ends ── seam ──▶ [stinger drawn from the INCOMING list] ──▶ first incoming track
roll (talk tick, pick cycle, ...) → re-apply: same bytes, nothing written or sent
```

- **The early swap needs a boundary record that names the incoming show**
  (`incomingShowId`, set at arm time; `null` is a show → autonomous boundary,
  which is every jingle). It fires on the music start that
  `boundaryHandoffReadyForTrack` confirms as the recorded final track, the same
  now-playing transition that authorises the handoff pair, and does not wait
  for that track's intro publication. When the pick cycle arms the record on
  the track **already on air** (no held anchor, the usual case), that start has
  passed before the record exists, so the cycle hands the list over itself,
  straight after the arm (`queue.confirmOnAirJingleList`) and ahead of the
  boundary plan and the pair's render. Seen on a dev stack before that call
  existed: armed five seconds into the final track, the pair rendered eighteen
  seconds later, and the list changed only at the roll, which beat the seam by
  28 seconds that time. A record armed before #2367 has no id and waits for the
  roll.
- **The seam before F stays the outgoing show's.** A request source starts its
  next request as the current one ends, so F's `now-playing.json` is written in
  the same frame the rotate chooses that seam's stinger; by the time the
  controller reads it the stinger is on air, and a reload then plays it out.
- **Until the session rolls, every re-apply resolves to the incoming show**, so
  a settings save during F cannot restore the outgoing list. A boundary the
  schedule calls off (the record no longer names that show) falls back to the
  on-air show.
- **A boundary with no record** (same host, no persona change, a takeover, a
  boot past the boundary) changes the list at the roll. The roll can then lose
  the race with the boundary seam by up to a minute, and that one stinger comes
  from the outgoing list.
- **A controller restart during F** forgets the early swap: boot applies the
  on-air (outgoing) show, and the roll applies the incoming one. While the
  controller is down the mixer keeps the last list it loaded, as the coast keeps
  the last `auto.m3u`.

## Optional schedule-fact cadence

Optional context integrations that supply schedule facts should use a dedicated
cadence policy shared by all automatic speech paths. This branch neither adds
nor changes such an integration. Where those facts are available, the policy
should allow only a small number of mentions in the final part of a show (for
example, one general final-half-hour mention and one nearer the handoff), while
leaving the handoff itself to name the incoming show naturally. It must not
depend on model self-restraint.

## Regression coverage

Tests should cover at least:

- a normal show transition with an outgoing linked intro;
- a handoff that would previously have fired early due to look-ahead;
- a long forecast capped at the next boundary and an anchor that ends before it;
- no outgoing ordinary speech after the handoff;
- a host/guest role reversal between adjacent shows;
- no schedule-fact repetition outside an optional integration's cadence allowance;
- a real seam before the two-minute bound, and light-duck fallback when no seam arrives;
- a long final track where no handoff has rendered by the deadline;
- a controller restart that preserves the rendered pair and its original deadline;
- a show → autonomous boundary, where neither half names an incoming show or
  reopens the one that is ending;
- an incoming persona deleted between arming and rendering, which drops the
  pair instead of handing the mic back to the outgoing host;
- the mixer's jingle list changing to the incoming show's at the confirmed final
  outgoing track, and the roll re-applying it without a write
  (`scripts/jingle-show-list.test.ts`, and the mixer side in
  `scripts/liquidsoap-jingle-swap.py`);

## Resolved live finding — 8 September 2026

An ordinary link was generated under the outgoing presenter immediately before
the clock boundary, survived the session roll, and aired under that outgoing
voice on a later incoming-show track. Live evidence: Carol's `generateLink`
completed at 22:59:40 BST; the station changed to Dante's Inferno at 23:00;
the Carol-authored link aired at 23:05:35.

Track-linked speech is now stamped with the editorial session key that created
it. At air time, a link whose key differs from the live session is vetoed
before rendering or playback. This is deliberately session-based, rather than
persona-based, so it also prevents context leaking between two adjacent shows
hosted by the same DJ (for example Lucy's Dawn Chorus → Get up and Go!).
Request acknowledgements and old queue items without a session stamp retain
their existing behaviour. The regression coverage pins Carol → Dante, Lucy →
Lucy, same-session links, and request/legacy compatibility.
