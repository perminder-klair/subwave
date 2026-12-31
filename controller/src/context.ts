// Context engine — what should the DJ feel like right now?
// Used by the autonomous scheduler to pick mood-appropriate tracks.

import { config } from './config.js';
import { fetchWithTimeout } from './util/fetch-timeout.js';
import { resolveActiveShow, resolveOnAirLocation, get as getSettings, moodScheduleFor, weatherMoodFor } from './settings.js';
import { buildOutlook, conditionForCode, describeCode, outlookEvents, OUTLOOK_HOURS, type HourlyForecast, type OutlookHour, type OutlookNoteKind } from './weather-codes.js';
import * as session from './broadcast/session.js';
import { getListenerCount } from './broadcast/listeners.js';
import { zonedParts, zonedISODate, clockDisplay, spokenHourPhrase, spokenTimePhrases, spokenDaypartPhrase } from './time.js';
import { daylightAt, type Daylight } from './util/daylight-policy.js';
import { nextShowChangeMs } from './broadcast/show-boundary.js';
import { festivalActiveOn } from './schemas/settings.js';

// The day-period → {vibe, show} table stays in code (these feed spoken-segment
// prompts and show resolution). Each period's MOOD is operator-editable
// (settings.moodSchedule via moodScheduleFor). Note the 'drive-time' vibe reads
// 'end of the workday', not 'drive home': the vibe string lands in every
// spoken-segment prompt and the commute framing had the DJ doing traffic-jockey
// patter for two hours a day. The period names keep driving pick energy, not talk.
const PERIOD_TABLE: Array<{ from: number; to: number; period: string; vibe: string; show: string }> = [
  { from: 5, to: 9, period: 'early-morning', vibe: 'gentle waking', show: 'breakfast' },
  { from: 9, to: 12, period: 'morning', vibe: 'productive', show: 'morning' },
  { from: 12, to: 14, period: 'midday', vibe: 'lunch hour', show: 'midday' },
  { from: 14, to: 17, period: 'afternoon', vibe: 'sustained energy', show: 'afternoon' },
  { from: 17, to: 19, period: 'drive-time', vibe: 'end of the workday', show: 'drive-time' },
  { from: 19, to: 22, period: 'evening', vibe: 'wind down', show: 'evening' },
];

export function getTimeContext(date = new Date()) {
  const h = zonedParts(date).hour;
  const slot =
    PERIOD_TABLE.find((s) => h >= s.from && h < s.to) ??
    (h >= 22 || h < 1
      ? { period: 'late-evening', vibe: 'late hours', show: 'late' }
      : { period: 'after-hours', vibe: 'after hours', show: 'graveyard' });
  return { period: slot.period, mood: moodScheduleFor(slot.period), vibe: slot.vibe, show: slot.show };
}

// Festival calendar — read from persisted settings so the operator can
// add/edit/remove entries from the admin UI. settings.load() seeds
// FESTIVAL_DEFAULTS when the key is absent; an emptied list stays empty
// (the operator turned the calendar off), so no fallback here. Whether one is
// on is festivalActiveOn (schemas/settings.ts), the rule the admin panel's
// "now" badge runs too. Overlapping festivals: the first in list order wins.
export function getFestivalContext(date = new Date()) {
  const today = zonedParts(date);
  for (const f of getSettings().festivals ?? []) {
    if (festivalActiveOn(f, today)) {
      return { name: f.name, mood: f.mood, description: f.description || '' };
    }
  }
  return null;
}

