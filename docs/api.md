# The SUB/WAVE API

SUB/WAVE exposes a large HTTP API, an [MCP server](./mcp-server.md), Icecast
stream mounts, and outbound [webhooks](../controller/src/routes/webhooks.ts).
The easiest way to discover and try all of it is the built-in **Connect** page.

## Connect (admin → Connect)

Sign into the admin panel and open **Connect** (`/admin/connect`). It has four
tabs:

- **Endpoints** — the curated integration subset of the HTTP API, grouped and
  searchable. Each endpoint expands to its description, parameters, a sample
  response, a *Copy as curl* button, and an inline **playground** that fires the
  real request against this station (admin auth is handled for you). Endpoints
  that change the live broadcast are flagged `on-air` and ask for confirmation
  before sending.
- **MCP** — connect an agent (Claude Code, Claude Desktop, any MCP client) to
  the station's [20 MCP tools](./mcp-server.md). The controller serves MCP over
  HTTP at `/api/mcp`, so the tab gives a copy-ready `claude mcp add --transport
  http …` command with this station's URL — no clone, no local process. A stdio
  setup is offered as the local-only alternative.
- **Integrations** — the stream URLs (with live on/off state per mount),
  now-playing feeds, and paste-ready recipes for **Music Assistant** and **Home
  Assistant**. To send listener requests from a Home Assistant dashboard or
  from Assist, see [Request a song from Home Assistant](./homeassistant/README.md).
- **Webhooks** — the push direction: register outbound HTTP POSTs that fire on
  station events (track changes, likes, requests, on-air segments), with every payload
  shape documented. Each payload names the `station` that sent it, so one receiver
  can serve several.

## Building a public station page

The unauthenticated reads are enough to render a full programming guide without
an admin credential:

- `GET /schedule` — show definitions, the 7×24 grid, and a persona index
  (`id`, `name`, `tagline`, `avatar`). Each show carries `personaId` for its
  host and `guestPersonaIds` for its co-hosts; both are ids you join against
  that index, and both are resolved against the live roster, so a persona
  deleted after the show was saved simply drops out. `personaId` is `''` for a
  show that draws its host per episode: say "Host", and take the real cast from
  `/now-playing`'s `context.activeShow` while it is on air.
- `GET /personas` — the same persona index on its own, for a "meet the DJs"
  page that doesn't need the week grid.
- `GET /dj` — who is on air *right now* (a scheduled show can put someone other
  than `activePersonaId` behind the mic).
- `GET /now-playing` — the current track, plus `context.activeShow` with the
  live show's host and guests already hydrated. `duration` is the span of its own
  file the track airs. A stem clip that brings it in or takes it out keeps it on
  air longer, and `onAirSec` is then that whole time, from the track's start: run
  a progress bar to `onAirSec` when it is there, else to `duration`. The same
  pair is on `GET /state`'s `current`.
- `GET /lyrics/current` — lyrics for the track a listener is hearing, when the
  operator has the Lyrics panel on (see **Lyrics** below).
- `GET /now-playing/peaks` — waveform bars for the track a listener is hearing
  (see **Waveform bars** below).

**Show text for listeners.** A show carries two pieces of text. `description`
(up to 300 characters, `''` when the operator has not set one) is written for
listeners. `topic` is the DJ's brief: instructions written for the model, often
long. Show `description` when it is non-empty and fall back to `topic` when it is
empty, which is what the web player does. Both `/schedule`'s shows and
`/now-playing`'s `context.activeShow` carry both fields; `description` is absent
from an older controller, so treat a missing key as empty.

**Persona souls are opt-in.** A persona's `soul` is its system prompt rather
than a written bio, so the roster-wide reads above publish it only when the
operator turns on **Settings → Station → Public API → publish persona souls**.
Off (the default), the field is *absent* rather than empty — both `/schedule`
and `/personas` report which mode you're in via `soulsPublished`, so a client
can hide the bio column instead of rendering blank cards. `tagline` is the field intended for
public display and is always present. `GET /dj` publishes the on-air persona's
soul regardless, as it always has.

## Three auth classes

Every documented endpoint falls into one of three, and the Connect page badges
each one:

- **public** — no credential. `/health`, `/now-playing`, `/state`, `/schedule`,
  `/personas`, `/dj`, `/request`.
- **station** — the station's *listener* password (**Settings → Privacy**), a
  different secret from the admin one and a different gate: **open on a public
  station, closed on a private one**. `GET /similar-tracks` is the first of
  these. It is what lets an operator point a call-in agent at their library
  without handing it the admin console.
