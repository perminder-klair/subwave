// The Connect catalog — the single, hand-curated source of truth for the
// admin "Connect" page (API explorer + playground), the OpenAPI export, and
// the integration recipes. It documents the *integration subset* of the HTTP
// API: the ~50 endpoints a listener, hardware player, agent, or home-automation
// hub would actually call — not every internal onboarding/backup/doctor route.
//
// Three exports:
//   ENDPOINTS      — the documented HTTP endpoints, grouped for display.
//   MCP_TOOLS      — the tools the subwave-mcp server exposes (mirrors
//                    mcp-subwave/src/index.ts + docs/mcp-server.md).
//   STREAM_MOUNTS  — the Icecast stream mounts, keyed to their settings flag.
//
// Paths are written WITHOUT the `/api` prefix, matching how the web layer's
// adminFetch and the controller's own routers mount them. The route layer
// (routes/connect.ts) resolves the absolute origin at request time.
//
// A drift guard (scripts/connect-catalog.test.ts) asserts every ENDPOINT path
// here still exists in a real Express router, so a renamed/removed route can
// never leave a dead entry in the explorer.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface ParamDoc {
  name: string;
  required?: boolean;
  description: string;
  example?: string | number | boolean;
}

export interface EndpointDoc {
  method: HttpMethod;
  // As mounted on the router, no `/api` prefix. `:id`-style path params.
  path: string;
  // Short imperative label for the list row.
  summary: string;
  // Longer prose for the expanded card.
  description: string;
  // 'none'    — open to anyone.
  // 'admin'   — HTTP Basic, ADMIN_USER / ADMIN_PASS.
  // 'station' — the STATION password (settings.privacy.password), which is a
  //   different secret and a different gate: open on a public station, closed
  //   on a private one. See middleware/station-auth.ts.
  auth: 'none' | 'admin' | 'station';
  // True when calling it changes the live broadcast (speaks, queues, skips).
  // Drives the playground's confirm step and an "on-air" badge.
  mutatesAir?: boolean;
  pathParams?: ParamDoc[];
  queryParams?: ParamDoc[];
  // Pre-fills the playground's JSON body; also the OpenAPI requestBody example.
  bodyExample?: Record<string, unknown>;
  // Hand-written 200-response sample. Illustrative, not exhaustive.
  responseExample: unknown;
}

export interface EndpointGroup {
  id: string;
  label: string;
  blurb: string;
  endpoints: EndpointDoc[];
}

export interface McpToolDoc {
  name: string;
  title: string;
  description: string;
  // The controller endpoint(s) it wraps, for the "what does this call" column.
  endpoint: string;
  auth: 'none' | 'admin' | 'station';
  mutatesAir?: boolean;
}

export interface StreamMountDoc {
  mount: string;
  format: string;
  codec: string;
  description: string;
  // Which settings.stream flag gates it. `null` for the always-served floor.
  settingFlag: 'opusEnabled' | 'flacEnabled' | 'aacEnabled' | null;
  alwaysOn: boolean;
}

// ---------------------------------------------------------------------------
// HTTP endpoints
// ---------------------------------------------------------------------------

