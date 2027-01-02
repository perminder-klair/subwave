# CLAUDE.md — `cli/`

The standalone `subwave` CLI. Its tests run in CI (`lint.yml`).

- **The CLI's image cleanup removes only SubWave's own images no container uses**, never the whole GHCR owner's, never one also tagged outside our prefix, and only after an update that landed. Older releases go only on `--prune`, which keeps the running release and the one before it (`cli/src/image-prune.ts` header, `docs/updating.md`, #2608).
