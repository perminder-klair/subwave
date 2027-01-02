// Count sockets, never IPs. Pair Safari/AppleCoreMedia sockets by user agent and connection
// time from the admin feed; public status supplies the fallback sum. Unknown counts leave DJ
// calls enabled.

import { appendFile, open, readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';

let lastCount: number | null = null;        // null = unknown (not yet polled, or this poll failed)
let lastGoodCount: number | null = null;    // last count actually read from Icecast; null until the first success
let peakSeen = 0;                            // running max of the deduped count this process run
let consecutiveStatusFailures = 0;          // resets to 0 on every successful poll
let lastMp3Start: string | null = null;     // mp3MountStart() of the last committed poll; null if it failed

// Cached stream status from the same poll as lastCount. Served to /now-playing
// (polled by every listener every 5s) so N listeners cost one status fetch per
// 15s rather than one per request.
export interface StreamStatus {
  online: boolean;
  listeners: { current: number; peak: number };
  /** Bitrate (kbps) of the primary (mp3) broadcast mount, null when offline. */
  bitrate: number | null;
  /** Sample rate (Hz) of the primary mount, null when offline/unknown. */
  sampleRate: number | null;
  /** Channel count of the primary mount, null when offline/unknown. */
  channels: number | null;
}
let lastStatus: StreamStatus = {
  online: false,
  listeners: { current: 0, peak: 0 },
  bitrate: null,
  sampleRate: null,
  channels: null,
};

// Trust the last reading through transient failures; sustained failure marks Icecast
// offline/unknown. Four failures take about one minute normally or 20 seconds under idle
// polling. #461, #1256.
const STALE_STATUS_LIMIT = 4;

// Deadline on the Icecast status fetch. Must stay inside the idle monitor's 5s
// tick so the ~20s fail-open budget while paused is unchanged.
const STATUS_TIMEOUT_MS = 3000;

// Next cached status after a status-fetch failure. Transient (< limit): hold
// the last known status, since a failed fetch is not a freshly-observed 0.
// Sustained (≥ limit): report offline, zero the count, drop bitrate, keep peak.
export function statusAfterFailure(
  prev: StreamStatus,
  consecutiveFailures: number,
  limit: number,
  peak: number,
): StreamStatus {
  if (consecutiveFailures >= limit) {
    return { online: false, listeners: { current: 0, peak }, bitrate: null, sampleRate: null, channels: null };
  }
  return { ...prev, listeners: { ...prev.listeners, peak } };
}

// The count the fail-open gates act on. Same transient-vs-sustained split as
// statusAfterFailure: a successful poll wins, a transient failure holds the last
// real reading, a sustained failure (or never polled) reads null.
export function gatedCount(
  raw: number | null,
  lastGood: number | null,
  consecutiveFailures: number,
  limit: number,
): number | null {
  if (raw !== null) return raw;
  if (consecutiveFailures >= limit) return null;
  return lastGood;
}

// JSONL of {t, count}, one row per minute (not per 15s poll) — ~1440 rows/day.
const HISTORY_FILE = join(config.stateDir, 'listeners.jsonl');
let lastPersistedMinute = -1;
// history() reads the whole file, so its age is what a Stats read costs: a year
// of rows blocked the event loop for ~230 ms. The longest reader is the weekly
// recap, which wants 14 full days (stats-recap.ts).
export const HISTORY_KEEP_DAYS = 30;
// The appends and the trim's rewrite take turns, or a row appended while the
// kept rows are being written would go with the old file.
let historyWrites: Promise<unknown> = Promise.resolve();
function inHistoryTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = historyWrites.then(run);
  historyWrites = next.catch(() => {});
  return next;
}

// Icecast exposes samplerate/channels either as top-level numeric fields or
// inside the semicolon-delimited `audio_info` string, depending on build and
// encoder. Try the direct field first, then the string.
function audioParam(src: any, key: 'samplerate' | 'channels'): number | null {
  const direct = Number(src?.[key]);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const m = String(src?.audio_info || '').match(new RegExp(`${key}=([0-9]+)`, 'i'));
  return m ? Number(m[1]) : null;
}