export const ENDPOINT_GROUPS: EndpointGroup[] = [
  {
    id: 'station',
    label: 'Station & Now Playing',
    blurb:
      'Public, unauthenticated reads. What is on air right now, the queue and ' +
      'history, the DJ persona, the weekly schedule, and the live Booth feed. ' +
      'This is what a listener client, a dashboard card, or a home-automation ' +
      'sensor polls.',
    endpoints: [
      {
        method: 'GET',
        path: '/health',
        summary: 'Liveness probe',
        description:
          'Cheap liveness check. Returns as soon as the controller is up. Use it ' +
          'for uptime monitors and readiness gates.',
        auth: 'none',
        responseExample: { status: 'on-air' },
      },
      {
        method: 'GET',
        path: '/now-playing',
        summary: 'Current track + station context',
        description:
          'The live track (title/artist/album, cover-art id, genre/BPM/key/mood ' +
          'when the track is analysed), station context (time, weather, dominant ' +
          'mood), the on-air DJ persona and any active show, live listener count, ' +
          'and a structured `stream` descriptor listing which mounts are live. ' +
          'This is the primary feed for now-playing displays and metadata sensors.',
        auth: 'none',
        responseExample: {
          nowPlaying: {
            title: 'Midnight City',
            artist: 'M83',
            album: 'Hurry Up, We\'re Dreaming',
            subsonic_id: 'a1b2c3',
            genre: 'Synthpop',
            bpm: 105,
            musicalKey: 'F#m',
            moods: ['nocturnal', 'euphoric'],
          },
          context: { time: 'evening', weather: 'clear', dominantMood: 'nocturnal' },
          dj: { name: 'Frequency', tagline: 'after-dark selector', station: 'SUB/WAVE' },
          activeShow: null,
          listeners: 3,
          streamOnline: true,
          stream: { mount: '/stream.mp3', format: 'mp3', bitrate: 128, opusEnabled: false, flacEnabled: false, aacEnabled: false },
          llmTokens: 184213,
          timezone: 'Europe/London',
        },
      },
      {
        method: 'GET',
        path: '/lyrics/current',
        summary: 'Lyrics for the track a listener is hearing',
        description:
          'Lyrics for a library track, normalized from the music server\'s ' +
          'structured lyrics, or from LRCLIB for a track the music server has no ' +
          'timed lyrics for when the operator has that fallback on (`source` says ' +
          'which; `pending: true` means a lookup is running, so ask again shortly). ' +
          'A listener hears the stream a buffer behind the live ' +
          'edge, so pass the `songId` the player is showing; the station answers ' +
          'for the on-air track or one of the three before it, and 409s anything ' +
          'older. Omit it for the on-air track. Timed lines carry `startMs` on the ' +
          'PLAYED timeline (a trimmed silent head already taken off), so compare ' +
          'them with elapsed time since the track started; untimed lines carry ' +
          'null. `offsetMs` is the station\'s correction for this track: add it to ' +
          'elapsed time before choosing the active line. Empty `lines` means the ' +
          'track has no lyrics (or is not a library track). A 503 means the music ' +
          'server did not answer — retry after `Retry-After`, never read it as "no ' +
          'lyrics". 403 when the operator has the Lyrics panel switched off. ' +
          'Station-gated like `/similar-tracks`: open on a public station.',
        auth: 'station',
        queryParams: [
          {
            name: 'songId',
            description: 'The track the player is showing (now-playing\'s `subsonic_id`). Omit for the on-air track.',
            example: 'a1b2c3',
          },
        ],
        responseExample: {
          songId: 'a1b2c3',
          synced: true,
          offsetMs: 0,
          lines: [
            { startMs: 12500, text: 'First lyric line' },
            { startMs: 15300, text: 'Second lyric line' },
          ],
          source: 'music-server',
          pending: false,
        },
      },
      {
        method: 'GET',
        path: '/now-playing/peaks',
        summary: 'Waveform bars for the track a listener is hearing',
        description:
          'Bars from 0 to 1 across the whole file, read off the loudness curve the ' +
          'whole-file analysis pass stored (`scale: \'loudness\'`: short-term loudness ' +
          'as amplitude against the track\'s own loudest point; draw only scales you ' +
          'know). Pass the `songId` the player is showing: the station answers for the ' +
          'on-air track, one of the three before it, or the first row up next ' +
          '(`play` says which; `next` cues are a forecast until it airs), and 409s ' +
          'anything else. `cueInMs`/`cueOutMs` give the span of the file this play ' +
          'airs (null: the file\'s own start or end), so the listener\'s clock is file ' +
          'time less `cueInMs`. A track the pass has not read, or measured as silence ' +
          'from end to end (`no-curve`), answers `peaks: null` ' +
          'with a `reason` (`not-measured`, `no-curve`, `too-short`): keep your ' +
          'stand-in. 404 only when the track is not in the library. The answer holds ' +
          'for the whole play: it carries an ETag, so fetch it once per track, not on ' +
          'your poll. Station-gated like `/similar-tracks`: open on a public station.',
        auth: 'station',
        queryParams: [
          {
            name: 'songId',
            description: 'The track the player is showing (now-playing\'s `subsonic_id`). Omit for the on-air track.',
            example: 'a1b2c3',
          },
          {
            name: 'n',
            description: 'How many bars, 1-2000 (default 200).',
            example: '120',
          },
        ],
        responseExample: {
          id: 'a1b2c3',
          play: 'on-air',
          peaks: [0.12, 0.31, 0.88, 1, 0.94, 0.4],
          durationMs: 164000,
          scale: 'loudness',
          cueInMs: 850,
          cueOutMs: null,
        },
      },
      {
        method: 'GET',
        path: '/state',
        summary: 'Queue & history',
        description:
          'The upcoming queue and recent play history, plus the station mode, the ' +
          'active theme id and station timezone. Polled by the web player every 5s ' +
          'alongside /now-playing. ' +
          'Each `current`, `upcoming` and `history` row carries `qid` (the row\'s own ' +
          'opaque id: a track id is not unique, since a block may queue one track ' +
          'twice), `subsonic_id` (the track id, the same one /now-playing publishes), ' +
          '`title`, `artist`, `album`, `requestedBy` (`studio` for an operator\'s ' +
          'queue, a listener\'s name for a request, null for the AI\'s own picks), ' +
          '`queuedAt` and `sent` (true once the row has been handed to the mixer; most ' +
          'rows are, since the drain sends every row that has a successor). Rows that ' +
          'have aired (`current`, `history`) add `startedAt`, `endedAt` once over, and ' +
          '`source`: how it got on air, `ai`, `operator`, `request`, or `auto` for a ' +
          'fallback play the queue did not send. `block` ' +
          '(`{ id, label, index, size }`) marks a row queued by /dj/queue-block, and ' +
          '`stemSeam: true` a row that arrives through a rendered stem blend; both are ' +
          'absent otherwise. `current` adds `heardAt` when a between-tracks jingle ' +
          'delayed it. Upcoming rows add `locked: true` when a pause-and-talk break or ' +
          'a live-mic hold sits ahead of them in the mixer (no edit can move or remove ' +
          'them), `drops` (`[{ id, kind, durationSec }]`, the operator\'s voice drops ' +
          'and placed lines before the row, never their words), and `airsAt`, a ' +
          'live-edge forecast of when the row starts fading in (`airsAtIs: ' +
          '"fade-start"`; `airsAtFrom: "heard"` means the on-air clock already counts ' +
          'any jingle). Current and upcoming rows carry `duration` (playable seconds). ' +
          '`duration`, `airsAt` and the optional fields are absent, never zeroed, when ' +
          'unknown. ' +
          'Queue edits address rows by these ids: DELETE /dj/queue/:trackId takes ' +
          '`subsonic_id` in the path and `qid` as a query parameter; POST /dj/queue/move ' +
          'takes `qid`; every edit sends `queueRev`, the revision of the upcoming order ' +
          'it read, as `expectRev`. ' +
          'Top level: `queueRev`, `nextTransition` (the seam label for the next row, ' +
          'null until it is sent), `autoPick` and `autoLink` (as they act on air), ' +
          '`mode` (`{ mode: "auto" | "assist" | "manual", runsAs, assistAvailable }`), ' +
          '`mic` (`{ state: "idle" | "armed" | "open", since? }`), `pickerBusy`, ' +
          '`needsSetup`, `streamIdle` and `streamIdleWindow` (the idle pause, when no ' +
          'one is listening), `musicStarved` and `musicStarvedSince` (the dead-air ' +
          'guard), `theme`, `ui` (the player skin\'s switches), `lyrics.enabled`, ' +
          '`requests`, `timezone`, `locale`, `privacy` (booleans only) and `station` ' +
          '(`{ id, name, multiStation }`, `id` null on a single-station install). ' +
          '`requests` says whether listener requests are open now: `{ open: true }`, or ' +
          '`{ open: false, reason: "station" | "show", message }` with the plain-text line to show ' +
          'in place of the request form; absent on an older controller, which means open ' +
          '(docs/api.md, Listener requests). ' +
          'The DJ booth log is operator diagnostics and is not part of this read.',
        auth: 'none',
        responseExample: {
          current: {
            qid: '7f2c91a04be3', subsonic_id: 'a1b2c3', title: 'Midnight City', artist: 'M83',
            album: 'Hurry Up, We\'re Dreaming', requestedBy: null, source: 'ai',
            queuedAt: '2026-10-30T14:24:10.000Z', startedAt: '2026-10-30T14:28:02.000Z',
            sent: true, duration: 243.1,
          },
          upcoming: [
            {
              qid: '8d04e3c1f27a', subsonic_id: 'd4e5f6', title: 'Open Eye Signal', artist: 'Jon Hopkins',
              album: 'Immunity', requestedBy: 'studio', queuedAt: '2026-10-30T14:29:40.000Z',
              sent: true, duration: 468.2, airsAt: '2026-10-30T14:32:05.000Z',
            },
            {
              qid: '91b7aa5e08d6', subsonic_id: 'g7h8i9', title: 'Teardrop', artist: 'Massive Attack',
              album: 'Mezzanine', requestedBy: 'Sam', queuedAt: '2026-10-30T14:30:12.000Z',
              sent: false, duration: 330.4, airsAt: '2026-10-30T14:39:43.000Z',
            },
          ],
          airsAtIs: 'fade-start',
          airsAtFrom: 'heard',
          queueRev: '3f9a1c0b7d2e',
          history: [{
            qid: '6e11d8f3a90c', subsonic_id: 'j1k2l3', title: 'Nightcall', artist: 'Kavinsky', requestedBy: null,
            source: 'ai', startedAt: '2026-10-30T14:23:55.000Z', endedAt: '2026-10-30T14:28:02.000Z',
          }],
          nextTransition: 'Normal',
          autoPick: true,
          autoLink: true,
          mode: { mode: 'auto', runsAs: 'auto', assistAvailable: false },
          mic: { state: 'idle' },
          pickerBusy: false,
          needsSetup: false,
          streamIdle: false,
          streamIdleWindow: null,
          musicStarved: false,
          musicStarvedSince: null,
          theme: { active: 'midnight' },
          ui: { boothBuddy: false, skin: 'classic', tuneInOverlay: true },
          lyrics: { enabled: false },
          requests: { open: true },
          timezone: 'Europe/London',
          locale: 'en-GB',
          privacy: { privatePlayer: false, listenerAuth: false },
          station: { id: null, name: 'SUB/WAVE', multiStation: false },
        },
      },
      {
        method: 'GET',
        path: '/dj',
        summary: 'On-air DJ persona',
        description:
          'The effective DJ persona right now — name, tagline, soul blurb, talk ' +
          'frequency, DJ-mode flag, avatar URL, and station name. Reflects the ' +
          'active show\'s persona when a show is on air. `location` is the ' +
          'station\'s on-air location, which operators may deliberately set to a ' +
          'broad area — treat it as approximate, never as a precise position.',
        auth: 'none',
        responseExample: {
          name: 'Frequency',
          tagline: 'after-dark selector',
          soul: 'warm, unhurried, knows the deep cuts',
          frequency: 'moderate',
          djMode: true,
          station: 'SUB/WAVE',
          location: 'London',
        },
      },
      {
        method: 'GET',
        path: '/schedule',
        summary: 'Weekly show schedule',
        description:
          'The listener-facing week view: show definitions, the 7×24 grid, and a ' +
          'persona index (id/name/tagline/avatar), painted in the station\'s ' +
          'timezone. Each show carries `guestPersonaIds` — guest co-hosts, ' +
          'resolved against the live roster — which you join against the persona ' +
          'index by id. Persona `soul` blurbs are included only when the operator ' +
          'turns on Settings → Station → publish persona souls (`soulsPublished` ' +
          'reports which). No admin-only fields.',
        auth: 'none',
        responseExample: {
          personas: [{ id: 'frequency', name: 'Frequency', tagline: 'after-dark selector', avatar: '/persona-avatar/frequency' }],
          shows: [{ id: 'late-shift', name: 'The Late Shift', topic: 'after-hours', mood: 'nocturnal', personaId: 'frequency', guestPersonaIds: ['nyx'] }],
          schedule: { mon: [], tue: [] },
          soulsPublished: false,
          timezone: 'Europe/London',
        },
      },
      {
        method: 'GET',
        path: '/personas',
        summary: 'DJ roster',
        description:
          'The station\'s full DJ roster in one request — id, name, tagline and ' +
          'avatar URL for every persona, for a "meet the DJs" page. Each ' +
          'persona\'s `soul` blurb rides along only when the operator turns on ' +
          'Settings → Station → publish persona souls (`soulsPublished` reports ' +
          'which). `activePersonaId` is the operator-selected persona; a ' +
          'scheduled show can put a different one on air, so use /dj for who is ' +
          'actually speaking right now.',
        auth: 'none',
        responseExample: {
          personas: [
            { id: 'frequency', name: 'Frequency', tagline: 'after-dark selector', avatar: '/persona-avatar/frequency' },
          ],
          activePersonaId: 'frequency',
          soulsPublished: false,
        },
      },
      {
        method: 'GET',
        path: '/session',
        summary: 'Live DJ session feed',
        description:
          'The current DJ session header plus a bounded tail (last 120) of its ' +
          'chat-history turns ({ t, role, kind, text }). Powers the player Booth ' +
          'feed. A spoken line the operator stopped is left out (GET /dj/session ' +
          'has it). Returns nulls when no session is live.',
        auth: 'none',
        responseExample: {
          session: { id: 'auto:evening:nocturnal:1720000000', kind: 'auto', startedAt: 1720000000000, show: null },
          messages: [{ t: 1720000000000, role: 'assistant', kind: 'link', text: 'Two from the after-dark shelf...' }],
        },
      },
      {
        method: 'GET',
        path: '/cover/:id',
        summary: 'Cover-art proxy',
        description:
          'Proxies Subsonic cover art for a track id (from now-playing\'s ' +
          '`subsonic_id`) so clients get artwork without the Navidrome ' +
          'credentials. Heavily cached. Returns an image, not JSON.',
        auth: 'none',
        pathParams: [{ name: 'id', required: true, description: 'Subsonic track/cover id', example: 'a1b2c3' }],
        responseExample: '<binary image/jpeg>',
      },
      {
        method: 'GET',
        path: '/listen.pls',
        summary: 'PLS tune-in file',
        description:
          'A one-paste .pls playlist for hardware/software players (Sonos, VLC, ' +
          'car receivers). Wraps the always-served MP3 mount first, appending any ' +
          'enabled optional mounts. Returns audio/x-scpls text.',
        auth: 'none',
        responseExample: '[playlist]\nNumberOfEntries=1\nFile1=https://radio.example.com/stream.mp3\nTitle1=SUB/WAVE\n',
      },
      {
        method: 'GET',
        path: '/listen.m3u',
        summary: 'M3U tune-in file',
        description:
          'The M3U counterpart to /listen.pls — the same mount list as an .m3u ' +
          'playlist for players that prefer it.',
        auth: 'none',
        responseExample: '#EXTM3U\n#EXTINF:-1,SUB/WAVE\nhttps://radio.example.com/stream.mp3\n',
      },
      {
        method: 'GET',
        path: '/similar-tracks',
        summary: 'Tracks that sound like this one',
        description:
          'CLAP "sounds like" neighbours for a seed track — matched on the actual ' +
          'sound (timbre, instrumentation, production, energy), not on tags, so it ' +
          'works for instrumentals and non-English tracks. Pass `id` (a track id, ' +
          'e.g. now-playing\'s `subsonic_id`) or `q` (free text resolved to a seed). ' +
          'Gated by the STATION password, not the admin one: open on a public ' +
          'station, and on a private one send it as an `x-station-auth` header ' +
          '(preferred), an `Authorization: Bearer` token, or an `?auth=` query ' +
          'param — the last only where a header is not available, since a query ' +
          'string lands in proxy access logs. Never-play ' +
          'tracks are already filtered out. It never errors on a library without ' +
          'audio analysis — `results` comes back empty with a `reason` ' +
          '(`no-audio-index`, `seed-not-found`, `seed-not-analysed`, `no-neighbours`).',
        auth: 'station',
        queryParams: [
          { name: 'id', description: 'Seed track id (preferred over q)', example: 'a1b2c3' },
          { name: 'q', description: 'Free text resolved to a seed track', example: 'jon hopkins immunity' },
          { name: 'limit', description: 'How many results (1–50, default 12)', example: 12 },
        ],
        responseExample: {
          seed: { id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins' },
          results: [
            {
              id: 'd4e5f6',
              title: 'Cirrus',
              artist: 'Bonobo',
              album: 'The North Borders',
              year: 2013,
              genre: 'Electronic, Downtempo',
              genres: ['Electronic', 'Downtempo'],
              duration: 292,
              moods: ['hypnotic'],
              energy: 'medium',
              bpm: 112,
              musicalKey: 'Am',
              instrumental: true,
              similarity: 0.87,
            },
          ],
          reason: 'ok',
          message: null,
        },
      },
    ],
  },
  {
    id: 'requests',
    label: 'Listener Requests',
    blurb:
      'The public request path — the same endpoint the listener request drawer ' +
      'hits. Submit a free-text request; the booth interprets it, picks a track, ' +
      'and you poll for the outcome. Rate-limited per IP.',
    endpoints: [
      {
        method: 'POST',
        path: '/request',
        summary: 'Submit a song request',
        description:
          'Submit a free-text request ("something slower", "play some Bowie"). ' +
          'Returns a 202 receipt with a requestId immediately; the booth resolves ' +
          'it asynchronously. Poll GET /request/:id for the result. Rate-limited ' +
          'and paused when nobody is listening. 503 { success: false, message } while ' +
          'requests are closed (the line GET /state → requests publishes) or nobody is ' +
          'listening (left out of /state on purpose); show its message.',
        auth: 'none',
        mutatesAir: true,
        bodyExample: { text: 'something slower than this', name: 'alex' },
        responseExample: { success: true, requestId: '4f3c…', status: 'pending' },
      },
      {
        method: 'GET',
        path: '/request/:id',
        summary: 'Poll a request outcome',
        description:
          'Poll the outcome of a submitted request. Status walks pending → ' +
          'resolved | rejected | failed. When resolved, carries the matched track ' +
          'and its queue position. 404 (status "unknown") means stop polling.',
        auth: 'none',
        pathParams: [{ name: 'id', required: true, description: 'requestId from POST /request', example: '4f3c…' }],
        responseExample: {
          status: 'resolved',
          success: true,
          ack: 'Cooling it down — here\'s Jon Hopkins.',
          track: { title: 'Open Eye Signal', artist: 'Jon Hopkins' },
          queuePosition: 1,
          message: null,
        },
      },
    ],
  },
  {
    id: 'alexa',
    label: 'Alexa Custom Skill',
    blurb:
          'The self-hosted Alexa Custom Skill integration. Configure the webhook in '
          + 'your own Alexa Developer Console skill and select the stream mount Alexa '
          + 'should play. If listener authentication is enabled, playback uses a '
          + 'temporary signed URL; the station password is never returned.',
    endpoints: [
      {
        method: 'GET',
        path: '/alexa/connection',
        summary: 'Alexa skill configuration',
          description:
            'Admin-only configuration for the deployment-owned Alexa Custom Skill. '
          + 'Returns the station URL, webhook URL, selected stream mount, available '
          + 'stream formats, direct-skill settings, and the signed-token lifetime. '
          + 'Protected listener streams are supported through temporary signed URLs. '
          + 'It never returns station passwords or Alexa credentials.',
        auth: 'admin',
        responseExample: {
          station: 'Example Station',
          streamUrl: 'https://radio.example.com/stream.mp3',
          streamMount: '/stream.mp3',
          streamOptions: [
            { mount: '/stream.mp3', label: 'MP3', enabled: true },
            { mount: '/stream.opus', label: 'Opus', enabled: false },
            { mount: '/stream.aac', label: 'AAC', enabled: false },
          ],
          listenerAuth: false,
          directSkill: { enabled: false, skillId: '', tokenTtlHours: 24 },
        },
      },
      {
        method: 'POST',
        path: '/alexa/connection/test',
        summary: 'Test Alexa skill connection',
        description:
          'Admin-only diagnostic that checks the public HTTPS origin, direct skill '
          + 'configuration, listener accessibility (including signed access for a '
          + 'protected stream), selected stream format, and '
          + 'Alexa webhook reachability using the unsaved draft values in the request body.',
        auth: 'admin',
        bodyExample: {
          enabled: true,
          skillId: 'amzn1.ask.skill.example',
          streamMount: '/stream.mp3',
          tokenTtlHours: 24,
        },
        responseExample: {
          ok: true,
          checks: [
            { id: 'site-url', label: 'Public URL', ok: true },
            { id: 'stream', label: 'Public stream', ok: true },
            { id: 'webhook', label: 'Alexa webhook', ok: true },
          ],
        },
      },
    ],
  },
  {
    id: 'dj-control',
    label: 'DJ Control',
    blurb:
      'Admin-gated operator actions that drive the live broadcast: make the DJ ' +
      'speak, fire a segment or skill, queue an exact track, skip, or rebuild the ' +
      'fallback playlist. These are the surface the MCP server wraps.',
    endpoints: [
      {
        method: 'POST',
        path: '/dj/say',
        summary: 'Make the DJ speak',
        description:
          'Speak text on air now. mode "raw" reads it verbatim; mode "styled" runs ' +
          'it through the DJ voice first. Optional `sfx` plays a stinger under the ' +
          'voice. Heavy-ducked over the music.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { text: 'Locked in on the frequency — more after this.', mode: 'raw', kind: 'dj-speak' },
        responseExample: { ok: true, mode: 'raw', kind: 'dj-speak', spoken: 'Locked in on the frequency — more after this.', sfx: null },
      },
      {
        method: 'POST',
        path: '/dj/segment',
        summary: 'Fire a voice segment',
        description:
          'Trigger a canned segment on demand: station-id, hourly, link, banter, ' +
          'or the programme-intro/feature/outro beats. Show-bound segments need ' +
          'the matching show on air. Bypasses the frequency/budget gates — an ' +
          'explicit operator press always fires.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { type: 'station-id' },
        responseExample: { ok: true, type: 'station-id', spoken: 'You\'re locked into SUB/WAVE.' },
      },
      {
        method: 'POST',
        path: '/dj/skill',
        summary: 'Run a skill segment',
        description:
          'Run a named between-track skill (weather, news, curiosity, a custom ' +
          'skill, …) on demand. The segment director gathers real data and the DJ ' +
          'reads it on air.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { name: 'weather' },
        responseExample: { ok: true, name: 'weather', spoken: 'Clear and cool over London tonight...' },
      },
      {
        method: 'POST',
        path: '/dj/skip',
        summary: 'Skip the current track',
        // No bodyExample on purpose: the playground pre-fills it, and a sample
        // id would turn its default press into a refused targeted skip.
        description:
          'Force-end the current track (operator override). There is no ' +
          'listener-facing skip by design — this is admin-only. Optional body ' +
          '`{ "expectId": "<subsonic_id>" }` (the id from /now-playing) makes it a ' +
          'targeted skip: 409 with a `reason` (track-changed, jingle-on-air, ' +
          'bed-on-air, break-on-air) and nothing skipped unless that track is ' +
          'still the one on air. No body: ends whatever is on air. Either way, 409 ' +
          'with programme-paused while the station is idle-paused or off air.',
        auth: 'admin',
        mutatesAir: true,
        responseExample: { ok: true },
      },
      {
        method: 'GET',
        path: '/dj/session',
        summary: 'Session feed for the operator',
        description:
          'GET /session with the spoken lines the operator stopped still in it, each ' +
          'marked `meta.cut: true` with the length that aired as `meta.durationMs`.',
        auth: 'admin',
        responseExample: {
          session: { id: 'auto:evening:nocturnal:1720000000', kind: 'auto', startedAt: 1720000000000, show: null },
          messages: [{ t: 1720000000000, role: 'segment', kind: 'weather', text: 'Rain by six, and...', meta: { cut: true, durationMs: 2400 } }],
        },
      },
      {
        method: 'POST',
        path: '/dj/speech/stop',
        summary: 'Stop what the DJ is saying',
        description:
          'Fade out the speech on air and drop the rest of that segment. The song ' +
          'plays on; a pause-and-talk break or an instrumental bed gives way to the ' +
          'next song. Sound effects are left alone. No body. 409 with a `reason` ' +
          '(no-speech, programme-paused) and nothing stopped, or 503 ' +
          'mixer-too-old on a broadcast image without the command.',
        auth: 'admin',
        mutatesAir: true,
        responseExample: { ok: true },
      },
      {
        method: 'POST',
        path: '/dj/queue-track',
        summary: 'Queue an exact track',
        description:
          'Push a specific track (an id + title from /dj/search or /dj/recent) to ' +
          'the end of the queue. No DJ intro is generated. Bypasses the dedup guard, so a ' +
          'deliberate manual queue always fires. To make it play next, move its row ' +
          'with POST /dj/queue/move (`to: "next"`); to take a row out, ' +
          'DELETE /dj/queue/:trackId.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity' },
        responseExample: { ok: true, queuePosition: 2, track: { title: 'Open Eye Signal', artist: 'Jon Hopkins' } },
      },
      {
        method: 'POST',
        path: '/dj/queue/move',
        summary: 'Play next, or move a queued track',
        description:
          'Move one upcoming row. This is how to make a track play next: ' +
          '`{ "qid": "<row qid>", "to": "next", "expectRev": "<queueRev>" }` puts it ' +
          'at the front of the queue, so queue it first with /dj/queue-track and then ' +
          'move it. `to` is also "up" or "down" (one place), or an index into ' +
          '`upcoming` (0 first). Take `qid` and `queueRev` from GET /state. ' +
          'One row may already have left the mixer\'s queue on its way to air: nothing ' +
          'moves it or goes ahead of it, so "next" lands right behind it and the ' +
          'answer says `landedAfterCommitted: true`. `moved: false` means the row was ' +
          'already there. Rows the mixer already holds are taken back and sent again ' +
          'in the new order. ' +
          'Every answer, success or refusal, carries `queueRev` and `upcoming` as they ' +
          'are now, so a client redraws from it. Refusals, with nothing moved: 409 ' +
          '`queue-changed` (the queue is not the one `expectRev` was read from: read ' +
          'the new order and try again), 409 `not-queued` (no upcoming row has that ' +
          'qid: it aired or was removed), 409 `committed` (the move would touch the ' +
          'row already on its way to air), 409 `break-armed` (a pause-and-talk break ' +
          'or live-mic hold is in the mixer ahead of the row), 403 `ai-pick` (in Auto ' +
          'the DJ\'s own picks keep their places: you cannot move an AI pick itself, ' +
          'but operator rows and listener requests move past them freely; switch to ' +
          'Manual to move AI picks too), 400 `out-of-range` (up from the top, down ' +
          'from the bottom, or an index past the end), 409 `flow` (a move would split a Flow or move its members), and 503 `mixer-busy` (the ' +
          'mixer was busy just then: try again in a moment).',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { qid: '91b7aa5e08d6', to: 'next', expectRev: '3f9a1c0b7d2e' },
        responseExample: {
          ok: true, moved: true, landedAfterCommitted: true, queueRev: '5c2e8f19a0b4',
          upcoming: [
            { qid: '8d04e3c1f27a', subsonic_id: 'd4e5f6', title: 'Open Eye Signal', artist: 'Jon Hopkins', requestedBy: 'studio', sent: true },
            { qid: '91b7aa5e08d6', subsonic_id: 'g7h8i9', title: 'Teardrop', artist: 'Massive Attack', requestedBy: 'Sam', sent: true },
          ],
        },
      },
      {
        method: 'DELETE',
        path: '/dj/queue/:trackId',
        summary: 'Remove one queued track',
        description:
          'Remove one not-yet-aired row from the queue. The path takes the row\'s ' +
          '`subsonic_id` from GET /state. ' +
          'Preferred: also send `qid` (the row\'s own id) and `expectRev` (`queueRev` ' +
          'from the same read) as query parameters. That names exactly one row, since ' +
          'the same track can be queued twice, and makes it a checked edit: it ' +
          'answers `{ removed: true, queueRev, upcoming }`, and a refusal removes ' +
          'nothing and carries `queueRev` and `upcoming` as they are now. Checked ' +
          'refusals: 409 `queue-changed` (the queue moved since `expectRev`), 409 ' +
          '`not-queued` (no upcoming row has that qid and track id), 409 `committed` ' +
          '(the row has already left the mixer\'s queue on its way to air: use ' +
          '/dj/skip once it is on), 409 `break-armed` (a pause-and-talk break or ' +
          'live-mic hold is in the mixer ahead of it) and 503 `mixer-busy` (try again ' +
          'in a moment). Sending only `expectRev` checks the revision but still picks ' +
          'the first row with that track id. ' +
          'The bare form, with no query parameters, removes the FIRST upcoming row ' +
          'with that track id and answers `{ removed: true }`, or 409 with ' +
          '`reason: "already-playing"` (too late: the track left the queue for air) or ' +
          '`reason: "not-queued"` (no upcoming row has that track id). ' +
          'Removing a row the mixer holds takes the rows behind it back and sends ' +
          'them again, so their crossfades are sized for their new neighbours. Removing any member cancels the whole queued Flow.',
        auth: 'admin',
        mutatesAir: true,
        pathParams: [{ name: 'trackId', required: true, description: 'The row\'s `subsonic_id` from GET /state', example: 'g7h8i9' }],
        queryParams: [
          { name: 'qid', description: 'The row\'s `qid` from GET /state. Names exactly one row; preferred.', example: '91b7aa5e08d6' },
          { name: 'expectRev', description: '`queueRev` from the same GET /state read. A stale one is refused with 409 `queue-changed`.', example: '3f9a1c0b7d2e' },
        ],
        responseExample: {
          removed: true, queueRev: '5c2e8f19a0b4',
          upcoming: [
            { qid: '8d04e3c1f27a', subsonic_id: 'd4e5f6', title: 'Open Eye Signal', artist: 'Jon Hopkins', requestedBy: 'studio', sent: true },
          ],
        },
      },
      {
        method: 'POST',
        path: '/dj/queue/clear',
        summary: 'Clear upcoming',
        description:
          'Remove every upcoming row that can go, as one checked edit. Body ' +
          '`{ "expectRev": "<queueRev>" }` from GET /state. Answers ' +
          '`{ ok, removed, kept, queueRev, upcoming }`, where `kept` lists each row ' +
          'left in place as `{ qid, reason }`: `committed` (the row already on its way ' +
          'to air), `listener-request` (in Auto a listener\'s request stays; in Manual ' +
          'it is cleared too), `mixer-refused` (the mixer would not give the row back ' +
          'just then) or `break-armed` (a pause-and-talk break or live-mic hold is ' +
          'ahead of it). Refusals, with nothing removed and the order now: 409 ' +
          '`queue-changed` and 503 `mixer-busy`.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { expectRev: '3f9a1c0b7d2e' },
        responseExample: {
          ok: true, removed: 4, kept: [{ qid: '8d04e3c1f27a', reason: 'committed' }], queueRev: '0a7d33c9e125',
          upcoming: [
            { qid: '8d04e3c1f27a', subsonic_id: 'd4e5f6', title: 'Open Eye Signal', artist: 'Jon Hopkins', requestedBy: 'studio', sent: true },
          ],
        },
      },
      {
        method: 'POST',
        path: '/dj/queue-block',
        summary: 'Queue a whole album or artist block',
        description:
          'Queue a whole album, or a run of tracks by one artist, as ONE operator ' +
          'action. Say which with a trackId from any admin row (the server resolves ' +
          "the album/artist off it), a pre-resolved id, or — for an artist — a name. " +
          'An album is queued in its own disc/track order and cannot be shuffled or ' +
          'limited; an artist block takes `limit` (default 10) and an optional ' +
          "order: 'shuffle'. Capped at 30 tracks, with any truncation reported. " +
          'The never-play blocklist is NOT bypassed: blocked tracks are skipped, ' +
          'named in `skipped`, and the rest queue. `runsPastShowChange` is a warning ' +
          'only — nothing is cut.',
        auth: 'admin',
        mutatesAir: true,
        bodyExample: { kind: 'album', trackId: 'a1b2c3' },
        responseExample: {
          ok: true, kind: 'album', blockId: '0d9f…', label: 'Immunity — Jon Hopkins',
          queued: 11, queuePosition: 1, truncated: 0, skipped: [], runsPastShowChange: null,
        },
      },
      {
        method: 'DELETE',
        path: '/dj/queue/block/:blockId',
        summary: 'Cancel the rest of a queued block',
        description:
          'Remove every not-yet-aired track from a block queued by /dj/queue-block — ' +
          'the inverse of the one press that queued it. Partial success is normal, ' +
          'not an error: a track Liquidsoap has already taken out of its queue plays ' +
          'out and is reported in `kept` (use /dj/skip for that one).',
        auth: 'admin',
        mutatesAir: true,
        responseExample: { removed: 8, kept: 1, label: 'Immunity — Jon Hopkins' },
      },
      {
        method: 'POST',
        path: '/dj/refresh-playlist',
        summary: 'Rebuild fallback playlist',
        description:
          'Rebuild the Liquidsoap fallback auto-playlist for the current mood now, ' +
          'instead of waiting for the scheduled refresh. Does not interrupt the ' +
          'current track.',
        auth: 'admin',
        responseExample: { ok: true },
      },
      {
        method: 'GET',
        path: '/dj/search',
        summary: 'Search the library',
        description:
          'Search the music library by title/artist/album terms. Returns up to 12 ' +
          'queue-ready tracks (id, title, artist, album, year, genre, duration, ' +
          'stored moods/energy). Feed the results into /dj/queue-track.',
        auth: 'admin',
        queryParams: [{ name: 'q', required: true, description: 'Search terms', example: 'jon hopkins' }],
        responseExample: {
          results: [
            { id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity', year: 2013, genre: 'Electronic', duration: 468, moods: ['hypnotic'], energy: 0.6 },
          ],
        },
      },
      {
        method: 'GET',
        path: '/dj/next-tracks',
        summary: 'What could play next',
        description:
          'The best few tracks to follow the end of the queue, from the DJ\'s own ' +
          'shortlist and guards: never-play, recent plays, the show\'s filters and ' +
          'playlists, artist spacing and the album cooldown all apply, for the show ' +
          'on air when the track would start. It makes no model call and changes ' +
          'nothing; queue one with POST /dj/queue-track. `after` is the track they ' +
          'follow, the last in the queue or the one on air (`from`), and `airsAt` ' +
          'when a track queued now would start, null when a length ahead of it is ' +
          'unknown. `status` is "ready", "nothing" (no track passed, the music server ' +
          'did not answer in time, or the library has not read its tracks yet) or ' +
          '"empty" (nothing on air or queued to follow). Rows are Library rows, best first, ' +
          'one per artist before any second. `reasons` are facts, never a model\'s ' +
          'words: `mix` (tempo and key), `source` (how it was found) and `airing` ' +
          '(when it last played); `why` joins the first two. `fit` is the ' +
          '/library/mixes fit, 5 best, and null when either track is not analysed. ' +
          'One answer is kept for each track they follow, so asking again gives the ' +
          'same rows, less any queued, played or blocked since.',
        auth: 'admin',
        queryParams: [
          { name: 'limit', description: 'Rows to answer (1–12, default 3)', example: 3 },
        ],
        responseExample: {
          status: 'ready',
          after: { id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins', from: 'queue' },
          airsAt: '2026-12-30T21:14:05.000Z',
          show: { id: 's_night', name: 'Night Drive' },
          rows: [{
            id: 'd4e5f6', title: 'Tape Loop', artist: 'Morcheeba', album: 'Big Calm', year: 1998, duration: 263,
            bpm: 124, musicalKey: '9A', blockedBy: null, likeCount: 2, likedByOperator: false, fit: 4,
            reasons: [
              { kind: 'mix', text: '+2 BPM · 8A to 9A' },
              { kind: 'source', text: 'Sounds like the last track' },
              { kind: 'airing', text: 'Last played 40 days ago' },
            ],
            why: '+2 BPM · 8A to 9A · Sounds like the last track',
          }],
        },
      },
      {
        method: 'GET',
        path: '/dj/recent',
        summary: 'Recently added tracks',
        description:
          'The most recently added tracks, expanded from the newest albums and ' +
          'flattened into queue-ready /dj/search-shaped objects.',
        auth: 'admin',
        queryParams: [
          { name: 'limit', description: 'How many tracks (1–50, default 20)', example: 20 },
          { name: 'albums', description: 'Page by whole albums instead (1–50): adds `albums` (one header per album) and `nextOffset` to the answer, and ignores `limit`', example: 20 },
          { name: 'offset', description: 'With `albums`: how many of the newest albums to skip (the previous answer\'s `nextOffset`)', example: 0 },
        ],
        responseExample: {
          results: [{ id: 'd4e5f6', title: 'Tape Loop', artist: 'Morcheeba', album: 'Big Calm', year: 1998 }],
          // Only with `albums`: one header per album, owning `trackCount` rows from `firstTrackId`.
          albums: [{
            id: 'al-big-calm', name: 'Big Calm', artist: 'Morcheeba', year: 1998,
            addedAt: '2026-11-29T10:00:00Z', trackCount: 1, firstTrackId: 'd4e5f6',
          }],
          nextOffset: 20,
        },
      },
      {
        method: 'GET',
        path: '/dj/playlists',
        summary: 'Playlists',
        description:
          'The music server\'s playlists and the station\'s own (id, name, songCount, and ' +
          '`source`: `server` or `station`) — used by the show editor\'s playlist-anchor picker.',
        auth: 'admin',
        responseExample: { results: [{ id: 'pl-42', name: 'Late Night', songCount: 84, source: 'server' }] },
      },
    ],
  },
  {
    id: 'library',
    label: 'Library',
    blurb:
      'Admin-gated reads of the library: tagged tracks, the library by album ' +
      'and by artist, what mixes after a track, and a track\'s peaks, for a ' +
      "client that shows its own Library views. Ids are the music server's, so " +
      'a row here feeds /dj/queue-track, /dj/queue-block and /cover/:id directly.',
    endpoints: [
      {
        method: 'GET',
        path: '/library/albums',
        summary: 'List albums',
        description:
          'One row per album in the library. `coverId` is one of its track ids, ' +
          'for /cover/:id. `durationSec` is null when any track\'s length is ' +
          'unknown, `blockedCount` is how many of its tracks the never-play list ' +
          'keeps off air, and `taggedAt` is the newest of its tracks\' tag times. ' +
          'A listing can be up to 15 seconds behind a library scan.',
        auth: 'admin',
        queryParams: [
          { name: 'q', description: 'Plain text over the album\'s name and its artist\'s; case and accents are ignored', example: 'immunity' },
          { name: 'sort', description: '`recent` (default: newest tagged first), `name`, `artist` or `year` (newest first)', example: 'recent' },
          { name: 'limit', description: 'Rows per page (1–200, default 50)', example: 50 },
          { name: 'offset', description: 'Rows to skip', example: 0 },
        ],
        responseExample: {
          total: 412,
          rows: [{
            id: 'al-immunity', name: 'Immunity', artist: 'Jon Hopkins', artistId: 'ar-jon-hopkins',
            year: 2013, trackCount: 8, durationSec: 3601, coverId: 'a1b2c3', blockedCount: 0,
            taggedAt: '2026-11-29T10:00:00.000Z',
          }],
        },
      },
      {
        method: 'GET',
        path: '/library/albums/:id',
        summary: 'One album, in running order',
        description:
          'The album\'s row and its tracks in the record\'s own order (disc, then ' +
          'track), the order /dj/queue-block { kind: "album", id } airs them in. ' +
          'Each track is a Library row plus `albumId`, `artistId`, `discNumber`, ' +
          '`trackNumber`, `likeCount` (every like, all airings; 0 when none) and ' +
          '`likedByOperator`; a never-play track stays listed with `blockedBy` set. ' +
          '`genres` and `moods` are the most common few among the tracks. When the ' +
          'music server cannot be reached the tracks come by title with both ' +
          'numbers null. 404 for an album the library does not hold.',
        auth: 'admin',
        pathParams: [{ name: 'id', required: true, description: 'Album id from /library/albums', example: 'al-immunity' }],
        responseExample: {
          album: {
            id: 'al-immunity', name: 'Immunity', artist: 'Jon Hopkins', artistId: 'ar-jon-hopkins',
            year: 2013, trackCount: 8, durationSec: 3601, coverId: 'a1b2c3', blockedCount: 0,
            taggedAt: '2026-11-29T10:00:00.000Z',
          },
          tracks: [{
            id: 'a1b2c3', title: 'We Disappear', artist: 'Jon Hopkins', album: 'Immunity', year: 2013,
            originalYear: null, originalYearSource: null, isCompilation: false, eraUntrusted: false,
            genres: ['Electronic'], genre: 'Electronic', duration: 290, moods: ['hypnotic', 'night'],
            energy: 'medium', source: 'llm', taggedAt: '2026-11-29T10:00:00.000Z', bpm: 122,
            musicalKey: '8A', loudnessLufs: -9.4, paceMean: 0.61, instrumental: true,
            explicitStatus: null, albumId: 'al-immunity', artistId: 'ar-jon-hopkins', blockedBy: null,
            discNumber: 1, trackNumber: 1, likeCount: 3, likedByOperator: true,
          }],
          genres: ['Electronic'],
          moods: ['hypnotic', 'night'],
        },
      },
      {
        method: 'GET',
        path: '/library/artists',
        summary: 'List artists',
        description:
          'One row per artist who leads an album, as the music server lists its ' +
          'artists (a joint track credit has a page but no row). `albumCount` is ' +
          'the albums holding one of their tracks, `genres` their most common ' +
          'three, and `coverId` (for /cover/:id) a cover of the album their tracks ' +
          'aired from most, else of their newest.',
        auth: 'admin',
        queryParams: [
          { name: 'q', description: 'Plain text over the artist\'s name; case and accents are ignored', example: 'hopkins' },
          { name: 'sort', description: '`name` (default) or `tracks` (most tracks first)', example: 'name' },
          { name: 'limit', description: 'Rows per page (1–200, default 50)', example: 50 },
          { name: 'offset', description: 'Rows to skip', example: 0 },
        ],
        responseExample: {
          total: 187,
          rows: [{
            id: 'ar-jon-hopkins', name: 'Jon Hopkins', albumCount: 3, trackCount: 27,
            genres: ['Electronic', 'Ambient'], coverId: 'a1b2c3',
          }],
        },
      },
      {
        method: 'GET',
        path: '/library/artists/:id',
        summary: 'One artist, with albums and tracks',
        description:
          'The artist\'s row, their albums newest first, and their tracks a page at ' +
          'a time (album by album in that order, by title within one), with `total` ' +
          'the full count. Each track is a Library row plus `albumId`, `artistId`, ' +
          '`likeCount` and `likedByOperator`, and `blockedBy` when the never-play ' +
          'list holds it. Answers for any artist id a track row carries, listed ' +
          'or not. To queue a run of a listed artist, pass the id to ' +
          '/dj/queue-block as { kind: "artist", id }. 404 for an unknown artist.',
        auth: 'admin',
        pathParams: [{ name: 'id', required: true, description: 'Artist id from /library/artists, or a track row\'s `artistId`', example: 'ar-jon-hopkins' }],
        queryParams: [
          { name: 'limit', description: 'Tracks per page (1–200, default 200)', example: 200 },
          { name: 'offset', description: 'Tracks to skip', example: 0 },
        ],
        responseExample: {
          artist: {
            id: 'ar-jon-hopkins', name: 'Jon Hopkins', albumCount: 3, trackCount: 27,
            genres: ['Electronic', 'Ambient'], coverId: 'a1b2c3',
          },
          albums: [{
            id: 'al-immunity', name: 'Immunity', artist: 'Jon Hopkins', artistId: 'ar-jon-hopkins',
            year: 2013, trackCount: 8, durationSec: 3601, coverId: 'a1b2c3', blockedCount: 0,
            taggedAt: '2026-11-29T10:00:00.000Z',
          }],
          tracks: [{
            id: 'a1b2c3', title: 'We Disappear', artist: 'Jon Hopkins', album: 'Immunity', year: 2013,
            originalYear: null, originalYearSource: null, isCompilation: false, eraUntrusted: false,
            genres: ['Electronic'], genre: 'Electronic', duration: 290, moods: ['hypnotic', 'night'],
            energy: 'medium', source: 'llm', taggedAt: '2026-11-29T10:00:00.000Z', bpm: 122,
            musicalKey: '8A', loudnessLufs: -9.4, paceMean: 0.61, instrumental: true,
            explicitStatus: null, albumId: 'al-immunity', artistId: 'ar-jon-hopkins', blockedBy: null,
            likeCount: 3, likedByOperator: true,
          }],
          total: 27,
        },
      },
      {
        method: 'GET',
        path: '/library/browse',
        summary: 'List and search tagged tracks',
        description:
          'One page of the tagged library, filtered and searched. `q` is the ' +
          'Library query language (`live`, `artist:="ABBA"`, `genre:jazz ' +
          'year:[1960 TO 1969]`, `bpm:[110 TO 140]`); text that is not a valid ' +
          'query is searched as plain text and `queryError` says why. Each row ' +
          'carries its tags and analysis, `explicitStatus` (`explicit`, `clean`, or ' +
          'null when the file has no advisory tag, which is not "clean"), ' +
          '`likeCount` (every like, all airings; 0 when none), `likedByOperator`, ' +
          'and `blockedBy` when the never-play list holds it. `stats` counts the ' +
          'whole tagged library, except `stats.byBpm`, sent only with `byBpm=1`: ' +
          'the tempos of the tracks this request\'s filters and search find, with ' +
          'the search\'s own `bpm:` term left out, so a histogram behind a BPM ' +
          'range shows what the range would narrow. It counts per 3-BPM step ' +
          '(`"60"` is 60 up to 63, on to `"177"`), with `<60`, `180+` and `unknown` ' +
          '(no measured tempo) beside them; every key is always present.',
        auth: 'admin',
        queryParams: [
          { name: 'q', description: 'Search text or a Library query', example: 'genre:electronic bpm:[110 TO 140]' },
          { name: 'moods', description: 'Any of these moods, comma-separated', example: 'night,hypnotic' },
          { name: 'energy', description: '`low`, `medium` or `high`', example: 'medium' },
          { name: 'genre', description: 'A genre, exactly as the library spells it', example: 'Electronic' },
          { name: 'vocal', description: '`vocal` or `instrumental`', example: 'instrumental' },
          { name: 'yearFrom', description: 'Earliest era year', example: 2010 },
          { name: 'yearTo', description: 'Latest era year', example: 2019 },
          { name: 'sort', description: '`artist` (default), `title`, `year`, `taggedAt`, `bpm`, `loudness` or `pace`', example: 'artist' },
          { name: 'limit', description: 'Rows per page (1–200, default 50)', example: 50 },
          { name: 'offset', description: 'Rows to skip', example: 0 },
          { name: 'byBpm', description: '`1` to add `stats.byBpm`, the tempo counts for a BPM histogram', example: 1 },
        ],
        responseExample: {
          total: 27,
          rows: [{
            id: 'a1b2c3', title: 'We Disappear', artist: 'Jon Hopkins', album: 'Immunity', year: 2013,
            originalYear: null, originalYearSource: null, isCompilation: false, eraUntrusted: false,
            genres: ['Electronic'], genre: 'Electronic', duration: 290, moods: ['hypnotic', 'night'],
            energy: 'medium', source: 'llm', taggedAt: '2026-11-29T10:00:00.000Z', bpm: 122,
            musicalKey: '8A', loudnessLufs: -9.4, paceMean: 0.61, instrumental: true,
            explicitStatus: null, blockedBy: null, likeCount: 3, likedByOperator: true,
          }],
          queryError: null,
          readsAs: 'genre electronic (or a kind of electronic) · bpm 110–140',
          searched: 'genre:electronic bpm:[110 TO 140]',
          reindexing: false,
          moodVocab: ['calm', 'hypnotic', 'night'],
          stats: {
            total: 4210,
            byMood: { night: 912, hypnotic: 301 },
            byEnergy: { low: 1400, medium: 1900, high: 910 },
            byGenre: { Electronic: 640 },
            byBpm: { '60': 0, '63': 1, '120': 9, '123': 11, '126': 4, '177': 0, '<60': 0, '180+': 1, unknown: 2 },
            updatedAt: '2026-11-29T10:00:00.000Z',
          },
        },
      },
      {
        method: 'POST',
        path: '/library/match',
        summary: 'Find a list of tracks in the library',
        description:
          'Which library track each of up to 500 tracks is, by title, artist and ' +
          'length, in the order sent. It only reads. `sure` is the same title, the ' +
          'same artists in any order and lengths within 2 seconds: "Original Mix", ' +
          'a remaster or a file type in the title makes no difference, and any ' +
          'other word (a remix, live, instrumental) or a featured artist only one ' +
          'side names does. A title many albums share ("Intro") also needs its ' +
          'album. `copies` counts the library\'s copies of it. `likely` holds up to three ' +
          'candidates, best first, to be confirmed by a person: `reason` is ' +
          '`length`, `no-length`, `version`, `title`, `artist`, `album` or ' +
          '`explicit`, and `why` says it in words. `missing` is a track the ' +
          'library does not hold, or has not read yet: `library` is how many tracks it has read. Tracks ' +
          'are Library rows, a never-play track with its `blockedBy`. Only `title` ' +
          'is required, and nothing sent is stored.',
        auth: 'admin',
        bodyExample: {
          tracks: [
            { title: 'Open Eye Signal (Original Mix)', artist: 'Jon Hopkins', album: 'Immunity', durationSec: 468 },
            { title: 'Glue', artist: 'Bicep', durationSec: 362 },
            { title: 'Not On This Station', artist: 'Nobody' },
          ],
        },
        responseExample: {
          library: 1413,
          tracks: [
            { match: 'sure', track: { id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity', duration: 468, blockedBy: null }, copies: 1 },
            {
              match: 'likely',
              candidates: [{
                track: { id: 'd4e5f6', title: 'Glue', artist: 'Bicep', album: 'Bicep', duration: 269, blockedBy: null },
                reason: 'length', why: "Yours is 6:02, the station's is 4:29",
              }],
            },
            { match: 'missing' },
          ],
        },
      },
      {
        method: 'GET',
        path: '/library/mixes',
        summary: 'What mixes after a track',
        description:
          'The library ranked by how well each track plays after `after`, best ' +
          'first, on the tempo and key score the DJ\'s own picks and crossfades ' +
          'use. `fit` runs 5 (tempo within 3 % and the same key) to 1, and ' +
          '`closeEnough` says whether it is 3 or better: a list with no such row ' +
          'has nothing close enough, so a client reads the flag rather than ' +
          'copying the line. `deltaBpm` is ' +
          'the tempo difference as the track plays, and `factor` what its tempo ' +
          'was multiplied by to get there: 2 is a half-time track, 0.5 a ' +
          'double-time one. `keySteps` counts steps on the Camelot wheel, and ' +
          '`why` says both in words. `against` is what the rows were ranked ' +
          'against: the target\'s tempo and the key it ends in. The target and ' +
          'each row are Library rows, with `likeCount` and `likedByOperator`. ' +
          'Only tracks with a related tempo are listed, and never the target, a ' +
          'never-play track or the station archive. Each recording is listed ' +
          'once: a copy of a song on another album (same title and artist, case ' +
          'and accents aside, length within 2 seconds) is left out, the ' +
          'better-ranked copy kept, the plain edition when two tie, and a copy ' +
          'of the target never listed. When the ' +
          'target has no measured tempo or key, `analysed` is false, `missing` ' +
          'names which, and `rows` is empty. 404 for a track the library does ' +
          'not hold.',
        auth: 'admin',
        queryParams: [
          { name: 'after', required: true, description: 'Id of the track to mix out of', example: 'a1b2c3' },
          { name: 'limit', description: 'Rows to answer (1–200, default 40)', example: 40 },
        ],
        responseExample: {
          target: {
            id: 'a1b2c3', title: 'Open Eye Signal', artist: 'Jon Hopkins', album: 'Immunity', year: 2013,
            originalYear: null, originalYearSource: null, isCompilation: false, eraUntrusted: false,
            genres: ['Electronic'], genre: 'Electronic', duration: 468, moods: ['hypnotic', 'night'],
            energy: 'medium', source: 'llm', taggedAt: '2026-11-29T10:00:00.000Z', bpm: 122,
            musicalKey: '8A', loudnessLufs: -9.4, paceMean: 0.61, instrumental: true, explicitStatus: null, blockedBy: null,
            likeCount: 1, likedByOperator: false,
          },
          analysed: true,
          missing: [],
          against: { bpm: 122, key: '8A' },
          rows: [{
            id: 'd4e5f6', title: 'Kerala', artist: 'Bonobo', album: 'Migration', year: 2017,
            originalYear: null, originalYearSource: null, isCompilation: false, eraUntrusted: false,
            genres: ['Electronic'], genre: 'Electronic', duration: 238, moods: ['hypnotic', 'bright'],
            energy: 'medium', source: 'llm', taggedAt: '2026-11-29T10:00:00.000Z', bpm: 124,
            musicalKey: '9A', loudnessLufs: -8.7, paceMean: 0.66, instrumental: true, explicitStatus: null, blockedBy: null,
            likeCount: 3, likedByOperator: true,
            fit: 4, closeEnough: true, compat: 0.92, deltaBpm: 2, factor: 1, keySteps: 1, why: '+2 BPM · 8A to 9A',
          }],
        },
      },
      {
        method: 'GET',
        path: '/library/track/:id/peaks',
        summary: 'Peaks for a waveform scrubber',
        description:
          'A track drawn as `n` bars from 0 to 1, left to right across ' +
          '`durationMs`, to sit under a seek bar. `scale` names what a bar ' +
          'measures: `loudness` is the track\'s loudness second by second (the ' +
          'loudest moment is 1, 6 dB under it is 0.5, silence is 0), so the bars ' +
          'show its shape rather than each drum hit. `rms` is the finer series ' +
          'for a close view (the loudest 25 ms in each bar, against the track\'s ' +
          'loudest 25 ms), and it does show the hits. `from` and `to` pick a ' +
          'stretch of the track, and the answer then says which in `fromMs` and ' +
          '`toMs`. Ask for more bars than the loudness has points there (one a ' +
          'second) and you get `rms`, with its frame length as `frameMs`, on a ' +
          'track measured for it; otherwise `loudness`. Without `from` or `to` ' +
          'it is always `loudness`, whatever `n` is; `from=0` asks for the ' +
          'whole track as a stretch. ' +
          'They come from the whole-file loudness measurement the analyzer ' +
          'stores; nothing is decoded for this call. A track that measurement ' +
          'has not read answers `{ id, peaks: null, reason }` with reason ' +
          '`not-measured`, `no-curve` (also a track that is silence from end to ' +
          'end) or `too-short` (under 3 seconds). 400 for a ' +
          'range that is not whole milliseconds, ends before it starts, or ' +
          'starts past the end; 404 for an id the library does not hold.',
        auth: 'admin',
        pathParams: [{ name: 'id', required: true, description: 'Track id from any library listing', example: 'a1b2c3' }],
        queryParams: [
          { name: 'n', description: 'How many bars (1–2000, default 200)', example: 200 },
          { name: 'from', description: 'Start of the stretch, in whole ms (default: the start of the track)', example: 60_000 },
          { name: 'to', description: 'End of the stretch, in whole ms (default, and at most: the end of the track)', example: 75_000 },
        ],
        responseExample: {
          id: 'a1b2c3',
          peaks: [0.071, 0.224, 0.447, 0.562, 0.794, 1, 0.891, 0.708, 0.316, 0.05],
          durationMs: 290_133,
          scale: 'loudness',
        },
      },
    ],
  },
  {
    id: 'skills-sfx',
    label: 'Skills & Sound Effects',
    blurb:
      'List the DJ\'s skill segments and sound-effect stingers, and trigger a ' +
      'stinger on air. Admin-gated.',
    endpoints: [
      {
        method: 'GET',
        path: '/dj/skills',
        summary: 'List skill segments',
        description:
          'The DJ\'s between-track skill catalogue — the built-ins (weather, news, ' +
          'traffic, curiosity, …) plus any custom skills, with their labels and ' +
          'cooldowns. Names feed POST /dj/skill.',
        auth: 'admin',
        responseExample: { skills: [{ kind: 'weather', label: 'Weather', cooldownMin: 60 }, { kind: 'news', label: 'News', cooldownMin: 90 }] },
      },
      {
        method: 'GET',
        path: '/sfx',
        summary: 'List sound effects',
        description:
          'The sound-effect stinger library (name + description) plus whether the ' +
          'generator (ElevenLabs) is configured. Names feed POST /sfx/:name/play.',
        auth: 'admin',
        responseExample: { sfx: [{ name: 'whoosh', description: 'transition whoosh' }], generatorReady: true },
      },
      {
        method: 'POST',
        path: '/sfx/:name/play',
        summary: 'Play a sound effect',
        description:
          'Play a named stinger on air now, ducked under any voice. 400 if the ' +
          'name is unknown.',
        auth: 'admin',
        mutatesAir: true,
        pathParams: [{ name: 'name', required: true, description: 'Sound-effect name from GET /sfx', example: 'whoosh' }],
        responseExample: { ok: true },
      },
      {
        method: 'GET',
        path: '/jingles',
        summary: 'List jingles',
        description:
          'The jingle library — idents, sweepers and event announcements. Unlike ' +
          'sound effects these have no length cap. Filenames feed ' +
          'POST /jingles/:filename/play.',
        auth: 'admin',
        responseExample: { jingles: [{ filename: 'jingle_a1b2c3d4.wav', text: 'Doors close at eleven', source: 'upload' }] },
      },
      {
        method: 'POST',
        path: '/jingles/:filename/play',
        summary: 'Air a jingle',
        description:
          'Queue a jingle to air at the next safe track boundary, at full level with the ' +
          'programme yielding to it. Use this rather than POST /sfx/:name/play for ' +
          'anything longer than a stinger — an effect is mixed UNDER the music and ' +
          'capped at 10s. Queued, not instant: the station never cuts a song off ' +
          'mid-play, and active speech or a bed/track pair defers it. 404 if the filename is ' +
          'unknown; 409 if that jingle is already queued and has not aired — the queue has no ' +
          'cancel, so a retried call would air the announcement twice.',
        auth: 'admin',
        mutatesAir: true,
        pathParams: [{ name: 'filename', required: true, description: 'Jingle filename from GET /jingles', example: 'jingle_a1b2c3d4.wav' }],
        responseExample: { ok: true, filename: 'jingle_a1b2c3d4.wav' },
      },
    ],
  },
  {
    id: 'insight',
    label: 'Stats & Listeners',
    blurb:
      'Admin-gated operational reads: LLM/TTS/request rollups and live listener ' +
      'detail. Useful for monitoring dashboards and automations.',
    endpoints: [
      {
        method: 'GET',
        path: '/stats',
        summary: 'Station stats rollup',
        description:
          'LLM call summary (provider, model, latency, daily token budget), TTS ' +
          'summary, DJ-log rollup, and request stats. The data behind the admin ' +
          'Dash and Stats pages.',
        auth: 'admin',
        responseExample: {
          t: '2026-07-07T20:00:00.000Z',
          llm: { provider: 'ollama', activeModel: 'llama3.1:8b', calls: 42, budget: { enabled: false } },
          tts: { calls: 88, engine: 'piper' },
          requests: { total: 12, resolved: 9 },
        },
      },
      {
        method: 'GET',
        path: '/listeners',
        summary: 'Listener history',
        description:
          'Current listener count plus a time-series of samples over the requested ' +
          'window (sinceMinutes, capped at one week) and total bytes served. Powers ' +
          'the listener sparkline.',
        auth: 'admin',
        queryParams: [{ name: 'sinceMinutes', description: 'Window in minutes (5 … 10080, default 1440)', example: 1440 }],
        responseExample: {
          current: 3,
          sinceMinutes: 1440,
          bytes: 1048576,
          samples: [{ t: 1720000000000, listeners: 2 }],
        },
      },
      {
        method: 'GET',
        path: '/listeners/connections',
        summary: 'Live listener connections',
        description:
          'Per-listener detail (IP, mount, user-agent, connected-for) read from ' +
          'Icecast\'s admin interface, deduped by IP+UA. 502 if Icecast admin is ' +
          'unreachable.',
        auth: 'admin',
        responseExample: {
          count: 1,
          connections: [{ ip: '203.0.113.7', mount: '/stream.mp3', userAgent: 'Sonos', connectedFor: 3600 }],
        },
      },
    ],
  },
];

export const ENDPOINTS: EndpointDoc[] = ENDPOINT_GROUPS.flatMap(g => g.endpoints);

// ---------------------------------------------------------------------------
// MCP tools — mirrors mcp-subwave/src/index.ts. Kept here so the Connect page's
// MCP tab renders from the same source as the endpoint docs.
// ---------------------------------------------------------------------------

export const MCP_TOOLS: McpToolDoc[] = [
  { name: 'subwave_health', title: 'Liveness', description: 'Is the station up?', endpoint: 'GET /health', auth: 'none' },
  { name: 'subwave_now_playing', title: 'Now playing', description: 'Current track, station context, listener count.', endpoint: 'GET /now-playing', auth: 'none' },
  { name: 'subwave_station_state', title: 'Queue & history', description: 'Upcoming queue, recent history, DJ booth log.', endpoint: 'GET /state', auth: 'none' },
  { name: 'subwave_schedule', title: 'Schedule', description: 'Personas, shows, and the weekly grid.', endpoint: 'GET /schedule', auth: 'none' },
  { name: 'subwave_session', title: 'DJ session', description: 'Live session identity and recent transcript turns.', endpoint: 'GET /session', auth: 'none' },
  { name: 'subwave_request_song', title: 'Request a song', description: 'Submit a free-text request and poll for the outcome.', endpoint: 'POST /request + GET /request/:id', auth: 'none', mutatesAir: true },
  { name: 'subwave_request_status', title: 'Check a request', description: 'Poll a submitted request by id.', endpoint: 'GET /request/:id', auth: 'none' },
  { name: 'subwave_search_library', title: 'Search library', description: 'Search the music library for queue-ready tracks.', endpoint: 'GET /dj/search', auth: 'admin' },
  { name: 'subwave_similar_tracks', title: 'Tracks that sound like this', description: 'CLAP sound-alike neighbours for a seed track.', endpoint: 'GET /similar-tracks', auth: 'station' },
  { name: 'subwave_queue_track', title: 'Queue an exact track', description: 'Push a specific track to the queue.', endpoint: 'POST /dj/queue-track', auth: 'admin', mutatesAir: true },
  { name: 'subwave_queue_block', title: 'Queue an album or artist block', description: 'Queue a whole album, or a run of tracks by one artist, in one action.', endpoint: 'POST /dj/queue-block', auth: 'admin', mutatesAir: true },
  { name: 'subwave_skip_track', title: 'Skip the track', description: 'Force-end the current track. Optional expectId skips only that track, refusing if it has ended or a jingle, bed or break is on air instead. Refused while the programme is paused.', endpoint: 'POST /dj/skip', auth: 'admin', mutatesAir: true },
  { name: 'subwave_dj_announce', title: 'DJ announce', description: 'Make the DJ speak text on air.', endpoint: 'POST /dj/say', auth: 'admin', mutatesAir: true },
  { name: 'subwave_dj_segment', title: 'DJ segment', description: 'Fire a canned voice segment.', endpoint: 'POST /dj/segment', auth: 'admin', mutatesAir: true },
  { name: 'subwave_list_skills', title: 'List skills', description: 'The DJ\'s skill-segment catalogue.', endpoint: 'GET /dj/skills', auth: 'admin' },
  { name: 'subwave_run_skill', title: 'Run a skill', description: 'Run a named skill segment on air.', endpoint: 'POST /dj/skill', auth: 'admin', mutatesAir: true },
  { name: 'subwave_list_sfx', title: 'List sound effects', description: 'The sound-effect stinger library.', endpoint: 'GET /sfx', auth: 'admin' },
  { name: 'subwave_play_sfx', title: 'Play a sound effect', description: 'Play a stinger on air now.', endpoint: 'POST /sfx/:name/play', auth: 'admin', mutatesAir: true },
  { name: 'subwave_list_jingles', title: 'List jingles', description: 'The jingle library — idents and announcements, no length cap.', endpoint: 'GET /jingles', auth: 'admin' },
  { name: 'subwave_play_jingle', title: 'Air a jingle', description: 'Queue a jingle to air at the next safe boundary, at full level.', endpoint: 'POST /jingles/:filename/play', auth: 'admin', mutatesAir: true },
  { name: 'subwave_refresh_playlist', title: 'Refresh playlist', description: 'Rebuild the fallback auto-playlist.', endpoint: 'POST /dj/refresh-playlist', auth: 'admin' },
];

// ---------------------------------------------------------------------------
// Stream mounts — static descriptors. Live enabled state is resolved from
// settings in routes/connect.ts (the flags here name which setting gates each).
// ---------------------------------------------------------------------------

export const STREAM_MOUNTS: StreamMountDoc[] = [
  {
    mount: '/stream.mp3',
    format: 'MP3',
    codec: 'mp3',
    description:
      'The universal floor — always served. Every player can decode it: Sonos, ' +
      'hardware radios, car receivers, browsers. Point any client here first.',
    settingFlag: null,
    alwaysOn: true,
  },
  {
    mount: '/stream.opus',
    format: 'Ogg Opus',
    codec: 'opus',
    description:
      'Low-bitrate, high-quality Opus at 48kHz. Enable in Settings → Broadcast & mixer. ' +
      'Chromium-based browsers upgrade to it automatically; iOS/Firefox stay on MP3.',
    settingFlag: 'opusEnabled',
    alwaysOn: false,
  },
  {
    mount: '/stream.flac',
    format: 'Ogg FLAC',
    codec: 'flac',
    description:
      'Lossless capture of the processed bus at 44.1kHz. Enable in Settings → ' +
      'Broadcast & mixer. For external players — the web/native players do not auto-select it.',
    settingFlag: 'flacEnabled',
    alwaysOn: false,
  },
  {
    mount: '/stream.aac',
    format: 'AAC (ADTS)',
    codec: 'aac',
    description:
      'AAC-LC at 44.1kHz, served as audio/aac. Enable in Settings → Broadcast & mixer. For ' +
      'external players that prefer AAC.',
    settingFlag: 'aacEnabled',
    alwaysOn: false,
  },
];
