// Shared types for the controller HTTP surface. These mirror the JSON the
// controller writes; runtime guarantees come from the Zod schemas in
// controller/src (pending the TS migration, issue #43).

export type StationLocale = 'en-GB' | 'en-US';

/** GET /state's `streamIdleWindow`: the latest idle pause, as ages in ms when
 *  the server answered. `endedMsAgo` is null while it lasts. */
export interface IdleWindow {
  startedMsAgo: number;
  endedMsAgo: number | null;
}

/** `subsonic_id` drives MediaSession artwork via the `/api/cover/:id` proxy;
 *  jingles and scanning have no id. */
export interface NowPlayingTrack {
  /** When the file on air reached the final mix (epoch ms): the track's start,
   *  or, past a stem clip, where its own file took over from the clip. */
  outputStartedAt?: number;
  /** When the track itself did, its stem clip included. */
  outputTrackStartedAt?: number;
  title?: string;
  artist?: string;
  album?: string;
  year?: number;
  /** The span of its own file it airs, in seconds. */
  duration?: number;
  /** How long it is on air, where stem clips add to `duration`; else absent. */
  onAirSec?: number;
  subsonic_id?: string;
  // Merged in from the library DB. A not-yet-tagged track omits all of these.
  genre?: string | null;
  bpm?: number | null;
  musicalKey?: string | null;
  moods?: string[];
  energy?: 'low' | 'medium' | 'high' | null;
}

export interface WeatherContext {
  /** Simplified WMO: clear | cloudy | foggy | rainy | snowy | stormy | unknown. */
  condition?: string;
  temp?: number;
  location?: string;
  isDay?: boolean;
}

export interface FestivalContext {
  name?: string;
  mood?: string;
}

export interface TimeContext {
  /** The controller's day period (context.ts PERIOD_TABLE): early-morning,
   *  morning, midday, afternoon, drive-time, evening, late-evening,
   *  after-hours. */
  period?: string;
  show?: string;
  vibe?: string;
}

export interface ActiveShow {
  name?: string;
  /** `avatar` is a full public URL (e.g. `/api/persona-avatar/p_default0`);
   *  the controller serves a transparent 1×1 when no avatar is set. */
  persona?: { id?: string; name?: string; avatar?: string };
  /** Empty or absent = solo show. */
  guests?: { id?: string; name?: string; avatar?: string }[];
}

/** `/schedule` response — listener-safe view of the week. */
export interface SchedulePersona {
  id: string;
  name: string;
  /** '' when the operator hasn't set one; optional only because an older
   *  controller may omit the field entirely. */
  tagline?: string;
  avatar: string;
  /** Present only when settings.privacy.publishPersonaSouls is on. */
  soul?: string;
}
export interface ScheduleShow {
  id: string;
  name: string;
  /** The DJ's brief. Listener surfaces read it only through `showBlurb`, as
   *  the fallback for an unset `description`. */
  topic: string;
  /** Listener-facing blurb (#2358). '' when unset; absent from an older
   *  controller. Render with `showBlurb`, never directly. */
  description?: string;
  /** Lead mood — moods[0], derived server-side for back-compat. */
  mood: string;
  /** Full multi-value mood list (#929). */
  moods?: string[];
  personaId: string;
  /** Ids into the payload's `personas` index, already filtered to personas
   *  that still exist. Empty/absent = solo show. */
  guestPersonaIds?: string[];
}
/** 7 entries (Sun=0..Sat=6), each a 24-slot array of showId|null. */
export type ScheduleGrid = Record<number, Array<string | null>>;
export interface SchedulePayload {
  personas: SchedulePersona[];
  shows: ScheduleShow[];
  schedule: ScheduleGrid;
  /** Whether persona `soul` fields are included (same flag /personas reports). */
  soulsPublished?: boolean;
  timezone?: string | null;
  locale?: StationLocale;
}

/** From controller's `context.getFullContext()`. Dominant-mood priority is
 *  festival > weather > time. */
export interface StationContext {
  time?: TimeContext;
  weather?: WeatherContext;
  festival?: FestivalContext;
  dominantMood?: string;
  activeShow?: ActiveShow | null;
}