// Only our broadcast mounts count. Anything else (e.g. an /admin source) is
// ignored so stray test mounts don't inflate the numbers. Shared by the poll and
// the idle wake probe so the two can't disagree on what a listener is.
function broadcastMountSources(ic: any): any[] {
  const sources = Array.isArray(ic?.source) ? ic.source : ic?.source ? [ic.source] : [];
  return sources.filter((s: any) =>
    BROADCAST_MOUNTS.some(m => String(s?.listenurl || '').includes(m))
  );
}

// Un-deduped socket sum. Dedupe only folds Safari's paired sockets, so this is
// above zero exactly when the deduped count is.
function rawListenerSum(sources: any[]): number {
  return sources.reduce((sum: number, s: any) => sum + Number(s.listeners || 0), 0);
}

// Which MP3 mount is up, as Icecast's `stream_start` (#2072). Icecast sets it
// when a source connects, so it changes whenever the mount is created anew: a
// mixer or container restart, a source reconnect. Icecast-KH 2.4.0-kh22 gives
// "29/Oct/2026:11:58:12 +0000". The web player's idle skip plays only the MP3
// mount, so that is the mount the idle window is tied to (stream-idle.ts). null
// when the mount is missing or the field absent or blank: unknown must never
// read as unchanged.
export function mp3MountStart(icestats: unknown): string | null {
  const mp3 = broadcastMountSources(icestats).filter(s => String(s?.listenurl || '').includes('/stream.mp3'));
  const starts = mp3.map(s => s?.stream_start);
  if (!starts.length || !starts.every(v => typeof v === 'string' && v.trim())) return null;
  return starts.join('|');
}

// Coalesce overlapping polls into one in-flight run.
export function singleFlight<T>(run: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    inFlight ??= run().finally(() => { inFlight = null; });
    return inFlight;
  };
}

// pollCount() commits module state and is driven from three cadences at once
// (15s monitor, the idle monitor's forced 5s refresh, brought forward when its
// wake probe sees a listener, POST /request's refresh()). Without the
// single-flight guard a slow doomed poll can commit
// after a younger successful one and overwrite its fresh state.
//
// The wake probe never sends a status request while a committed poll's is in
// flight either: two overlapping status reads are what blew the deadline in
// #1256. A poll waits out a probe already in flight (bounded by
// PEEK_TIMEOUT_MS), and a probe stands aside while a poll runs. That holds
// client-side only, since Icecast may still be serving a probe that timed out,
// so a timed-out probe also stops probing for a tick (PEEK_BACKOFF_MS).
let polling = false;
let peeking: Promise<unknown> | null = null;
const fetchCount = singleFlight(async () => {
  polling = true;
  try {
    if (peeking) await peeking;
    return await pollCount(true);
  } finally {
    polling = false;
  }
});