- **admin** — HTTP Basic with `ADMIN_USER` / `ADMIN_PASS`. `/dj/*`, `/library/*`,
  `/settings`, `/sfx`, `/jingles`, and everything else operational.
  Ten different wrong passwords lock the client for 15 minutes: a `429` with
  `Retry-After` and `{"code":"admin_locked"}`, which refuses the right password
  too. Re-sending one wrong password counts once. A client that draws its own
  sign-in form checks a password with `GET /admin-auth` (`204` when right, a
  `401` with no Basic challenge when wrong). Once three or fewer tries are left,
  that `401` carries `X-Admin-Attempts-Remaining` (`3` down to `0`, where `0` is
  the try that locked), so the form can warn before the lock. Earlier wrong
  tries carry no count. Every route behind the same sign-in gate
  (`requireAdminUi`) sends it the same way, which is `GET /admin-auth` and the
  console's `GET /geocode`; no ordinary admin route does. See
  [the login recovery notes](updating.md#the-admin-console-wont-accept-your-login).

A station-gated read takes the password in any of three carriers, tried in that
order:

```bash
curl -H "x-station-auth: $STATION_PASSWORD" '…/api/similar-tracks?id=a1b2c3'
curl -H "Authorization: Bearer $STATION_PASSWORD" '…/api/similar-tracks?id=a1b2c3'
curl '…/api/similar-tracks?id=a1b2c3&auth=<password>'
```

**Prefer the header.** `?auth=` exists because it is the same token the Icecast
stream mount already takes (`web/lib/stationAuth.ts`), so a client that has
already built a stream URL needs nothing new — but a query string lands in
reverse-proxy access logs, browser history and `Referer`. Use it only where a
header is genuinely not available. An `Authorization: Basic` header is never
read as a station token: admin credentials are a separate secret and accepting
them here would quietly widen the gate.

Failed attempts on a station-gated read are rate-limited per IP (20 per 15
minutes) in their **own** counter — spending them cannot lock a listener out of
the player's password box, which has a separate one.

## Listener requests

`POST /request` takes a listener's free-text request (see the Connect page for
the receipt and `GET /request/:id` polling). A client can tell whether the
request line is open **before** a listener types, from `GET /state` →
`requests`. This field is a public contract:

```json
{ "requests": { "open": true } }
```

```json
{
  "requests": {
    "open": false,
    "reason": "show",
    "message": "Requests are closed during Harbour Session. They reopen when the show ends."
  }
}
```

- `open: true` carries nothing else. `open: false` always carries `reason`
  and `message`, and nothing else.
- `reason` is `"station"` (the operator turned requests off for the station:
  **Settings → Station → Listener requests**, or `REQUESTS_DISABLED`) or
  `"show"` (the show on air, by schedule or takeover, has **Close listener
  requests** on). The station switch wins when both apply.
- `message` is the line to show in place of the request form: one line of
  plain text, never markup, ready to show as it is. Render it as text, not
  HTML, since it can carry the operator's show name. The lines are
  `Requests are temporarily closed.` for `station`, and
  `Requests are closed during <show>. They reopen when the show ends.` for
  `show` (`Requests are closed during this show. They reopen when it ends.`
  for a show with no name). When the show after it closes requests too, the
  `show` line makes no promise to reopen:
  `Requests are closed during <show>, and the show after it keeps them closed.`
  Show the line you are given rather than rebuilding it from `reason`.
- **A missing `requests` field means open.** A controller from before this
  field publishes none, and its `POST /request` still answers for itself.
- The field follows the clock and the schedule: when a closing show starts or
  ends, by the weekly grid or a takeover, the next `GET /state` says so, with
  no restart. A request accepted before a closing show starts that would air
  inside it is dropped before it airs, though its `GET /request/:id` status
  still reads as accepted. Players poll `/state` every 5 s, so a client's copy can lag by
  its own poll interval.

`GET /state` and `POST /request` read one decision. Whenever `requests.open`
is `false`, `POST /request` answers `503 { "success": false, "message" }` with
the same `message`, before it looks anything up. The reverse does **not** make
every request succeed: `POST /request` can still answer `503` while `/state`
says open, when nobody is tuned in (the DJ is on autopilot and the request
line reopens the moment someone listens), or while the operator has the station
off air. That pause is left out of
`requests` on purpose: the client asking is often the first listener, and
showing them a closed line would be wrong the moment they tune in. Handle a
`503` from `POST /request` by showing its `message`, whatever `/state` said.
The usual `400` and `429` answers apply as well.

## Lyrics

`GET /lyrics/current` serves lyrics to listener-facing players and custom
skins. It is on by default, and the operator can turn it off under **Settings →
Listeners → Lyrics** (`settings.lyrics.enabled`); while off it answers `403` and
`GET /state` carries `lyrics: { enabled: false }`, which is how a skin knows to
hide its panel. It is
a **station** read, gated like `/similar-tracks`: open on a public station, and
on a private one it needs the station password (`x-station-auth` header).

