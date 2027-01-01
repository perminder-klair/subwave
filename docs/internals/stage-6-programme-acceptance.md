# Stage 6 programme acceptance

Stage 6 is a local sender/receiver contract gate for the six configured programme formats. It does not contact a server or deploy any image.

## Before / after

**Before:** Stage 1-4 covered dialogue generation, grounding, CTA placement and episode format prompts in separate suites. Stage 5 added structured co-host webhook turns, but there was no single replay matrix proving that all six format kinds preserve the same transcript, timing and evidence rules.

**After:** `controller/scripts/programme-stage6-acceptance.test.ts` is the durable acceptance matrix. Each row names one canonical format kind, fixes the intro/feature/outro transcript order, applies the real speech boundary, finalizes the outro CTA at the terminal edge, emits one exchange-shaped payload, and checks the 25-second intro / 45-second exchange deadlines. Repeating a row three times must produce the same result without growing transcript or CTA state.

The 2026-12-29 fixtures are the available production examples:

- `pervy-signal-notes`: Jimmy/Marta version pause and the verified 2001 card.
- `jimmy-club-session`: `AIRE — Dusty Words` with the guitar relevance boundary.
- `posledniy-seans-archive`: `Секунды — Запретный рейс` with missing supplemental evidence.

The other three rows use explicitly synthetic replay data:

- `blyuz-stoyka-vinyl`
- `bez-granits-dossier`
- `podval-underground-dig`

Every row pins invalid evidence as `no_data`, source exceptions as `source_failure`, valid external evidence as `web`, and internal prompt fields as a `prompt-leak`. Every structured turn pins `speakerId`, `speakerName`, `text`, `kind` and zero-based `position`; the legacy `text` remains the complete speaker-prefixed transcript.

## Release gate

Release only after the Stage 5 sender and the Stage 5B receiver consume the same `turns` contract and this matrix passes together with:

- `npm test -- programme-stage6-acceptance`
- `npm test -- programme`
- `npm run typecheck`
- `npm run lint`

No VPS or other production environment is part of this gate.

## Rollback

If a receiver cannot consume `turns`, leave the receiver on its legacy behavior: ignore the additive field and continue reading `text`. If sender output is rejected, roll back the structured sender commit while retaining the legacy `dj.say` event shape; do not split one exchange into per-turn events. If a programme row fails, disable the affected programme source rubric until its external evidence is restored rather than falling through to invented speech. The matrix is the rollback decision surface because it identifies the exact format, beat, transcript position and timing bound that failed.
