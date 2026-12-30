# Writing a music-source plugin

SUB/WAVE plays through the **music router**, which reaches the station's own Navidrome, Jellyfin, Plex, a demo library, and any plugin you install. A station can also talk to its Navidrome directly as an escape hatch (and automatic failover). A plugin is one folder with a manifest and a JavaScript module. This page is the whole contract.

A complete, working example lives in [`docs/examples/sources/folder`](./examples/sources/folder) — a music folder on disk, in about 200 lines with no dependencies. Read it alongside this page.

## What you build

```
my-source/
  subwave-source.json   # the manifest
  index.mjs             # export default (ctx) => ({ ...ops })
```

From the admin page: Admin → Music source → Source tab → **Install a plugin** (the button on the source cards, and the last tile among them). Paste the plugin's GitHub link (a public repository, or a `…/tree/<ref>/<path>` folder link) and press **Fetch for review**. Nothing fetched can run: it sits in `router/plugins/.pending/`, which the loader skips, while the page shows its name, version, files, the commit to read on GitHub and one digest of its content. **Install** makes it live and asks the router to rescan; a plugin the router refuses is taken out again and the copy it replaced is put back. It needs the admin password itself, never an operator token, and `MUSIC_PLUGIN_INSTALL=off` in the root `.env` turns it off. So that a station can install your plugin this way, keep `subwave-source.json` at the top of the repository (or of the folder you link to) and commit the built module: nothing is built or installed on the station.

On a compose install, the CLI does the whole install: `subwave source add <folder | git URL | archive URL>` shows the manifest and the files, asks, copies the plugin in as root, rescans, and reports whether the router loaded it, putting things back as they were if it didn't. A GitHub folder link (`…/tree/<ref>/<path>`) works as is; `--ref` and `--path` cover anything else. `subwave source list` shows what's installed with any load errors, and `subwave source remove <name>` removes a plugin that isn't selected.

By hand, install it by copying the folder into the station's `router/plugins/` folder and pressing **Rescan plugins** in Admin → Music source (Source tab → **Install a plugin**). It then appears as a card in the source picker, tagged *installed*, with a settings form drawn from your manifest. That folder belongs to root, so plugin code can never rewrite a plugin; copy as root. Where it is:

| Install | Plugins folder |
| --- | --- |
| Compose (CLI, raw compose, a clone) | `$STATE_DIR/router/plugins/` — `./state/router/plugins/` unless you set `STATE_DIR` |
| All-in-one image | `router/plugins/` inside the folder you mount at `/var/sub-wave` |
| Unraid | `router/plugins/` inside the container's *Appdata* path, e.g. `/mnt/user/appdata/subwave/router/plugins/` |

A plugin that reads files from the host (like the folder example) also needs them mounted into the router: a `volumes:` line on the compose `router` service, or an extra path on the all-in-one container (Unraid: *Add another Path, Port, Variable…*), since there the router shares the one container.

> **Plugins are code.** They run inside the router with network access. Install only plugins you have read and trust. The router only sees `state/router/`, not the rest of the station's state, but a plugin can still reach anything the router can reach on the network.

## The manifest

```json
{
  "name": "emby",
  "label": "Emby",
  "description": "Stream an Emby music library.",
  "version": "1.0.0",
  "apiVersion": 1,
  "idPrefix": "emby",
  "entry": "index.mjs",
  "homepage": "https://emby.media",
  "config": [
    { "key": "url", "label": "Server URL", "type": "url", "required": true, "env": "EMBY_URL", "placeholder": "http://emby:8096", "affectsIds": true },
    { "key": "apiKey", "label": "API key", "type": "secret", "required": true, "env": "EMBY_API_KEY" },
    { "key": "user", "label": "User", "type": "string", "help": "Whose favourites to use.", "affectsIds": false }
  ]
}
```