// Weather via Open-Meteo (no API key required)
// `hourly` and `readingTime` are the raw forecast rows and the reading's own
// clock, kept so the outlook is built at read time, aged by how long ago the
// fetch was (buildOutlook's elapsedMs).
let weatherCache: { data: any; fetchedAt: number; configKey: string; hourly: HourlyForecast | null; readingTime: string } = {
  data: null,
  fetchedAt: 0,
  configKey: '',
  hourly: null,
  readingTime: '',
};
const WEATHER_TTL_MS = 30 * 60 * 1000;
// Past this age the cached forecast is an old one: getWeather serves a reading
// that stale only through a failure (fetchWeather keeps the last good one), and
// an outlook aged that far stops covering its window and changes as its rows
// run out. The cache's own life plus an hour, the hour the fetch's spare row
// (OUTLOOK_HOURS + 3) is there to cover.
const OUTLOOK_MAX_AGE_MS = WEATHER_TTL_MS + 60 * 60 * 1000;
// After a failed fetch, wait this long before asking Open-Meteo again. The
// public /now-playing poll reaches getWeather() through getFullContext() every
// few seconds per listener, so an uncached failure turned a down or
// rate-limiting upstream into one blocking fetch per poll — which also keeps a
// rate-limited address rate-limited.
const WEATHER_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
let weatherFailure: { at: number; configKey: string } | null = null;
// How far past its TTL a reading is still handed out at once while one shared
// refresh runs behind it. Every listener poll reaches getWeather, so a refresh
// they all wait on turns a slow Open-Meteo into a slow /now-playing. Short,
// because a station nobody polls gets here only when the DJ is about to speak
// the temperature: past this it waits for a fresh reading.
const WEATHER_REFRESH_GRACE_MS = 10 * 60 * 1000;
// Covers the body as well as the headers: every caller shares the one fetch, so
// a reply that stalled after its headers held them all for undici's ~300s.
const WEATHER_TIMEOUT_MS = 10_000;
// One fetch at a time: concurrent callers on an expired cache share it.
let weatherInFlight: { promise: Promise<any>; configKey: string } | null = null;
// The newest fetch. An older one still in flight (the location was changed, or
// the cache invalidated, under a background refresh) must not write its answer.
let weatherAttempt = 0;

// Weather is settings-layer state, so read the live settings cache directly.
// The old config.weather mirror was refreshed by POST /settings and at boot,
// but not by onboarding or backup restore — both of which call settings.update()
// directly. That left the saved location and the running forecast out of sync
// until a controller restart.
function weatherConfig() {
  return getSettings().weather || config.weather;
}

// Whether it is dark at the station at `date`, from the sun's position at the
// configured coordinates (util/daylight-policy.ts). null when they can't place
// the station.
export function clockDaylight(date: Date): Daylight | null {
  const weather = weatherConfig();
  return daylightAt(date, weather?.lat, weather?.lng);
}

function weatherConfigKey(weather: ReturnType<typeof weatherConfig>) {
  return [
    weather.lat,
    weather.lng,
    weather.units,
    weather.locationName,
    weather.onAirLocation,
  ].join('\u0000');
}

// Force the next getWeather() call to re-fetch — used when the user changes
// their location in /settings.
export function invalidateWeatherCache() {
  weatherCache = { data: null, fetchedAt: 0, configKey: '', hourly: null, readingTime: '' };
  weatherFailure = null;
  weatherInFlight = null;
  weatherAttempt++;
}

// The place the weather readout is ATTRIBUTED to — the broad on-air location,
// not the precise point the forecast was actually fetched for. Every downstream
// consumer reads this one field, so resolving it here covers all of them at
// once: the spoken "Weather in X" line, the weather skill's tool result, GET
// /now-playing's public context blob, and the listener-facing schedule drawer.
// Keeping the precise locationName out of it is what stops a station's public
// URL from naming its operator's town. The first two reach a model, so they
// read it through settings.spokenContext, which drops it when the DJ template
// withholds the place (#2099); the display surfaces keep it.
//
// Fed the same live weather block as the forecast query so its attributed
// location and coordinates cannot drift across settings writers.
function attributedLocation(weather = weatherConfig()) {
  return resolveOnAirLocation({ weather });
}

export async function getWeather() {
  const weather = weatherConfig();
  const configKey = weatherConfigKey(weather);
  const cached = weatherCache.data && weatherCache.configKey === configKey ? weatherCache.data : null;
  if (cached && Date.now() - weatherCache.fetchedAt < WEATHER_TTL_MS) {
    return cached;
  }
  // Inside a failure backoff: the last good reading for this location if
  // there is one, else the 'unknown' fallback — without a fetch.
  if (weatherFailure && weatherFailure.configKey === configKey
    && Date.now() - weatherFailure.at < WEATHER_FAILURE_BACKOFF_MS) {
    return cached ?? unknownWeather(weather);
  }
  const refresh = weatherInFlight?.configKey === configKey
    ? weatherInFlight.promise
    : startWeatherFetch(weather, configKey, cached);
  // During an outage the last good reading is what a failed refresh would
  // answer anyway, so nobody waits out the timeout to be told so.
  const retryingOutage = weatherFailure?.configKey === configKey
    && Date.now() - weatherFailure.at < WEATHER_FAILURE_BACKOFF_MS * 2;
  if (cached && (retryingOutage || Date.now() - weatherCache.fetchedAt < WEATHER_TTL_MS + WEATHER_REFRESH_GRACE_MS)) {
    return cached;
  }
  return refresh;
}