A listener hears the stream `stream.bufferSeconds` behind the live edge, so a
player passes the track it is showing as `?songId=` (now-playing's
`subsonic_id`). The station answers for the on-air track or one of the three
before it, and refuses anything older with `409`. Without `songId` it answers
for the on-air track.

```json
{
  "songId": "abc123",
  "synced": true,
  "offsetMs": 0,
  "lines": [
    { "startMs": 12500, "text": "First lyric line" },
    { "startMs": 15300, "text": "Second lyric line" }
  ],
  "source": "music-server",
  "pending": false
}
```

- `startMs` is on the **played** timeline: when the dead-air trim cut a silent
  head off the track, the lines are already moved back by the same amount, so a
  player compares them with elapsed time since the track started. Untimed
  lines carry `null` and `synced` is `false`.
- `offsetMs` is the station's correction for this track's lyric file, set by
  the operator. It is not folded into the lines; a player adds it at render
  time: `effectiveElapsedMs = elapsedSinceTrackStartMs + offsetMs`. Positive
  advances the highlighting, negative delays it.
- Empty `lines` means the track has no lyrics, or the item is not a library
  track (`songId: null`). Instrumental placeholders (`[au: instrumental]`) count
  as no lyrics, and so does a music server without the OpenSubsonic lyrics
  endpoint (it answers that call with HTTP 404 or 501).
- `503` means the music server did not answer. It is never "no lyrics": retry
  after the `Retry-After` seconds.
- `source` is where the lines came from: `music-server`, or `lrclib` (below).
  It is `null` when there are no lines. A player can credit LRCLIB with it.
- `pending: true` means the station is still looking the track up on LRCLIB and
  the answer may improve, so ask again after a few seconds. Both fields are
  optional: a station from before the fallback omits them.

