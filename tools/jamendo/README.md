# jamendo-pull

Bulk-download **license-clear (Creative Commons)** tracks from the [Jamendo](https://www.jamendo.com)
v3 API for a SUB/WAVE demo library. Downloads MP3s, writes ID3 tags (so the
library tagger + Observatory have genre/mood signal), lays them out as
`Artist/Album/Track` for Navidrome, and emits a `CREDITS.md` attribution page.

Standalone — it imports nothing from the controller. Only dependency is
[`node-id3`](https://www.npmjs.com/package/node-id3).

## Why CC / Jamendo

A station **rebroadcasts** music as its content (public performance +
redistribution). Creative Commons and public-domain licenses explicitly permit
that; "royalty-free" stock libraries (Pixabay, Bensound, Uppbeat) usually only
cover *background in your own video* — wrong license shape for a radio station.
So this tool keeps strictly to CC. By default it accepts **BY, BY-SA, BY-NC,
BY-NC-ND**, all fine for a non-commercial demo that streams tracks unmodified.

Almost all CC tracks are **BY** → attribution is required. That's what
`CREDITS.md` is for: ship it as a credits page, and the DJ can read artist names
in the booth between tracks.

## Setup

```bash
cd tools/jamendo
npm install
```

Register a free app to get a `client_id`: https://developer.jamendo.com/v3.0/apps

## Usage

```bash
JAMENDO_CLIENT_ID=xxxxxxxx node pull.mjs [options]
```

Options (CLI flags override env):

| Flag | Default | Notes |
| --- | --- | --- |
| `--out <dir>` | `./jamendo-music` | Output library root. |
| `--limit <N>` | `2000` | Total tracks to end up with (counts what you already have). |
| `--licenses <list>` | `ccby,ccbysa,ccbync,ccbyncnd` | Comma list. Also: `ccbyncsa`, `ccbynd`, `cc0`. |
| `--tags <list>` | — | Exact Jamendo tags, e.g. `chill,electronic`. |
| `--fuzzytags <list>` | — | Looser tag match. |
| `--order <field>` | `popularity_total` | e.g. `releasedate_desc`, `downloads_total`. |
| `--concurrency <n>` | `4` | Parallel downloads. |

`JAMENDO_CLIENT_ID` can also be passed as `--client-id xxxx`.

### Examples

```bash
# Quick smoke test — 10 tracks
JAMENDO_CLIENT_ID=xxxx node pull.mjs --limit 10 --out ./test-out

# A few thousand chill/electronic tracks for the demo
JAMENDO_CLIENT_ID=xxxx node pull.mjs --limit 3000 --fuzzytags "chill electronic ambient"
```

## What you get

```
jamendo-music/
  Artist Name/
    Album Name/
      01 - Track Title.mp3   # ID3: title, artist, album, year, genre,
                             #      comment(license + jamendo id), TXXX tags, cover
  CREDITS.md                 # attribution table (drop-in credits page)
  credits.csv                # same, machine-readable
  _manifest.json             # downloaded ids — re-runs skip these (resumable)
```

Each ID3 `comment` records the exact license URL and Jamendo id; the `TAGS`
TXXX frame carries genres/instruments/vibes.

## Resumability & safety

- **Resumable**: re-running the same command skips anything already downloaded
  (by file presence and `_manifest.json`). The manifest + credits are flushed
  every 50 tracks, so a crash mid-run loses almost nothing.
- **License filter is client-side**: every track is checked against
  `license_ccurl` *and* `audiodownload_allowed` before it touches disk, so
  nothing un-redistributable can slip through even if a server-side param drifts.
- **Rate limits**: 429 / 5xx responses back off and retry (honouring
  `Retry-After`). The Jamendo free tier has a monthly request cap — a few
  thousand tracks is well within it.

## Building a starter crate

`crate.mjs` turns a pulled folder into a **starter crate**: the Creative Commons
library a new station plays from with no server of its own (the router's
`crates` source; `docs/internals/music-sources.md` has the design).

```bash
node crate.mjs --in ./jamendo-music --id starter --name "Starter crate" \
  --repo getsubwave/crates --tag starter-v1
```

It writes, under `./crate-out` (`--out`):

```
crate-out/
  starter.json          # the crate file: tracks, licences, sizes, SHA-256, asset URLs
  starter.CREDITS.md    # attribution, one row a track
  starter-v1/           # jam-<id>.mp3 and cover-<hash>.<jpg|png|gif|webp>, ready to be one release's assets
```

A cover is named for the image it is (its bytes, or the tag's MIME type when
the bytes are not a known image); one of an unknown type is left out. Before
writing the crate file the tool reads it back with the router's own reader
(`router/src/sources/crates/crate.ts`) and stops if a station would drop any
track, so that import needs `npm --prefix router install` and Node 22.18 or
newer. `npm test` here runs the tool on a generated fixture folder.

It uploads nothing and prints the two steps left: create the release with
`gh release create`, then open a PR adding the crate file and its credits to the
community repo's `crates/` folder. The URLs in the crate file are built from
`--repo` and `--tag`, so the assets must be uploaded under exactly those.

A crate keeps to **CC BY, CC BY-SA and CC0** unless `--licenses` says otherwise,
which is narrower than `pull.mjs`: a crate is played by stations that may earn
money (so no NC) and its tracks are crossfaded and talked over (so no ND). Pull
with `--licenses ccby,ccbysa,cc0` to avoid downloading what the crate will skip.
One release holds at most 1,000 assets; the tool says when a crate is over.

## Getting it into Navidrome

This tool stops at a tagged local folder. Navidrome here is remote
(`music.klair.co`), so move the library onto its host and rescan, e.g.:

```bash
rsync -av jamendo-music/ user@navidrome-host:/path/to/music/jamendo/
# then trigger a scan in the Navidrome UI (or its scan API)
```

Keep this folder **outside** `state/archive` so SUB/WAVE's own hourly archive
mixdowns and this catalogue never get confused.
