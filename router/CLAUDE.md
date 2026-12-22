# router/ — the SUB/WAVE music router

Serves the Subsonic dialect `controller/src/music/subsonic.ts` speaks, answered by music-source plugins. **That client is the spec**: when you change a response shape, check what the controller reads, and run `controller/scripts/router-contract.test.ts`. Full design: [`../docs/internals/music-sources.md`](../docs/internals/music-sources.md); plugin contract: [`../docs/music-source-plugins.md`](../docs/music-source-plugins.md).

## Commands

```bash
npm test          # scripts/*.test.ts via node --test (tsx), serial
npm test -- http  # filter by file name
npm run lint      # tsc --noEmit — CI's merge gate for this package
npm run conformance -- <plugin-dir> [--config k=v] [--builtin] [--allow-writes]
```

`scripts/conformance.ts` is a library (nothing runs on import): `scripts/conformance-cli.ts` is the npm script, and `source-sdk/bin.ts` bundles the same kit into the published package as `npx @subwave/source-sdk conformance`. A runtime import added to the kit's path is bundled in, so keep it to Node built-ins and what `src/` already uses; `scripts/source-sdk.test.ts` fails if the bundle imports anything but `node:`.

ESM, `module: NodeNext` (relative imports end in `.js`), `verbatimModuleSyntax` (type-only imports say `import type`). `tsx` runs the source; there is no build step, and runtime deps are only `express`, `zod`, `tsx`.

## Layout

- `src/sdk/` — the plugin contract. Imports nothing from the rest of the router, and `source-sdk/` publishes it to npm as `@subwave/source-sdk` (`.github/workflows/publish-source-sdk.yml` stages it on a release tag, only when the package version is new, for a maintainer to approve on npmjs.com). Changing it is changing the plugin API: bump `source-sdk/package.json`'s minor for an additive change; for a breaking one bump `SOURCE_API_VERSION` and the package major together (`scripts/source-sdk.test.ts` holds them equal); and update `docs/music-source-plugins.md`.
- `src/host/` — everything the router enforces around a plugin: `ids.ts`, `normalize.ts`, `media.ts`, `wrap.ts`, `composite.ts`, `loader.ts`, `manifest.ts`, `registry.ts`, `health.ts`, and `activity.ts` (the request feed the admin Music source page's Signal path tab shows).
- `src/subsonic/` — auth, envelope, one handler per endpoint, and `coverage.ts` (which optional op each endpoint leans on).
- `src/internal/routes.ts` — the controller's API; its shapes are mirrored by `controller/src/schemas/music-source.ts`. Change both together.
- `src/sources/<name>/` — built-ins, each a `subwave-source.json` + `index.ts`, loaded exactly like an installed plugin. A folder starting with `_` is skipped.

## Rules

- **Plugins never publish ids.** They return native ids; `host/ids.ts` namespaces them. Every published id must fit the controller's `/cover/:id` guard (`^[\w-]{1,64}$`), contain no `/`, and stay out of the shapes `controller/src/music/id-canonical.ts` rewrites — `scripts/ids.test.ts` pins all three.
- **Ids are stable across restarts** for every source. The mock builds its library from a fixed PRNG seed: any change to the *sequence* of `rand()` calls in `sources/mock/library.ts` re-rolls every id after it. Append, or accept and say that all ids change.
- **Binary endpoints never answer an error with 200.** Unknown id, or no picture → 404, backend failure → 500/502 (for art too, once the album has been asked) (`BINARY_ENDPOINTS` in `subsonic/handlers.ts`). Liquidsoap and the analyzer write whatever a 200 carries to disk.
- **The media guard stays.** `host/media.ts` refuses a JSON/XML/HTML/text body where audio or an image was expected, whoever produced it.
- **Resolve `getSource()` once per request** and pass the instance down; a swap can happen between awaits.
- **A selection is built whole before it is swapped in** (`registry.apply`). A failure keeps the running source and reports `configError`. Reloads run one at a time and read `config.json` when their turn comes (`registry.oneAtATime`); a reload that bypasses the queue lets a slow older build swap in after a newer one.
- **An album page is short only at the end of the list.** The controller's library walk stops at a short page and prunes what it did not see, so `wrap.ts albumPage` fills a page that lost a row to an unusable id, or that the backend capped, and throws rather than return one it could not fill.
- **Favourites never hold up a read.** `starred` on a song is decoration nothing in the controller reads: handlers fetch it beside the read (`starring` in `subsonic/handlers.ts`) and give up on it after a second. Awaiting it in turn adds its whole timeout to every pick.
- **A swapped-out source is closed when its last request ends** (`registry.holdSource`), never at the swap: a save rebuilds the source on air, and Liquidsoap may be mid-download from it.
- **Optional ops degrade.** A missing read answers empty; a missing write throws `UnsupportedError`. `getScanStatus` without `scanStatus` is an error, not `scanning: false`. Adding an optional-op branch to a handler means adding its row's `needs` in `subsonic/coverage.ts` — `scripts/coverage.test.ts` fails otherwise.
- **The activity feed never records content.** Endpoint, caller, timing and source calls only — no query string, id, credential or payload; error messages lose any URL's query string (`host/activity.ts redactError`). Observe child sources, never the merged set, or every call is attributed to `a+b`.
- **Plugins are untrusted code.** The compose service mounts only `state/router/`; do not widen that mount, and do not give the router the Docker socket or the root `.env`. It runs unprivileged (`ROUTER_UID`, all capabilities dropped, `no-new-privileges`; `setpriv` in the all-in-one supervisor), and the controller hands that uid `config.json` and `data/` — keep the compose `user:`, the controller's `ROUTER_UID` and the supervisor in step. The router writes nowhere but `data/<plugin>`. The controller is the only thing that writes `plugins/`, and only through the fetch, review, install steps of `controller/src/setup/plugin-install.ts`: nothing it fetches may land outside the dot-folder `plugins/.pending/` before the operator confirms, since the loader imports every other folder there on the next scan.