async function pollCount(persistHistory: boolean) {
  let online = false;
  let bitrate: number | null = null;
  let sampleRate: number | null = null;
  let channels: number | null = null;
  let rawCount = 0; // un-deduped status sum — the fallback when admin is unreachable
  try {
    // Over the body too: every poll shares this one run (singleFlight), so a
    // reply stalled after its headers would freeze the count the gates read.
    const r = await fetchWithTimeout(config.icecast.statusUrl, { timeoutMs: STATUS_TIMEOUT_MS, bodyDeadline: true });
    const icestats = ((await r.json()) as any)?.icestats;
    const broadcastSources = broadcastMountSources(icestats);
    online = broadcastSources.length > 0;
    rawCount = rawListenerSum(broadcastSources);
    // Describe the broadcast off the primary mount (/stream.mp3), not whichever
    // source Icecast listed first — Opus is a different encode and would
    // misreport the figures listeners actually receive.
    const primarySource =
      broadcastSources.find((s: any) => String(s?.listenurl || '').includes('/stream.mp3')) ??
      broadcastSources[0];
    const firstBitrate = Number(primarySource?.bitrate);
    bitrate = Number.isFinite(firstBitrate) ? firstBitrate : null;
    sampleRate = audioParam(primarySource, 'samplerate');
    channels = audioParam(primarySource, 'channels');

    // Dedupe off the admin per-connection feed. On any admin failure fall back
    // to the raw status sum rather than dropping the count.
    let current = rawCount;
    if (online && rawCount > 0) {
      try {
        current = dedupeListeners(await getConnections());
      } catch {
        /* admin unreachable / no password — keep the raw status sum */
      }
    }

    lastCount = current;
    lastGoodCount = current;
    lastMp3Start = mp3MountStart(icestats);
    peakSeen = Math.max(peakSeen, current);
    lastStatus = { online, listeners: { current, peak: peakSeen }, bitrate, sampleRate, channels };
    consecutiveStatusFailures = 0;
  } catch {
    lastCount = null;
    // Not "unchanged": the mounts may be restarting (#2072).
    lastMp3Start = null;
    // A transient fetch failure means "unknown", not offline (#461).
    consecutiveStatusFailures += 1;
    lastStatus = statusAfterFailure(lastStatus, consecutiveStatusFailures, STALE_STATUS_LIMIT, peakSeen);
  }
  // One row per wall-clock minute. Null samples are skipped so a stats outage
  // leaves a gap rather than a misleading "0 listeners" stripe.
  if (persistHistory && lastCount !== null) {
    const now = new Date();
    const minute = Math.floor(now.getTime() / 60000);
    if (minute !== lastPersistedMinute) {
      lastPersistedMinute = minute;
      const line = JSON.stringify({ t: now.toISOString(), count: lastCount }) + '\n';
      inHistoryTurn(() => appendFile(HISTORY_FILE, line)).catch(() => {});  // best-effort
    }
  }
  return lastCount;
}

// RAW poll result: one failed fetch reads null. For reporting surfaces only;
// decision-making code reads gatedListenerCount().
export function getListenerCount() {
  return lastCount;
}

// The count the fail-open gates act on: the last real Icecast reading, held
// through transient poll failures, unknown only at STALE_STATUS_LIMIT.
// djCallsAllowed() and the idle monitor must read this, never raw lastCount —
// both fail OPEN on null, so one blip would release the idle pause (#1256).
export function gatedListenerCount(): number | null {
  return gatedCount(lastCount, lastGoodCount, consecutiveStatusFailures, STALE_STATUS_LIMIT);
}

// Fail-CLOSED presence check, the single definition of "someone is tuned in"
// for outbound side effects (scrobbles, gated track.play webhooks). Reads the
// RAW count on purpose: failing closed costs at most a skipped scrobble and
// needs no hysteresis. Don't unify it with the fail-open gates below.
export function presentListeners(): number | null {
  return typeof lastCount === 'number' && Number.isFinite(lastCount) && lastCount > 0
    ? lastCount
    : null;
}

// Offline + 0/0 until the first successful poll.
export function getStreamStatus(): StreamStatus {
  return lastStatus;
}

// The MP3 mount's identity as the last committed poll saw it (mp3MountStart),
// null before the first poll and after a failed one. Committed polls only: the
// wake probe reads the same status but commits nothing (#1256).
export function broadcastMountStart(): string | null {
  return lastMp3Start;
}

// Force an immediate poll. Used by the request route so a listener who just
// connected isn't rejected on a stale cached value.
export async function refresh() {
  return fetchCount();
}

// Deadline on the idle wake probe, body read included: one probe interval, so
// a slow Icecast costs a probe, never a stuck one.
const PEEK_TIMEOUT_MS = 1000;

// No probe for one idle tick (stream-idle.ts TICK_MS) after one blows that
// deadline. Icecast may still be serving the abandoned read, and a slow Icecast
// gets back the single committed reader it had before the probe. A fast failure
// (refused, non-OK) says nothing about load, so it doesn't back off.
const PEEK_BACKOFF_MS = 5000;
let peekBackoffUntil = 0;