**The LRCLIB fallback.** With **Settings → Listeners → Lyrics panel → LRCLIB
fallback** on (`settings.lyrics.lrclib`, on by default, and only while the
panel itself is on), a track whose music-server lyrics are untimed or missing is
looked up on [LRCLIB](https://lrclib.net) when it joins the queue, and again
when it goes on air if that first try failed. That sends the
track's artist, title, album and length to lrclib.net, or to `LRCLIB_URL` for a
self-hosted instance. Only a file within 2 seconds of the track's length is
used, so a different cut is not timed against this one. The music server's
timed lyrics always win, and LRCLIB lyrics reach this panel only, never the
DJ's vocal timing. The station remembers each answer, so a track is asked about
once (a miss again after 30 days). The station offset and the trim shift apply
to LRCLIB lines exactly as to the music server's.

The operator sets the correction with `PUT /lyrics/offsets/:trackId` (admin),
body `{ "offsetMs": 2900 }`, a whole number from `-30000` to `30000`; `0`
clears it. It applies to every listener. The Classic and Drift players show
synced lyrics on the stage (Classic beside the track info, Drift as the centre of
the page), and their timing controls (beside **♪ Lyrics**) offer this control to
a browser signed in to the admin console. A listener hides or shows lyrics with
the lyrics button beside the track, or `L`. The native app shows them on its Live
page under a one-row track header, applies this offset, and offers only the
device's own timing nudge, since it has no admin sign-in.

## Waveform bars

`GET /now-playing/peaks?n=120&songId=…` gives a player the real shape of the
track it is playing, for drawing under its seek bar. It is a **station** read,
gated like `/lyrics/current`: open on a public station, and on a private one it
needs the station password.

```json
{
  "id": "abc123",
  "play": "on-air",
  "peaks": [0.12, 0.31, 0.88, 1, 0.94, 0.4],
  "durationMs": 164000,
  "scale": "loudness",
  "cueInMs": 850,
  "cueOutMs": null
}
```

- The bars are the same ones the admin's `GET /library/track/:id/peaks` gives
  when it names no range (its close view, `scale: "rms"`, is never answered here):
  `n` bars (default 200, 1–2000) from 0 to 1 across the **whole file**, 0 to
  `durationMs`. `scale: "loudness"` means a bar is short-term loudness as an
  amplitude against the track's own loudest point, so it shows the track's
  shape (intro, breakdown, drop, fade) rather than its transients. Draw only a
  scale you know.
- `songId` is the track the player is showing (now-playing's `subsonic_id`).
  The station answers for the on-air track, one of the three plays before it,
  or the first row up next on `GET /state`, and `play` says which (`on-air`,
  `recent`, `next`). Anything else gets a `409`, so the read cannot walk the
  library. Without `songId` it answers for the on-air track.
- `cueInMs` and `cueOutMs` are the span of the file this play airs, after the
  dead-air trim, a length cap, a show-boundary fade or a blend, with the part
  that airs inside the stem clips either side of it. `null` means
  the file's own start or end. The listener's clock (elapsed since the track
  started) is file time less `cueInMs`, so the playhead sits at
  `cueInMs + elapsedMs` on the bars. For `play: "next"` they are a forecast
  until the track airs.
- `peaks: null` with a `reason` (`not-measured`, `no-curve` or `too-short`)
  means the station has no bars for this track: keep a stand-in. A track
  measured as silence from end to end is `no-curve`, never a row of zeros. The
  curve comes from the whole-file analysis pass, which is opt-in
  (`ANALYZE_WHOLE_FILE=1`), so on a station that has not run it every track
  answers `not-measured`. `404` means the track is not in the library.
- The answer holds for the whole play. It carries an `ETag` and
  `Cache-Control: private, no-cache`, so fetch it once when the track changes,
  not on every poll; a repeat with `If-None-Match` gets a `304`.

## BPM Analysis review (admin)

The Library's **BPM Analysis** tab re-measures a track's Track, Head and Tail
tempos and lets the operator choose what to save
(`docs/internals/music.md`, Track, Head and Tail BPM). Every route needs
`admin`. Bodies are JSON, validated by `controller/src/schemas/bpm-review.ts`,
and a malformed one gets a `400` with one request-level `error`.

| Route | Body / query | Answer |
| --- | --- | --- |
| `GET /library/suspect-bpm` | `offset`, `limit` (1–100, default 50), `reviewed=1` for decided rows, `view=all\|review\|eligible\|no-beat\|hybrid\|hybrid-saved` | `{ total, rows, trust, job, history, noBeat?, hybrid? }`: `trust` is each correction kind's listening evidence and the bar it must clear |
| `POST /library/suspect-bpm/availability` | `{ limit, ids? }` | `{ canApply, count, token }`: whether the scope holds a preview that apply would save |
| `POST /library/suspect-bpm/scan` | `{ mode: "preview"\|"apply"\|"upgrade"\|"remeasure", limit, ids?, approvalToken?, guardedIncreases? }` | `202 { job }`; `400` for `guardedIncreases` outside `upgrade` or with Beat Grids off; `409` when maintenance or another run is going, or, for `apply`, nothing in scope is eligible |
| `POST /library/suspect-bpm/cancel` | — | `{ job }`; `409` with no run going |
| `POST /library/suspect-bpm/decision` | `{ id, accept, bpm, proposed, token?, choices? }` | `{ ok: true }`; `409` when the track or its preview changed |
| `POST /library/suspect-bpm/undo` | `{ id, bpm, token?, releaseOnly? }` | `{ ok: true }`; `409` when the track changed |
| `POST /library/suspect-bpm/hybrid` | `{ id, action: "accept"\|"undo", basic, proposed }` | `{ ok: true }`; `409` when the track, its grid or the suggestion changed |
| `POST /library/suspect-bpm/undo-scan` | `{ batch }` | Restore matching changes from the latest eligible batch |

- `limit` is a whole number, `0` for no limit. `ids` is 1–10,000 track ids;
  absent or `null` means the library in its usual order.
- `bpm` is the stored BPM the client was shown, and `proposed` the proposal:
  a decision on a track whose stored tempo has moved since is refused.
- `token` is the row's preview token, `null` for a row without a preview.
  `choices` picks a value per reading, each `stored`, `proposed`, `half` or
  `double`: `{ track, head, tail }`. The server works out the tempos from the
  saved preview. The one BPM a client may send is its own Track tempo (30 to
  300, with `head` and `tail` both `stored`), for a single previewed track.
- `view=hybrid` lists Hybrid suggestions in `hybrid`, and `view=hybrid-saved`
  the saved ones: each has
  `basic`, `proposed` and a `disposition` (`increase`, `largeIncrease`,
  `aboveCeiling`, `nearDouble`, `decrease`). `guardedIncreases: true` lets that
  one upgrade save the `increase` ones, and nothing else. `hybrid` accepts any
  one of them as listed, or undoes a saved one, however it was saved.
- `releaseOnly: true` clears a decision a later analysis made stale without
  rewriting any tempo.
- Apply requires the current availability token as `approvalToken`. A preview never writes `tracks`. A scan runs in the background; poll
  `GET /library/suspect-bpm` for `job` (`status`, counters, `waiting` while it
  yields to library maintenance, an analyzer job or Quiet times).

## OpenAPI

The Connect page's **Download OpenAPI** button (and `GET /api/connect/openapi.json`,
admin-gated) returns an OpenAPI 3.1 document generated from the same catalog.
Import it into Postman/Insomnia or use it for client codegen.

## Where the catalog lives

The documented surface is a single hand-curated manifest in the controller:
[`controller/src/connect/catalog.ts`](../controller/src/connect/catalog.ts).
A drift guard (`npm run test:connect` in `controller/`) asserts every documented
endpoint still resolves to a real Express route, so the explorer can't rot. To
document a new endpoint, add an entry there — the admin page, the OpenAPI export,
and the test all pick it up.