| Field | Rule |
| --- | --- |
| `name` | `^[a-z][a-z0-9-]{1,31}$`. Unique; a plugin cannot take a built-in's name (`mock`, `navidrome`, `jellyfin`, `plex`). |
| `apiVersion` | `1`. The router refuses a plugin written for an API version it does not implement, and says so in the admin UI. |
| `idPrefix` | `^[a-z][a-z0-9]{1,5}$`. Unique. Your ids are published as `<idPrefix>-<native id>`. |
| `entry` | Relative path inside the folder. Defaults to `index.mjs`. |
| `config[]` | The settings form. `type` is `url`, `string`, `secret`, `number`, `boolean` or `select` (`select` needs `options: [{ value, label }]`). `secret` values are write-only in the UI. `env` names a variable that overrides the field and locks it in the form. Give the server address the `url` type: a stored secret is reused only while every `url` field is unchanged, so it is never sent to a new host. `affectsIds: true` marks a setting that changes the ids you publish (a server address, a library section); `affectsIds: false` one that does not (a display toggle). Changing a marked setting makes the station re-link its library (tags, likes, the blocklist) by metadata; mark at least one field either way, or every non-secret field counts. |
| `devOnly` | Optional boolean, for development and tests only (the demo library sets it). The router still loads, lists and serves it; the controller hides it from the operator unless it is already selected or `SUBWAVE_DEV_PLUGINS=1`. |

## The module

```js
export default (ctx) => ({
  async song(id) { … },
  // …
});
```

The default export is a factory the router calls with a context whenever the operator's selection is (re)applied. The types are published as [`@subwave/source-sdk`](../router/source-sdk/README.md) (`defineSource`, `SourceFactory`, `Song`, …): `npm install --save-dev @subwave/source-sdk`. It is a dev dependency, because a plugin ships as one module with nothing installed beside it: `defineSource` is only a convenience that returns the factory unchanged, so either bundle it or type a plain-JS module with JSDoc (`/** @type {import('@subwave/source-sdk').SourceFactory} */`, as the folder example does). The package's major version is the plugin `apiVersion`. It is built from [`router/src/sdk/`](../router/src/sdk/), so to build against a contract change that has not been released yet, copy `types.ts` from there instead. A plugin ships as **one bundled ES module**: nothing is installed inside the container, so either use only Node built-ins (`node:fs`, `node:crypto`, `fetch`) or bundle your dependencies (esbuild, rollup). A backend that needs another language belongs in its own service that your plugin talks to over HTTP.

### The context

| `ctx.` | |
| --- | --- |
| `config` | The form's values: environment overrides applied, manifest defaults filled, required fields guaranteed present. |
| `fetch` | `fetch` with a 20s default timeout for the server to start answering (the headers). The body is not on that clock, so a `{ response }` you return from `stream()` can take as long as the track does. Pass your own `signal` to change it. |
| `log` | `info` / `warn` / `error`, prefixed with your plugin name in the router log. |
| `dataDir` | A writable folder only you use (`state/router/data/<name>`). |

Keep the factory cheap: no network calls in it. Build state lazily on first use, and implement `close()` if you start timers. When the operator saves or rescans, the router builds the new instance first and closes yours once the requests using it have finished.

### Two rules that make plugins simple

1. **Use your backend's own ids.** Return them as they are; the router namespaces everything you emit and strips the prefix from everything it hands you. Ids must be **stable across restarts** — the station stores them in its library database, likes, blocklist and stem cache. Derive them from the backend (or, like the folder example, from something on disk), never generate them per run.
2. **Return loose objects.** Only `id` and the name/title are required. Leave out anything you do not know — the router fills neutral defaults (year 0, no genres, no ReplayGain). Never invent a measurement: a `replayGain` of 0 dB reads as "measured, needs no change". The same goes for `explicitStatus` (send `'explicit'`, `'clean'`, or `''` for a file you read and found untagged; leave it out if your backend does not read the tag, since a clean show only holds back `'explicit'`) and for the file's `samplingRate`, `bitDepth` and `channelCount` (leave them out when unknown, never 0).

### Required ops

| Op | Returns |
| --- | --- |
| `song(id)` | `Song` or `undefined` |
| `album(id)` | `{ album, songs }` or `undefined` |
| `artist(id)` | `{ artist, albums }` or `undefined` |
| `genres()` | `[{ name, songCount?, albumCount? }]` |
| `albumList(type, size, offset)` | `Album[]`; `type` is `alphabeticalByName`, `newest`, `frequent` or `random`. The library walk pages this to the end, so honour `offset`. If your backend caps its page size, return what it gives: the router asks again from where you stopped, until a page comes back empty. |
| `songsByGenre(genre, count, offset)` | `Song[]` |
| `randomSongs(size, { genre?, fromYear?, toYear? })` | `Song[]` — the station's fallback; never return an empty list from a non-empty library. |
| `search(query, { artistCount, albumCount, songCount })` | `{ artists, albums, songs }`; an empty query may return everything. |
| `stream(id, { range })` | see below |
| `coverArt(id, size)` | `{ contentType, data }` or `{ url, headers? }`, or `undefined` for no picture. Asked with a song id **or** an album id. A `url` that answers 404, 410 or 400 means no picture; any other error is reported as your backend failing. |