// The idle monitor's wake probe (#2072): the raw broadcast-mount sum off one
// status read, null on any failure. It commits nothing, so it can bring a wake
// forward but never moves the failure count, the cached status or the gated
// count the fail-open gates read (#1256). Null without a request while a
// committed poll or another probe is in flight, or during the backoff.
export async function peekListeners(): Promise<number | null> {
  if (polling || peeking || Date.now() < peekBackoffUntil) return null;
  const read = (async () => {
    try {
      const r = await fetchWithTimeout(config.icecast.statusUrl, {
        timeoutMs: PEEK_TIMEOUT_MS,
        bodyDeadline: true,
      });
      return rawListenerSum(broadcastMountSources(((await r.json()) as any)?.icestats));
    } catch (err) {
      // The deadline rejects as AbortError, on the headers or the body.
      if ((err as Error)?.name === 'AbortError') peekBackoffUntil = Date.now() + PEEK_BACKOFF_MS;
      return null;
    }
  })();
  peeking = read;
  try {
    return await read;
  } finally {
    peeking = null;
  }
}

// Probe listener count for maintenance children without appending history, whose sole writer
// is the controller. Return the gated count so transient failures do not start heavy analysis
// during listening. #1099, #1256.
export async function probeListenerCount(): Promise<number | null> {
  await pollCount(false);
  return gatedListenerCount();
}

// Pushed in by stream-idle.ts rather than imported out, to avoid a cycle.
let streamIdle = false;

export function setStreamIdle(v: boolean) {
  changePause(() => { streamIdle = v; });
}

// The operator has the station off air (Stop stream). Set by queue.ts
// noteStreamStopped/noteStreamStarted, read here and there. In memory only:
// boot adopts it from the mixer (server.ts), a mixer restart clears it because
// the mixer boots on air, and so does a new track (queue.onTrackStarted), which
// covers a restart the controller did not ask for.
let streamOffAir = false;

export function setStreamOffAir(v: boolean) {
  changePause(() => { streamOffAir = v; });
}

export function isStreamOffAir(): boolean {
  return streamOffAir;
}

// The programme is frozen: idle-paused, or off air. The one place the two are
// put together, as radio.liq's programme_paused() is in the mixer.
export function programmePaused(): boolean {
  return streamIdle || streamOffAir;
}

// Told when programmePaused() changes, never when only one of its two halves
// does: an idle pause that ends while the station is off air resumes nothing.
type PauseListener = (paused: boolean) => void;
const pauseListeners: PauseListener[] = [];

export function onProgrammePausedChange(listener: PauseListener): void {
  pauseListeners.push(listener);
}

function changePause(apply: () => void) {
  const before = programmePaused();
  apply();
  const paused = programmePaused();
  if (paused === before) return;
  for (const listener of pauseListeners) {
    // The setters run inside the idle tick and the track watcher.
    try {
      listener(paused);
    } catch (err) {
      console.error('[listeners] pause listener failed:', (err as Error)?.message ?? err);
    }
  }
}

// True when autonomous DJ LLM work is allowed. Fails OPEN on an unknown count
// so a stats outage never takes the DJ off the air. A frozen programme blocks
// regardless of the toggle: the voice queues aren't being pulled, so any WAV
// written now would pile up and play back-to-back on resume.
export function djCallsAllowed() {
  if (programmePaused()) return false;
  if (!settings.get()?.llm?.pauseWhenEmpty) return true;
  const count = gatedListenerCount();
  if (count === null) return true;
  return count > 0;
}

// How long boot waits on the first poll before starting anyway. Derived from
// STATUS_TIMEOUT_MS: the wait only buys anything if it outlasts one failing
// status fetch, so a flat number would silently give up before every slow poll.
const FIRST_POLL_WAIT_MS = STATUS_TIMEOUT_MS + 500;

// Starts the 15s monitor loop. The promise settles once the first poll lands
// (or the wait elapses) so boot takes a reading before the queue watcher can
// dispatch a pick — "never polled" fails open and used to buy the DJ one free
// agent pick per restart (#1256).
export function startListenerMonitor(): Promise<void> {
  const first = fetchCount().then(() => {}, () => {});
  setInterval(fetchCount, 15000);
  return Promise.race([
    first,
    new Promise<void>(resolve => setTimeout(resolve, FIRST_POLL_WAIT_MS).unref()),
  ]);
}

// Listener history for the admin sparkline: rows newer than `since` (default
// 24h ago), oldest-first. Read whole and filtered in memory (~1440 lines/day).
export interface ListenerSample {
  t: string;
  count: number;
}