// fetchWeather never rejects, so a caller may leave this running behind it.
function startWeatherFetch(weather: ReturnType<typeof weatherConfig>, configKey: string, stale: any): Promise<any> {
  const promise: Promise<any> = fetchWeather(weather, configKey, stale).finally(() => {
    if (weatherInFlight?.promise === promise) weatherInFlight = null;
  });
  weatherInFlight = { promise, configKey };
  return promise;
}

// The next few hours of the forecast, for the weather skill only (station
// services). Kept off getWeather()'s result on purpose: that object is the
// public /now-playing context, and every prompt's weather line. Reads the cache
// the last getWeather() filled (the skill's ctx.weather came from it moments
// earlier) and never fetches, so a cold cache or a moved location is simply no
// outlook, at once. The rows are aged to now, so a note read 25 minutes after
// the fetch still says how far away the rain is from now. `kinds` names what
// the notes are about, without their timing, so the skill can tell a standing
// note from a new one.
//
// `kinds: null` is no outlook known: a cold cache, a moved location, a reply
// without hourly rows, or a forecast older than OUTLOOK_MAX_AGE_MS (an outage).
// weather-policy.ts never calls that news. An empty array is a known outlook
// with nothing in it, which can be (the rain is no longer coming), so it is
// kept for a forecast fresh enough to stand behind.
export function getWeatherOutlook(now = Date.now()): { nextHours: OutlookHour[]; notes: string[]; kinds: OutlookNoteKind[] | null } {
  const unknown = { nextHours: [], notes: [], kinds: null };
  const current = weatherCache.data;
  if (!current || current.condition === 'unknown' || weatherCache.configKey !== weatherConfigKey(weatherConfig())) {
    return unknown;
  }
  const ageMs = now - weatherCache.fetchedAt;
  if (ageMs > OUTLOOK_MAX_AGE_MS) return unknown;
  const nextHours = buildOutlook(weatherCache.hourly, weatherCache.readingTime, OUTLOOK_HOURS, ageMs);
  // No rows in the window: the reply had none, or its clock didn't parse.
  if (nextHours.length === 0) return unknown;
  const events = outlookEvents({ condition: current.condition, temp: current.temp ?? null, tempUnit: current.tempUnit }, nextHours);
  return { nextHours, notes: events.map(e => e.text), kinds: events.map(e => e.kind) };
}

function unknownWeather(weather: ReturnType<typeof weatherConfig>) {
  const tempUnit = weather.units === 'imperial' ? 'F' : 'C';
  return { condition: 'unknown', mood: null, temp: null, tempUnit, location: attributedLocation(weather) };
}

