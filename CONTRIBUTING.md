# Contributing to SUB/WAVE

Thanks for your interest in SUB/WAVE. It's a small project — contributions,
bug reports, and ideas are all welcome.

## Community content — skills, personas, shows, stations

Community-contributed **DJ skills, personas, shows, and the public station
directory** don't live in this repo. They live in a separate content repo,
**[`getsubwave/community`](https://github.com/getsubwave/community)**,
which every running station fetches **live** — so a merged entry reaches every
station without a software release. To share a skill, persona, or show, or to add
your station to the map, open the matching no-fork issue form there. See
[`docs/community.md`](docs/community.md) for the artifact schemas and the install
flow.

The rest of this guide is for contributing **code** to this (the main) repo.

## Getting set up

See [`README.md`](README.md) for the architecture and [`DEPLOY.md`](DEPLOY.md)
for deployment. For local development:

```bash
./scripts/setup.sh                               # root .env + state/
docker compose -f docker-compose.dev.yml up -d   # Icecast + Liquidsoap + controller (hot-reloads)
cd web && npm install && npm run dev             # web UI on :7700
```

Compose files live at the repo root, not under `docker/` — the full set, and what
each deployment shape is for, is in [`CLAUDE.md`](CLAUDE.md).

These five packages expose `npm run lint`, and CI runs all five on every PR.
`controller/`, `web/`, `router/` and `cli/` also expose `npm test`; in the first
three, `npm test -- <substring>` filters to matching paths.

- `controller/` — `eslint . && tsc --noEmit`. Tests are `node:test` files under
  `controller/scripts/`, discovered as `*.test.ts`.
- `web/` — `eslint . && tsc --noEmit`. Tests are discovered under `tests/`,
  `components/`, `hooks/`, `lib/` and `scripts/`, as `*.test.ts`, `*.test.tsx` or
  `*.test.mjs`.
- `router/` — `tsc --noEmit`. Tests are `router/scripts/*.test.ts`.
- `mcp-subwave/` — `tsc --noEmit` only. No tests.
- `cli/` — `tsc --noEmit`. Tests are `cli/scripts/*.test.ts`.

**CI does not run these test suites** (apart from `cli/`'s and two ffmpeg tests), so run them
yourself before pushing: a green lint says nothing about them. There is no formatter; match the style of the
surrounding code.

## Reporting bugs

Open an issue with:

- what you expected vs. what happened,
- steps to reproduce,
- relevant logs (`docker compose logs -f controller` / `broadcast`).

## Pull requests

- Branch off `develop` (the integration branch) and target it in your PR — keep PRs focused on one change.
- Explain the *why*, not just the *what*, in the description.
- If you touch the queue/playback path, `radio.liq`, the crossfade, ducking, or
  the LLM layer, read that folder's `CLAUDE.md` first (the root one lists them) — those areas have
  non-obvious constraints that are easy to regress.
- Don't commit secrets. `.env` files are gitignored; update the `.env.example`
  files instead when you add config.

## AI-assisted pull requests

Using AI to write code is fine here. You are still the author, so:

- **Say so.** If AI wrote most of the change, add a line to the description
  naming the tool.
- **Understand it.** Read the whole diff before you open the PR, and be ready to
  explain why it works. Answer review questions yourself rather than pasting
  them into a tool and posting the reply.
- **Run it.** If the change affects what a station does, try it on a running one
  and say what you saw under "How tested". Passing tests are not enough. If you
  don't have the hardware or the service it needs, say what you couldn't test.
- **Keep to three open PRs at a time.** Review is the slow part, so wait for some
  to be merged or closed before opening more.

PRs that skip these may be closed without a full review.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/) so
[`release-please`](https://github.com/googleapis/release-please) can maintain
the version and `CHANGELOG.md` automatically. The prefix decides the version
bump and the changelog section:

```
feat: add llama.cpp model switching       # → minor bump, "Features"
fix(ui): handle empty model list          # → patch bump, "Bug Fixes"
docs: update README install steps         # → no bump, "Documentation"
chore: bump deps                          # → no bump, hidden
feat!: rename /request payload field      # → major bump (breaking)
```

A scope in parens (`fix(ui): …`, `feat(controller): …`) is optional but helps
when skimming the changelog. Use `!` after the type, or a `BREAKING CHANGE:`
footer, for anything that breaks compatibility.

PR titles follow the same convention — squash-merging keeps history clean, and
the commit carries through `develop` → `main`, where release-please reads it.

Commits on `develop` are authored by the repo owner and carry no third-party
trailers. That holds when a commit is written, but not in GitHub's squash box,
which prefills the message from every commit on the branch plus the PR body — so
for ordinary PRs squash-merged into `develop`, read that message before
confirming. **The default is to delete the inherited tail**: keep the
conventional PR title as the subject, keep the body you would have written for
the commit yourself, and drop the concatenated branch commit messages under it.
Remove anything that rode in that way — attribution trailers
(`Co-Authored-By:`) and tool or session metadata (`Claude-Session:`,
generated-by footers, session links).

Two things survive the cut: a `Co-Authored-By:` line you are deliberately
keeping to credit a genuine human co-author, and a `BREAKING CHANGE:` footer the
change actually needs. The release PR (`develop` → `main`) is merged with a merge commit, never
squashed: release-please bumps the version from the individual `feat:` / `fix:`
commits it finds on `main`, and a squash leaves it only a `release: …` commit,
which it skips.

## Releases

You don't cut releases by hand. Maintainers merge `develop` into `main` to ship;
on every push to `main`, the **Release Please**
workflow opens (or updates) a release PR that bumps `package.json` +
`CHANGELOG.md` based on the Conventional Commits since the last tag. Merging
that PR creates a `vX.Y.Z` tag and a GitHub Release, which triggers
`publish-images.yml` to build and push the Docker images to GHCR.
`publish-cli.yml` builds the CLI binaries from the same tag but keeps the
release marked pre-release until that version's images are on GHCR, then
attaches the binaries and marks it latest.

## Code of conduct

Be respectful and constructive. Harassment or abuse of any kind isn't welcome
here. Maintainers may remove comments, commits, or contributors that don't
follow this.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE) that covers this project.