export interface DjState {
  // Opaque: shape varies per provider/persona. Displayable diagnostics only.
  [key: string]: unknown;
}

export interface ListenerCount {
  current?: number;
  peak?: number;
  total?: number;
  [key: string]: unknown;
}

/** mount/format/bitrate describe the always-served MP3 floor; the *Enabled
 *  flags say which optional mounts are also live. */
export interface StreamInfo {
  mount?: string;
  format?: string;
  bitrate?: number | null;
  sampleRate?: number | null;
  channels?: number | null;
  opusEnabled?: boolean;
  flacEnabled?: boolean;
  aacEnabled?: boolean;
  /** Seconds of audio Icecast bursts on connect — i.e. how far behind the live
   *  edge this listener is for the whole connection. Every timestamp on the
   *  payload is live-edge; subtract this to render listener-time (issue #1114). */
  bufferSeconds?: number | null;
}

/** `/now-playing` response. */
export interface NowPlayingResponse {
  nowPlaying: NowPlayingTrack | null;
  context: StationContext | null;
  dj?: DjState;
  activeShow?: ActiveShow | null;
  listeners?: ListenerCount | number;
  streamOnline?: boolean;
  /** kbps of the first attached broadcast mount; null when offline. */
  streamBitrate?: number | null;
  /** Drives the listener stream-format picker. */
  stream?: StreamInfo;
  /** Cumulative since-boot LLM token total. */
  llmTokens?: number | null;
  /** Station IANA timezone — render on-air timestamps in it (issue #418). */
  timezone?: string;
  /** Station display locale — UK keeps 24-hour time; US uses AM/PM. */
  locale?: StationLocale;
}

export interface QueueEntry {
  /** The row's own id (S2), which a queue edit addresses: a track id is not
   *  unique in the queue. Absent on an older controller. */
  qid?: string;
  /** Who chose it: 'ai', 'request', 'operator'. */
  source?: string;
  title?: string;
  artist?: string;
  album?: string;
  subsonic_id?: string;
  requestedBy?: string;
  /** ISO timestamp on older payloads; the live controller sends the three
   *  below instead. All are live-edge. */
  t?: string;
  /** When the track started airing; set once it reaches the air. */
  startedAt?: string;
  /** The on-air row only: when it was first heard, after a between-tracks
   *  jingle (#2519). Can sit in the future while the jingle plays. Absent when
   *  nothing delayed it, and on an older controller. */
  heardAt?: string;
  endedAt?: string;
  /** When it joined the queue — earlier than it aired, often by minutes. */
  queuedAt?: string;
  /** True once the controller has handed this item to Liquidsoap. */
  sent?: boolean;
  /** The track arrives via a pre-rendered stem blend rather than a plain
   *  crossfade. Stamped once the seam's clip is queued, so it's definitive,
   *  not a prediction (#1257). */
  stemSeam?: boolean;
  flow?: { id: string; label: string; index: number; size: number; durations?: number[] };
  /** A rendered Stem Beats clip follows this track. */
  stemBeats?: boolean;
  /** This track arrives via a rendered Stem Beats clip. */
  stemBeatsIn?: boolean;
  /** The operator block this row was queued as part of (#1622 FR 4) — a whole
   *  album, or a run of tracks for an artist show. Identity only: nothing on
   *  the air path branches on it. `index`/`size` are stamped from the plan, so
   *  a half-played block still reads "9 of 11". */
  block?: { id: string; label: string; index: number; size: number };
  /** Current and upcoming rows: playable seconds after silence trim and any
   *  stamped cue, the same measure as /now-playing's. Absent when unmeasured. */
  duration?: number;
  /** Upcoming rows: the forecast start, live-edge like `startedAt`. Absent
   *  when the on-air clock or any length ahead is unknown. */
  airsAt?: string;
  /** Upcoming rows: no queue edit can move or remove this row (a pause-and-
   *  talk break is in the mixer ahead of it). Absent otherwise. */
  locked?: boolean;
  [key: string]: unknown;
}

/** Status returned by `/request/:id`. */
export type RequestStatus = 'pending' | 'resolved' | 'failed' | 'unknown';

export interface RequestTrack {
  title?: string;
  artist?: string;
  album?: string;
  subsonic_id?: string;
}