export async function history({
  since,
}: { since?: Date } = {}): Promise<ListenerSample[]> {
  if (!existsSync(HISTORY_FILE)) return [];
  let raw = '';
  try {
    raw = await readFile(HISTORY_FILE, 'utf8');
  } catch {
    return [];
  }
  const cutoffMs = (since || new Date(Date.now() - 24 * 60 * 60 * 1000)).getTime();
  const out: ListenerSample[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      const tMs = new Date(row.t).getTime();
      if (!Number.isFinite(tMs) || tMs < cutoffMs) continue;
      if (typeof row.count !== 'number') continue;
      out.push({ t: row.t, count: row.count });
    } catch {}
  }
  return out;
}

// A row's time, or NaN for a line that isn't one.
function rowMs(line: string): number {
  try { return Date.parse(JSON.parse(line).t); } catch { return NaN; }
}

// Drop rows older than HISTORY_KEEP_DAYS. Run by the hourly cleanup, and cheap
// when nothing is due: it reads the first row alone, and waits for a full day of
// old rows so the file is rewritten daily, not hourly. Answers the rows removed.
export function trimHistory(now = Date.now()): Promise<number> {
  return inHistoryTurn(async () => {
    if (!existsSync(HISTORY_FILE)) return 0;
    const cutoff = now - HISTORY_KEEP_DAYS * 86_400_000;
    const fh = await open(HISTORY_FILE, 'r');
    try {
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(256), 0, 256, 0);
      if (rowMs(buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0]!) >= cutoff - 86_400_000) return 0;
    } finally {
      await fh.close();
    }
    // Line by line, so a first trim of years of rows doesn't hold the event loop.
    const kept: string[] = [];
    let removed = 0;
    for await (const line of createInterface({ input: createReadStream(HISTORY_FILE), crlfDelay: Infinity })) {
      if (!line) continue;
      if (rowMs(line) >= cutoff) kept.push(line);
      else removed++;
    }
    await writeFileAtomic(HISTORY_FILE, kept.map(line => line + '\n').join(''));
    return removed;
  });
}

// Size of the persisted history file, for the admin debug view.
export async function historyBytes(): Promise<number> {
  try {
    const st = await stat(HISTORY_FILE);
    return st.size;
  } catch {
    return 0;
  }
}

// Per-connection breakdown from Icecast's /admin/listclients, which is
// Basic-auth gated — unlike the aggregate count off the public status JSON.
export interface ListenerConnection {
  ip: string;
  mount: string;
  userAgent: string;
  connectedSeconds: number;
  /** Raw sockets folded into this row by groupConnections (Safari opens 2). */
  connections?: number;
  /** ISO alpha-2, added by GET /listeners/connections when known (never guessed). */
  country?: string;
  /** Which link named it: that IP's own beacon, or the offline GeoIP database. */
  countrySource?: 'beacon' | 'geoip';
}

const BROADCAST_MOUNTS = ['/stream.mp3', '/stream.opus', '/stream.flac', '/stream.aac'];
let cachedAdminPassword: string | null = null;

