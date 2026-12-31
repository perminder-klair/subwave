# Sub/Shows and skill memory

Sub/Shows are templates. Each scheduled occurrence or takeover gets a separate
generated episode. The preparation service persists accepted plans and reuses
them after restart. It reconciles future slots when the schedule or cast
changes, while preserving plans already on air. A failed regeneration leaves
the accepted plan available.

The scheduler prepares the next 48 hours on startup and at 05:00 station
time. Schedule and casting changes also request preparation. Slots beyond the
horizon wait for a later run. See `broadcast/show-preparation.ts` and
`scripts/generated-show-lifecycle.test.ts` for the lifecycle and its tests.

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