Return `undefined` for an id that does not exist. **Throw** for real failures (server down, bad credentials) — the router reports a throw as *unreachable*, and a wrong password must not look like an empty library.

### Streaming

`stream()` says where the bytes are; the router does the HTTP:

```js
return { url: 'https://backend/file/123', headers: { Authorization: '…' } }; // the router fetches it, forwarding Range
return { response };                                                         // a fetch() Response you already made
return { body, status: 206, headers: { 'content-type': 'audio/flac', 'content-length': '…', 'content-range': '…' } };
```

`body` may be a web `ReadableStream`, any async iterable of bytes (a Node file stream works), or a `Uint8Array`. When a client hangs up — including before the first byte — the router cancels a `ReadableStream` and destroys a Node stream. A bare async generator that has not started never runs its `finally`, so open files and connections inside the generator body, or hand over a stream. Send the file's real content type: the router **refuses** JSON, XML, HTML and text bodies, because the station's downloaders write whatever arrives to disk. Honour `range` when you can; Liquidsoap downloads whole files, but other clients seek.

### Optional ops

Leave any of these out and the station degrades instead of failing — the admin UI shows which capabilities a source has.

| Op | Gives the station |
| --- | --- |
| `artists()` | the artist list (episode shows, artist spotlights) |
| `artistInfo(id, count)` | bios, similar artists, tags |
| `similarSongs(id, count)` | the "more like this" picker signal; `id` may be a song or an artist |
| `sonicSimilar(id, count)` | audio-based neighbours, most similar first (the OpenSubsonic `sonicSimilarity` extension / `getSonicSimilarTracks`); a separate picker signal from `similarSongs`, never answer one from the other. Leave it out when your backend cannot measure sound |
| `topSongs(artistName, count)` | an artist's most-played tracks |
| `lyrics(id)` | `{ lines }`, `null` for "no lyrics", `undefined` for "no such song" |
| `starred()` / `starredSongs()` / `star(ids)` / `unstar(ids)` | favourites both ways |
| `playlists()` / `playlist(id)` / `createPlaylist` / `overwritePlaylist` / `updatePlaylist` / `deletePlaylist` | playlists both ways. `playlists()` is called often, so when your backend lists playlists with their totals, return `songCount` and `duration` (seconds) with `songs: []` and skip reading each one; `playlist(id)` must always carry the songs |
| `scrobble(id, { submission, time })` | play counts on your backend |
| `scanStatus()` | `{ scanning, count? }` — the station holds library pruning while your backend rescans. If your first read of a library can take longer than ten seconds (a long playlist, a slow index), report `scanning: true` and the tracks read so far as `count` while it runs: the admin's connection test then waits and shows the progress instead of reporting no answer. Share that read across instances (a module-level map), because every press of Test builds a new one |
| `stats()` | library counts, and the router's health probe |
| `capabilities.sonicSimilarity` | advertise the OpenSubsonic `sonicSimilarity` extension (served by `similarSongs`). Kept for older plugins; read only when `sonicSimilar` is absent — implement that instead |

## Test it

The conformance kit runs the contract the station relies on, through the router's own enforcement layer. It ships in the SDK package, so it needs no SUB/WAVE checkout:

```bash
npx @subwave/source-sdk conformance /path/to/my-source --config url=http://emby:8096 --config apiKey=…
```

From a checkout (for a contract change that isn't released yet), the same kit is `npm --prefix router install && npm --prefix router run conformance -- /path/to/my-source …`.

It checks the manifest, every required op, that ids are publishable and stable across two independent instances, that `stream` returns at least 4 KiB of non-text audio, Range handling, cover art, and each optional op you implement. Add `--allow-writes` to also exercise stars and a scratch playlist (it deletes what it creates). It exits non-zero on any failure, so it can gate your plugin's own CI.

Then, in the admin UI: install, **Rescan plugins**, pick its card, fill in the settings and press **Switch to …**, which tests it before anything changes. The **Source channels** tab shows its counts, latency and capabilities, **Signal path** shows each request the station makes to it, and the Doctor reports a plugin that failed to load under *plugins*.

## Versioning

Bump your `version` freely. `apiVersion` changes only when the router's contract does; the router lists incompatible plugins with the reason rather than loading them.