// Env wins, else the shared icecast-secrets.env the broadcast container writes
// on boot (both containers mount /var/sub-wave).
async function resolveAdminPassword(): Promise<string | null> {
  if (process.env.ICECAST_ADMIN_PASSWORD) return process.env.ICECAST_ADMIN_PASSWORD;
  if (cachedAdminPassword) return cachedAdminPassword;
  try {
    const raw = await readFile(join(config.stateRoot, 'icecast-secrets.env'), 'utf8');
    const m = raw.match(/^ICECAST_ADMIN_PASSWORD=(.*)$/m);
    if (m) {
      cachedAdminPassword = m[1].trim().replace(/^["']|["']$/g, '');
      return cachedAdminPassword;
    }
  } catch {
    /* file absent until broadcast boots — caller surfaces the null */
  }
  return null;
}

// Decode the XML entities Icecast escapes in text fields. &amp; is undone last
// so "&amp;lt;" survives.
function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

function tagText(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeXml(m[1].trim()) : '';
}

// listclients XML is flat and machine-generated, so a block scan is enough. The
// opening tag carries an id attribute, so the match must allow attributes.
function parseListClients(xml: string, mount: string): ListenerConnection[] {
  const out: ListenerConnection[] = [];
  const re = /<listener\b[^>]*>([\s\S]*?)<\/listener>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const block = m[1];
    out.push({
      ip: tagText(block, 'IP'),
      mount,
      userAgent: tagText(block, 'UserAgent'),
      connectedSeconds: Number(tagText(block, 'Connected')) || 0,
    });
  }
  return out;
}

// Max gap (seconds) between Safari's two sockets' Connected times for them to
// count as one listener's double. Absorbs poll jitter without bridging two
// genuinely separate joins.
const DOUBLE_WINDOW_S = 6;

// True for real Safari / AppleCoreMedia, the only clients that open two
// identical sockets per listener. Chrome-on-Mac carries a "Safari" token but is
// Blink and opens one socket, so it must NOT match: gate on "Version/" +
// "Safari" and exclude the Chromium-family tokens.
function isSafariDouble(ua: string): boolean {
  if (/AppleCoreMedia/i.test(ua)) return true;
  if (!/Safari/i.test(ua) || !/Version\//i.test(ua)) return false;
  return !/(Chrome|CriOS|Chromium|Android|Edg|OPR)/i.test(ua);
}

// Headline count. Shares groupConnections with the admin table so the two
// can't drift apart.
function dedupeListeners(conns: ListenerConnection[]): number {
  return groupConnections(conns).length;
}

// One row per distinct listener. Every non-Safari socket is its own listener
// (two listeners behind one proxy IP with the same UA both count); Safari's two
// near-simultaneous sockets pair into one row. `connections` records how many
// raw sockets folded in.
export function groupConnections(conns: ListenerConnection[]): ListenerConnection[] {
  const singles: ListenerConnection[] = [];
  const safari: ListenerConnection[] = [];
  for (const c of conns) (isSafariDouble(c.userAgent) ? safari : singles).push(c);

  const out: ListenerConnection[] = singles.map(c => ({ ...c, connections: 1 }));

  // Pair Safari sockets per mount: sort by Connected, greedily merge an
  // adjacent socket within the window. Groups cap at 2 — Safari only doubles.
  const byMount = new Map<string, ListenerConnection[]>();
  for (const c of safari) {
    const arr = byMount.get(c.mount) ?? [];
    arr.push(c);
    byMount.set(c.mount, arr);
  }
  for (const arr of byMount.values()) {
    arr.sort((a, b) => b.connectedSeconds - a.connectedSeconds);
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      const next = arr[i + 1];
      if (next && cur.connectedSeconds - next.connectedSeconds <= DOUBLE_WINDOW_S) {
        out.push({ ...cur, connections: 2 });
        i++; // consume the paired socket
      } else {
        out.push({ ...cur, connections: 1 });
      }
    }
  }
  return out;
}

// Returns [] when nobody's connected; throws only on auth/transport failure so
// the admin route can show the operator why the table is empty.
export async function getConnections(): Promise<ListenerConnection[]> {
  const password = await resolveAdminPassword();
  if (!password) throw new Error('Icecast admin password unavailable');
  const auth =
    'Basic ' + Buffer.from(`${config.icecast.adminUser}:${password}`).toString('base64');

  const rows: ListenerConnection[] = [];
  for (const mount of BROADCAST_MOUNTS) {
    const r = await fetchWithTimeout(`${config.icecast.adminUrl}?mount=${encodeURIComponent(mount)}`, {
      headers: { Authorization: auth },
      timeoutMs: 2000,
      bodyDeadline: true,
    });
    // A wrong password fails the same way on every mount — surface it.
    if (r.status === 401) {
      cachedAdminPassword = null; // re-read the file next time in case it rotated
      throw new Error('Icecast admin auth rejected');
    }
    // A disabled mount (e.g. Opus off by default) returns 400 — just skip it.
    if (!r.ok) continue;
    rows.push(...parseListClients(await r.text(), mount));
  }
  return rows;
}
