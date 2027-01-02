# Sub/Shows and skill memory

Sub/Shows are templates. Each scheduled occurrence or takeover gets a separate
generated episode. The preparation service persists accepted plans and reuses
them after restart. It reconciles future slots when the schedule or cast
changes, while preserving plans already on air. A failed regeneration leaves
the accepted plan available.

The scheduler prepares the next 48 hours on startup and every hour. Schedule
and casting changes also request preparation. Slots beyond the horizon wait for
a later run. See `broadcast/show-preparation.ts` and
`scripts/generated-show-lifecycle.test.ts` for the lifecycle and its tests.

Writing an episode unasked stands behind one gate,
`show-generation-policy.ts` `automaticGenerationAllowed()`: the hard token cap,
the listener gate and the station mode. An episode costs two model calls and up
to six, for every slot in the horizon, so an ungated sweep could spend a day's
tokens overnight or keep spending past the cap. A closed gate is not a failure.
It records nothing and uses no attempt, an accepted plan is still served, and
the next hourly run catches up, which is why the sweep is hourly and not daily.
Takeover previews and Regenerate are operator presses and ask no gate.

A failed episode is tried again after a minute. After the second failure, a
verdict on the station's own setup (no musical detail in the Soul, too little
matching music) is final until that setup changes, because asking again buys
the same answer. Any other failure, such as a model that was down, is retried
after 1, 2, 4 and then every 6 hours, and once more as the episode starts.

A random host is drawn per episode, but the stored show still needs a
`personaId`, so it holds whichever persona came first. `util/public-show.ts`
`announcedCast()` keeps that placeholder out of `GET /schedule` and the
dashboard: the host is `''` and the random guests are left out. What is on air
now has its real cast on `/now-playing`. That holds before the plan exists too:
the draw takes no model call and depends only on the airing, so an episode with
no record yet airs with the cast its plan will name
(`generated-show-registry.ts` `unplannedCastAt()`).

A Look Ahead tease carries a stamp of the schedule it names. If the schedule
changes before its first line reaches the mixer, the exchange is `withdrawn`:
the skill stands down, and neither its cooldown nor the `dj.say` webhook
records it.

Takeover previews prepare a plan before activation. Activation checks that
the preview and cast are still valid and starts the requested duration at
activation. The on-air guard and operator press record cover activation too.
The generated-show acceptance check requires enough eligible unique tracks
for twice the airtime, using a four-minute average. A failed coverage check
allows one corrective generation attempt.

## Skill eligibility

The autonomous director and skill cron share `skills/eligibility.ts`. They
check station enablement, the persona's skill list and the Sub/Show skill
allowlist. An absent allowlist permits all skills, while an empty list permits
none. A preparation skill is reserved for preparation and is excluded from
ordinary speech. Manual Run now bypasses automatic gates. See
`scripts/skill-eligibility.test.ts`.

## Notebook commit on air

An opt-in `notebook: show` belongs to one skill and one show occurrence.
Generation holds a lease and proposes memory updates separately from speech.
The controller commits each turn only after the mixer confirms its voice
marker. Cancelled or unconfirmed turns do not become memory. Recovery can
resume rendered unpublished turns. Uncertain published turns are not replayed
automatically.

Notebook skills cannot be placed before a queued track because that path
does not report individual air starts. The same constraint applies to batched
pause-and-talk delivery. See `skills/notebook.ts`, the voice handoff paths in
`broadcast/queue.ts`, and `scripts/skill-notebook.test.ts`. The author-facing
contract is in [Custom skills](../custom-skills.md).
