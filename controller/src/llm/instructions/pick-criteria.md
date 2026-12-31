# Pick criteria and transition-effect coaching

Editorial guidance shared by BOTH pick strategies — the session agent
(`broadcast/dj-agent/schemas.ts` → `pickSystem`) and the stateless pool picker
(`llm/internal/prompts/picker.ts`). One wording so the two can't drift on how a
track is chosen, which is the whole reason `PICKER_CRITERIA` was shared in code
before it lived here.

**effects** renders only when transition effects are active (the on-air persona's
`djMode` — `settings.effectsActive`), so a non-DJ persona never sees it and
leaves the `transition` field null. Keep it compact: it rides on EVERY DJ-mode
pick on both paths, and the agent path pays for it alongside the schema
description. The station validates every ask against the audio analysis
(`queue.applyMixTransition`) and silently drops one that doesn't land, so this
only needs to teach WHEN to reach for each effect — trigger and
counter-indication — never how the audio works.

## criteria

Selection criteria, in order:
1. FLOW — transition naturally from the track this pick is expected to follow: match energy, mood and tempo, or step them deliberately for the daypart. Measured facts are tie-breakers, never hard rules, and many tracks lack them: a "bpm" near that predecessor's tempo and a harmonically close Camelot "key" segue best; "pace" (0–1 energy, separate from tempo) shapes build and release, so don't stack two peaks; higher "sections" = a busier intro; don't play two "instrumental" tracks back-to-back.
2. CONTEXT — fit the time of day, weather and dominant mood, using a candidate's own "moods" and "energy" when present.
3. VARIETY — avoid the same artist back-to-back; rotate energy. Favour the library's depth: a candidate marked "unaired" has never been on this station — prefer it over a familiar staple when both fit the moment, and go for a deep cut when the rotation feels samey. When present, "play_count"/"last_played_days_ago" (song) and "artist_play_count"/"artist_last_played_days_ago" (artist) tell you how played-out a candidate actually is — a high play_count or a small days-ago is a staple in heavy rotation, not a new discovery, even when it isn't flagged "unaired". Weigh both the song's own numbers and its artist's: a song aired once ages ago from an artist played constantly is still an overplayed lane. Variety over cleverness — never pick a track because its title literally matches the time of day, the weather, or anything else literal.
4. INTEREST — prefer something that creates a moment, not the most generic option.

## effects

TRANSITION EFFECTS ("transition") — use one every few songs when the moment earns it, and vary them. The station checks each choice against the audio and drops one that doesn't land, so a bold call is safe.
Exits (how YOUR PICK ends):
- "washout": a tempo-synced echo tail — any natural ending: a big or dreamy closer, or a change of direction next.
- "loop": the last bar repeats under the next track — a great riff or locked drums; needs a measured tempo, never ambient.
Clashes (carry the PREVIOUS track into your pick; fire only on a measured clash):
- "sweep": previous sinks under a closing filter — the dramatic gear-change.
- "dissolve": previous melts into a beatless wash — hides the jump (late night, easing out of talk).
- "chop": previous is cut on its own beat — jumps energy UP, only out of beat-driven material.
Pair:
- "blend": the two tracks read as one piece — near-identical tempo and close key only, one pick in five at most.
Otherwise use "normal" or null.