async function fetchWeather(weather: ReturnType<typeof weatherConfig>, configKey: string, stale: any) {
  const imperial = weather.units === 'imperial';
  const tempUnit = imperial ? 'F' : 'C';
  const attempt = ++weatherAttempt;
  try {
    const unitParam = imperial ? '&temperature_unit=fahrenheit' : '';
    // The next hours ride the same call, in the location's own time zone so the
    // hourly rows and the current reading share one clock (buildOutlook). The
    // rows start at the current hour, which has already begun, so a reading at
    // :45 aged by the cache's 30 minutes needs OUTLOOK_HOURS + 2 rows to still
    // reach six hours ahead. The third extra row keeps the full window for an
    // hour more of a reading getWeather serves stale through a failure backoff.
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${weather.lat}&longitude=${weather.lng}&current=temperature_2m,weather_code,is_day`
      + `&hourly=temperature_2m,weather_code,precipitation_probability&forecast_hours=${OUTLOOK_HOURS + 3}&timezone=auto${unitParam}`;
    const res = await fetchWithTimeout(url, { timeoutMs: WEATHER_TIMEOUT_MS, bodyDeadline: true });
    if (!res.ok) throw new Error(`weather upstream ${res.status}`);
    const data = await res.json() as any;
    const code = data.current.weather_code;
    const condition = conditionForCode(code);
    const result = {
      condition,
      // The forecast's own wording ("mainly clear", "light rain showers"): what
      // is spoken. `condition` is the coarse word the mood map keys on.
      detail: describeCode(code),
      mood: weatherToMood(condition),
      temp: Math.round(data.current.temperature_2m),
      tempUnit,
      isDay: data.current.is_day === 1,
      location: attributedLocation(weather),
    };
    const hourly = data.hourly && Array.isArray(data.hourly.time) ? data.hourly as HourlyForecast : null;
    const readingTime = typeof data.current.time === 'string' ? data.current.time : '';
    if (attempt === weatherAttempt) {
      weatherCache = { data: result, fetchedAt: Date.now(), configKey, hourly, readingTime };
      weatherFailure = null;
    }
    return result;
  } catch {
    if (attempt === weatherAttempt) weatherFailure = { at: Date.now(), configKey };
    // A slightly old forecast beats 'unknown' flapping in and out.
    return stale ?? unknownWeather(weather);
  }
}

// Operator-editable weather → mood map (settings.weatherMoods). '' (no steer)
// normalises to null so the dominantMood chain (show > festival > weather > time)
// falls through to the time mood, exactly as the old hardcoded default did.
function weatherToMood(condition) {
  return weatherMoodFor(condition) || null;
}

// ---------------------------------------------------------------------------
// Geocoding via Open-Meteo (no API key required) — powers the admin/onboarding
// location picker: type a place name, get back coordinates + IANA timezone so
// the operator never hand-copies lat/lng. Same provider we already use for
// weather, so no new dependency. Results are cached per lowercased query for a
// day (place coordinates don't move) with a soft entry cap to stay polite.
// ---------------------------------------------------------------------------
export interface GeocodeResult {
  name: string;
  admin1?: string;
  country?: string;
  countryCode?: string;
  lat: number;
  lng: number;
  timezone?: string;
  label: string;
}

const GEOCODE_TTL_MS = 24 * 60 * 60 * 1000;
const GEOCODE_CACHE_MAX = 200;
const geocodeCache = new Map<string, { results: GeocodeResult[]; fetchedAt: number }>();

export async function geocodePlace(query: string): Promise<GeocodeResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const key = q.toLowerCase();
  const hit = geocodeCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < GEOCODE_TTL_MS) {
    // Refresh recency — Map iteration order is insertion order, so delete+set
    // keeps the oldest entry first for eviction.
    geocodeCache.delete(key);
    geocodeCache.set(key, hit);
    return hit.results;
  }

  const url =
    'https://geocoding-api.open-meteo.com/v1/search?name=' +
    encodeURIComponent(q) +
    '&count=6&language=en&format=json';
  // Bounded so a stalled upstream cannot park a handler until undici's ~300s
  // default; unique queries all miss the 200-entry cache. Matches the deadline
  // /cover/:id already puts on its proxy fetch.
  const res = await fetchWithTimeout(url, { timeoutMs: 10_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`geocoding upstream ${res.status}`);
  const data = (await res.json()) as { results?: any[] };
  const results: GeocodeResult[] = (data.results || []).map((r: any) => {
    const name = r.name as string;
    const admin1 = r.admin1 as string | undefined;
    const country = r.country as string | undefined;
    return {
      name,
      admin1,
      country,
      countryCode: r.country_code,
      lat: r.latitude,
      lng: r.longitude,
      timezone: r.timezone,
      label: [name, admin1, country].filter(Boolean).join(', '),
    };
  });

  geocodeCache.set(key, { results, fetchedAt: Date.now() });
  if (geocodeCache.size > GEOCODE_CACHE_MAX) {
    geocodeCache.delete(geocodeCache.keys().next().value!);
  }
  return results;
}

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'];

// Meteorological seasons, hemisphere-aware. Open-Meteo hands us the station's
// latitude, so a southern-hemisphere station (negative lat) reads July as
// winter, not summer (issue: Buenos Aires DJ talking about "summer" and "heat"
// in July). The southern seasons are the northern ones shifted six months.
function seasonFor(month /* 1-12 */, lat = weatherConfig().lat) {
  const m = lat < 0 ? ((month + 5) % 12) + 1 : month;
  if (m === 12 || m <= 2) return 'winter';
  if (m <= 5) return 'spring';
  if (m <= 8) return 'summer';
  return 'autumn';
}

export function getDateContext(date = new Date()) {
  const { dow, month, day } = zonedParts(date);
  return {
    // Station-zone date, not UTC — toISOString() was a day off near midnight
    // for any zone with an offset, even before timezone became configurable.
    iso: zonedISODate(date),
    dayOfWeek: dow,
    dayLabel: DAY_LABELS[dow],
    monthLabel: MONTH_LABELS[month - 1],
    dayOfMonth: day,
    season: seasonFor(month),
  };
}

export function getClockContext(date = new Date()) {
  const { hour: h, minute: m, dow } = zonedParts(date);
  const minutesOfDay = h * 60 + m;
  // One band build per call, not two: this runs on every listener's 5s
  // /now-playing poll, and `spokenTime` is by definition the band's first form
  // (time.ts) — asking for it separately re-walked the table and allocated a
  // second array for a value already in hand.
  const spokenTimeForms = spokenTimePhrases(h, m);
  return {
    hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    // What the prompts show the model — the model speaks whatever clock shape
    // it sees, so this follows the operator's locale (en-US → "1:05 pm")
    // instead of always feeding 24-hour digits (issue: "thirteen oh five" on
    // air with AM/PM selected in admin → Settings → Station).
    display: clockDisplay(h, m, getSettings().locale === 'en-US'),
    // Deterministic spoken hour for the hourly time check ("midnight", "one
    // in the morning") — computed here so the model never converts 24-hour
    // digits itself (it says "one in the morning" at 00:03).
    spokenHour: spokenHourPhrase(h),
    // Minute-aware variant for the hourly time check — "just gone six" only
    // near :00, "half past six" mid-hour (#1282: a manual trigger at 18:31
    // still announced "just gone six in the evening").
    spokenTime: spokenTimeForms[0],
    // Every equivalent wording of that same rounded time (#1602). The hourly
    // prompt picks one per check so consecutive checks don't open with the
    // identical five words; `spokenTime` stays the canonical single string for
    // anything that wants one.
    //
    // CONTROLLER-INTERNAL: this is the picker's raw material, not a station
    // fact, and routes/public.ts strips it before /now-playing goes out — a
    // public read never widens to carry a behaviour internal. Anything else
    // added here that is prompt plumbing rather than a fact about the moment
    // belongs on that strip list too.
    spokenTimeOptions: spokenTimeForms,
    // Daypart only, for the station ident — the one segment that must not
    // name the hour, because it airs minutes after it is written and the
    // hour can change in between ("three in the afternoon" on air at 3:50).
    spokenDaypart: spokenDaypartPhrase(h),
    isWeekend: dow === 0 || dow === 6,
    isLateNight: h < 5,
    isCommute: (minutesOfDay >= 450 && minutesOfDay < 570) ||  // 07:30-09:30
               (minutesOfDay >= 1020 && minutesOfDay < 1140),  // 17:00-19:00
  };
}

// Vocal energy for the moment — how the DJ should *sound*, not what it says.
// `speed` is a multiplier on the engine's default speech rate (>1 brisker,
// <1 slower); higher is faster on every engine that supports it (piper,
// kokoro, cloud). `register` is a coarse delivery label carried forward for
// future style/emotion hints (cloud/chatterbox) — Stage 1 only acts on speed.
//
// Function of the daypart + clock + the scheduled show (if it pins an energy)
// so there's a single source of truth. A daypart that maps to speed 1.0
// (afternoon) yields no change at all, so a station with the default
// afternoon profile behaves exactly as before.
const DAYPART_ENERGY: Record<string, { speed: number; register: string }> = {
  'early-morning': { speed: 0.98, register: 'warm' },      // gentle waking
  morning:         { speed: 1.02, register: 'even' },      // productive
  midday:          { speed: 1.06, register: 'up' },        // lunch-hour lift
  afternoon:       { speed: 1.0,  register: 'even' },       // neutral baseline
  'drive-time':    { speed: 1.06, register: 'up' },        // drive-home energy
  evening:         { speed: 0.97, register: 'warm' },      // wind down
  'late-evening':  { speed: 0.94, register: 'intimate' },  // late hours
  'after-hours':   { speed: 0.92, register: 'intimate' },  // graveyard
};

// A show's pinned energy overrides the daypart profile wholesale — including
// the late-night/commute clamps below, because a schedule slot is an explicit
// operator call (a high-energy evening show should not speak at the 0.97
// wind-down pace, and a 2am workout show should not be forced intimate).
// '' (Any) keeps the autonomous daypart behaviour. Values stay inside the
// daypart table's range so a pin never sounds outside the station's normal
// delivery envelope.
const SHOW_ENERGY_DELIVERY: Record<string, { speed: number; register: string }> = {
  high:   { speed: 1.06, register: 'up' },
  medium: { speed: 1.0,  register: 'even' },
  low:    { speed: 0.94, register: 'intimate' },
};

export function energyForDaypart(date = new Date()) {
  // A multi-energy show (#929) speaks at its LEAD energy — vocal delivery
  // needs one register, so the first selected band wins here even though the
  // pick filters treat all bands equally.
  const pinned = SHOW_ENERGY_DELIVERY[resolveActiveShow(date)?.energies?.[0] ?? ''];
  if (pinned) return pinned;
  const { period } = getTimeContext(date);
  const { isLateNight, isCommute } = getClockContext(date);
  const base = DAYPART_ENERGY[period] || { speed: 1.0, register: 'even' };
  // The small hours pull the pace down regardless of which daypart label the
  // hour technically falls under (e.g. the 00:00–01:00 tail of 'late-evening').
  if (isLateNight) return { speed: Math.min(base.speed, 0.92), register: 'intimate' };
  // Commute windows get a touch more push than their daypart baseline.
  if (isCommute) return { speed: Math.max(base.speed, 1.05), register: 'up' };
  return base;
}

// The next distinct scheduled show is an optional on-air fact only in the
// final 15 minutes of the current show. It is derived from the timetable, not
// an LLM or routing decision, so prompt writers can safely offer a brief nod
// without exposing any selection or control-plane context.
export function showHandoverContext(
  now = new Date(),
  resolveShow: (at: Date) => any = resolveActiveShow,
  extraBoundaries?: number[],
) {
  const current: any = resolveShow(now);
  if (!current?.id) return null;
  // This fact is exposed only inside the final quarter hour, so scan exactly
  // that window. The shared boundary scanner handles station-zone hour marks;
  // takeover start/expiry instants are supplied as extra candidates because
  // they can land at any minute (#930).
  const nowMs = now.getTime();
  const override = getSettings()?.scheduleOverride;
  const extras = extraBoundaries ?? (override
    ? [Number(override.startedAt), Number(override.expiresAt)]
    : []);
  const boundaryMs = nextShowChangeMs({
    fromMs: nowMs,
    horizonMs: 15 * 60_000,
    keyAt: (ms) => resolveShow(new Date(ms))?.id ?? 'default',
    minuteAt: (ms) => zonedParts(new Date(ms)).minute,
    extra: extras,
  });
  if (boundaryMs == null) return null;
  const boundary = new Date(boundaryMs);
  const next: any = resolveShow(boundary);
  if (!next?.persona?.name) return null;
  const { hour, minute } = zonedParts(boundary);
  return {
    phase: 'final-quarter-hour',
    nextShow: {
      name: String(next.name || '').trim(),
      presenter: String(next.persona.name).trim(),
      startsAt: minute === 0 ? spokenHourPhrase(hour) : spokenTimePhrases(hour, minute)[0],
    },
  };
}

// The next-show nod a prompt built for the moment `now` carries: the
// final-quarter-hour handover above, unless the operator keeps the presenter
// change itself as the only acknowledgement (djBehaviour.previewNextShow).
// getFullContext stamps it as `showHandover`, the only place a prompt learns
// who presents next, and the off-air-presenter guard asks the same function
// for the same moment (broadcast/host-name-guard.ts), so a presenter the
// prompt offered for a line is never judged off the air for it.
export function previewedShowHandover(now = new Date()) {
  return getSettings()?.djBehaviour?.previewNextShow !== false
    ? showHandoverContext(now)
    : null;
}

// Combined snapshot — what's the vibe right now? Pass `at` to resolve the
// clock-derived parts (time, festival, date, clock, active show, and therefore
// dominantMood) for a future moment instead — the queue watcher uses this to
// pick the NEXT track under the rules of the show that will actually be on air
// when it plays (issue: a pick made minutes before a show boundary followed the
// outgoing show's brief). Weather and listener count stay live: they're
// station-now facts and drift too little over one track to matter.
// `ignoreTakeover` reads the moment as the weekly grid has it, for a caller
// about to end a live takeover (a steer's opening list, routes/steer.ts), so
// the show, its mood and everything derived from them are the grid's.
export async function getFullContext(at?: Date, { ignoreTakeover = false }: { ignoreTakeover?: boolean } = {}) {
  const now = at ?? new Date();
  const time = getTimeContext(now);
  const weather = await getWeather();
  const festival = getFestivalContext(now);
  const date = getDateContext(now);
  const clock = getClockContext(now);

  // Whether it is dark rides on the clock so the DJ stops describing
  // dusk/daylight after dark (issue: "night is starting to claim its place" /
  // "shadows lengthen" said two hours past sunset). Only set when the weather
  // is known, as before — a station without weather keeps letting the model
  // infer from the wall-clock time. The answer comes from the sun's position
  // at `now`, not the cached `is_day`, which flips only at sunrise and lagged
  // up to 45 minutes behind it (#2433); `is_day` is the fallback when the
  // coordinates can't place the station.
  if (typeof weather?.isDay === 'boolean') {
    Object.assign(clock, clockDaylight(now) ?? { isDark: !weather.isDay });
  }

  // A scheduled show for this hour, if any. Its mood wins everything below —
  // an empty hour leaves the station running autonomously.
  const activeShow: any = ignoreTakeover
    ? resolveActiveShow(now, { ...getSettings(), scheduleOverride: null })
    : resolveActiveShow(now);

  // Programme shows: ride today's episode angle on the show context so every
  // prompt built from it (links, picker brief, segments) breathes the same
  // episode. Only once the session has actually rolled into this show — a
  // lingering previous session's plan must not leak across the boundary.
  if (activeShow?.programme) {
    const sess = session.getSession();
    if (sess?.key === `show:${activeShow.id}` && sess.programme?.plan?.angle) {
      activeShow.episodeAngle = String(sess.programme.plan.angle);
    }
  }

  // Show > festival > weather > time, in that order of priority for mood.
  // dominantMood is a single value by contract (scenario lines, session keys,
  // mood-pool seeds), so a multi-mood show leads with its FIRST mood here; the
  // pick paths union the full moods list themselves (picker/scheduler #929).
  const dominantMood = activeShow?.moods?.[0] || festival?.mood || weather.mood || time.mood;

  // Live audience size, from the cached Icecast monitor. `count` is null when
  // it couldn't be read — callers treat that as "unknown" and stay quiet.
  const listeners = { count: getListenerCount() };

  // The moment this context DESCRIBES, stamped so consumers can tell a
  // look-ahead context from a live one. Without it a consumer that needs a date
  // (session.start → getEffectivePersona) silently falls back to the wall clock
  // and disagrees with the activeShow resolved above — which, on a look-ahead
  // roll, stamps the OUTGOING persona onto the INCOMING show's session and
  // makes stampRolledFrom see no persona change at all (mic-pass suppressed).
  // Note this is distinct from `date` (getDateContext's calendar strings).
  return {
    at: now.toISOString(), time, weather, festival, dominantMood, date, clock,
    activeShow,
    // This is preview copy, not the handoff lifecycle. Keep it out of every
    // script prompt when the operator wants the presenter change itself to be
    // the only acknowledgement of what follows.
    showHandover: previewedShowHandover(now),
    listeners,
    episodeEditorial: '',
  };
}