export interface RequestResult {
  success: boolean;
  pending?: boolean;
  outcome?: 'matched' | 'substituted' | 'cooldown' | 'already-queued' | 'chat' | 'no-match' | 'unsupported' | 'error';
  ack?: string;
  track?: RequestTrack;
  queuePosition?: number;
  requestId?: string;
  requestText?: string;
  message?: string;
  status?: RequestStatus;
}

/** `/state` response. The booth log (`djLog`) is operator diagnostics and is
 *  not part of this public read; older controllers still send it. */
export interface StationState {
  /** Queue's live-edge current item. A buffered listener may still hear the prior track. */
  current?: QueueEntry | null;
  upcoming: QueueEntry[];
  /** Human-readable description of the imminent seam from the public queue projection. */
  nextTransition?: string | null;
  /** What `upcoming[].airsAt` means: 'fade-start' is the instant the item's
   *  fade in begins, with each seam's overlap already taken off. Absent on an
   *  older controller, whose airsAt is the previous item's end. */
  airsAtIs?: 'fade-start';
  /** What the on-air clock counts from: 'heard' means a track after a
   *  between-tracks jingle counts from `current.heardAt`, when it was first
   *  heard (#2519). Absent on an older controller, which counts from the
   *  stamp taken as the outgoing track's tail was fed. */
  airsAtFrom?: 'heard';
  history: QueueEntry[];
  timezone?: string;
  locale?: StationLocale;
  /** Operator player defaults. `skin` indexes components/skins;
   *  `tuneInOverlay` gates the tap-to-tune gate (default on). */
  ui?: { boothBuddy?: boolean; skin?: string; tuneInOverlay?: boolean };
  /** Whether the operator has the Lyrics panel on. Absent on an older controller. */
  lyrics?: { enabled?: boolean };
  /** Whether listener requests are open now (the station switch, or a show on
   *  air that closes them). `reason` says which, `message` is the line to show
   *  instead of the form. Absent on an older controller = open
   *  (lib/requestsOpen.ts). */
  requests?: { open?: boolean; reason?: 'station' | 'show'; message?: string };
  /** Private-station flags (#478) — booleans only, never credentials.
   *  `privatePlayer` swaps the player pages for a "private station" screen;
   *  `listenerAuth` means the mounts demand the shared listener password
   *  before tune-in. Absent on older controllers = fully public. */
  privacy?: { privatePlayer?: boolean; listenerAuth?: boolean };
  /** The programme is held by the idle gate (no listeners). */
  streamIdle?: boolean;
  /** The latest idle pause as ages in ms when the server answered; null
   *  before the first since the controller started or once the mounts
   *  restarted, absent on an older one (#2072, lib/idleSkip.ts). useStationFeed's copy drops it: the ages
   *  change on every poll. */
  streamIdleWindow?: IdleWindow | null;
}

/** `role` arrives as 'segment' for spoken bits and is reclassified to 'voice'
 *  by `turnClass()`. */
export type SessionRole = 'segment' | 'dj' | 'track' | 'system' | string;

/** After a hard roll, GET /session briefly leads with the previous show's
 *  tail (`meta.carried: true`, `meta.carriedFrom`, `meta.personaName`) and
 *  one `role: 'event'`, `kind: 'show-boundary'` separator whose
 *  `meta.boundary` is `{ at, show, persona, fromShow, fromSessionId }` (#1690).
 *  See isCarriedTurn / isShowBoundary in lib/sessionFeed.
 *  Spoken turns also carry `meta.airedAt` (the live-edge moment the words
 *  began, #1382) and `meta.durationMs` (the clip's length, #1848). */
export interface SessionTurn {
  t?: string | number;
  role?: SessionRole;
  kind?: string;
  text?: string;
  meta?: Record<string, unknown>;
}

export interface SessionInfo {
  id?: string;
  [key: string]: unknown;
}

/** `/session` response. */
export interface SessionPayload {
  session: SessionInfo | null;
  messages: SessionTurn[];
}

export interface CloudVoice {
  id: string;
  label: string;
}

export type CloudProvider = 'openai' | 'elevenlabs' | 'fish-audio' | 'openai-compatible';
