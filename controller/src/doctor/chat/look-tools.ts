// What DJ Doc can look up. Each tool chooses the fields it hands over one by
// one, never a spread of a stored object, and every result passes redact()
// before a model sees it (turn.ts). Titles, requests and log lines are other
// people's words: the system prompt says they are data, and no tool here
// changes anything.

import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { STATE_DIR } from '../../config.js';
import * as doctor from '../../doctor.js';
import * as settings from '../../settings.js';
import { DJ_DOC_KNOWLEDGE } from '../../doctor-knowledge.js';
import { budgetStatus } from '../../broadcast/dj-budget.js';
import { holdsSnapshot, recentCalls } from '../../llm/log.js';
import type { DoctorChatAct, DoctorChatCard, DoctorChatTrack } from '../../schemas/doctor-chat.js';
import type { DoctorReport } from '../types.js';
import { presenterRows } from './presenter-action.js';
import { readSettings } from './settings-map.js';
import type { StationApi } from './station.js';
import type { ToolHint } from './tool-choice-policy.js';

export interface LookResult { data: unknown; card?: DoctorChatCard }

export interface LookTool<A = any> {
  hint: ToolHint;
  /** What the operator reads while it runs. */
  label: string;
  act: DoctorChatAct;
  description: string;
  input: z.ZodType<A>;
  /** Its result can carry words a listener wrote (press-policy.ts). */
  listenerWords?: true;
  run(args: A, station: StationApi): Promise<LookResult>;
}

const look = <A>(tool: LookTool<A>): LookTool<A> => tool;
const clip = (text: unknown, max: number): string => {
  const s = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const matches = (text: string, query: string) =>
  (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every((w) => text.toLowerCase().includes(w));

/** An hourly-grid clock in the station's own zone. */
export function stationClock(iso: string | number | Date | undefined | null, timeZone: string): string | undefined {
  if (iso === undefined || iso === null) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleString('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

// ── Health ───────────────────────────────────────────────────────────────

/** A cached report older than this is run again: it answers "is it fine now?". */
const REPORT_FRESH_MS = 10 * 60_000;

export function projectReport(report: DoctorReport): LookResult {
  const found = report.sections.flatMap((s) => s.findings
    .filter((f) => !f.dismissed && (f.status === 'fail' || f.status === 'warn'))
    .map((f) => ({ section: s.name, ...f })));
  found.sort((a, b) => Number(b.status === 'fail') - Number(a.status === 'fail'));
  return {
    data: {
      checkedAt: report.t,
      counts: report.counts,
      problems: found.map((f) => ({
        section: f.section, label: f.label, status: f.status,
        detail: clip(f.detail, 300), hint: clip(f.hint, 300),
        ...(f.fix ? { fixId: f.fix.id } : {}),
      })),
      fine: report.sections.flatMap((s) => s.findings.filter((f) => f.status === 'ok').map((f) => `${s.name}: ${f.label}`)),
    },
    card: {
      kind: 'health',
      at: report.t,
      counts: report.counts,
      findings: found.slice(0, 6).map((f) => ({
        section: f.section, label: f.label, status: f.status as 'warn' | 'fail',
        ...(f.detail ? { detail: clip(f.detail, 220) } : {}),
        ...(f.hint ? { hint: clip(f.hint, 220) } : {}),
      })),
    },
  };
}

const healthReport = look({
  hint: { name: 'health_report', core: true, words: ['health', 'wrong', 'broken', 'problem', 'check', 'ok', 'fine', 'error', 'fail', 'warn'], pages: ['doctor', 'debug'] },
  label: 'Running the station checks',
  act: 'brain',
  description: 'The station health report: every failing or warning check with its cause, and the fixId of a one-click fix where there is one. Set fresh=true to run the checks again.',
  input: z.object({ fresh: z.boolean().optional() }),
  async run({ fresh }) {
    const { report } = await doctor.lastRun();
    const old = !report || Date.now() - Date.parse(report.t) > REPORT_FRESH_MS;
    return projectReport(fresh || old || !report ? await doctor.runDoctor() : report);
  },
});

// ── On air ───────────────────────────────────────────────────────────────

const trackOf = (t: any, note?: string): DoctorChatTrack => ({
  id: String(t?.subsonic_id ?? t?.id ?? ''),
  title: clip(t?.title, 120) || 'Untitled',
  artist: clip(t?.artist, 120) || 'Unknown artist',
  ...(t?.album ? { album: clip(t.album, 120) } : {}),
  ...(note ? { note } : {}),
});

const onAir = look({
  hint: { name: 'on_air', core: true, words: ['play', 'now', 'queue', 'next', 'song', 'track', 'air', 'silen', 'quiet', 'listen', 'mode', 'dead'], pages: ['dash'] },
  label: 'Looking at what is on air',
  act: 'mix',
  description: 'What is on air now: the track, the show and its host, the queue with expected times, the last tracks played, the station mode, whether the music has run out, and the listener count.',
  input: z.object({}),
  async run(_args, station) {
    const [state, now] = await Promise.all([station.get('/state'), station.get('/now-playing').catch(() => null)]);
    const tz = state.timezone || 'UTC';
    const source = (i: any) => (i.requestedBy === 'studio' ? 'the operator' : i.requestedBy ? 'a listener request' : i.source || undefined);
    const show = now?.activeShow ?? now?.context?.activeShow ?? null;
    const upcoming = (state.upcoming ?? []).slice(0, 8);
    return {
      data: {
        now: state.current ? { ...trackOf(state.current), startedAt: stationClock(state.current.startedAt, tz), chosenBy: source(state.current) } : 'nothing from the DJ queue is on air (the coast playlist, a jingle or silence)',
        show: show ? { name: show.name, host: show.persona?.name } : 'no show: the default host runs the station',
        upcoming: upcoming.map((i: any) => ({ ...trackOf(i), expectedAt: stationClock(i.airsAt, tz), chosenBy: source(i) })),
        justPlayed: (state.history ?? []).slice(0, 6).map((i: any) => ({ title: i.title, artist: i.artist, startedAt: stationClock(i.startedAt, tz) })),
        mode: state.mode?.runsAs ?? state.mode?.mode,
        aiPicks: state.autoPick, aiLinks: state.autoLink, choosingNow: state.pickerBusy,
        musicRanOut: !!state.musicStarved, ranOutSince: stationClock(state.musicStarvedSince, tz),
        pausedBecauseNobodyListens: !!state.streamIdle,
        requestsOpen: state.requests?.open,
        listeners: now?.listeners ?? undefined,
      },
      card: {
        kind: 'on-air',
        show: show?.name ?? null,
        host: show?.persona?.name ?? now?.dj?.name ?? null,
        current: state.current ? trackOf(state.current) : null,
        upcoming: upcoming.slice(0, 4).map((i: any) => trackOf(i, stationClock(i.airsAt, tz)?.replace(/^\w+,? /, ''))),
      },
    };
  },
});

// ── Why it played that ───────────────────────────────────────────────────

const PICKS_LOG = `${STATE_DIR}/logs/picks.log`;

export interface PickLine { at: string; source: string; track: string; reason: string }

/** Newest first. A line is `time \t source \t Artist — Title \t reason`. */
export function parsePicks(text: string, query = '', limit = 8): PickLine[] {
  const out: PickLine[] = [];
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const [at, source, track, ...reason] = lines[i].split('\t');
    if (!track || Number.isNaN(Date.parse(at))) continue;
    if (query && !matches(track, query)) continue;
    out.push({ at, source, track: clip(track, 200), reason: clip(reason.join(' '), 400) });
  }
  return out;
}

const whyPicked = look({
  hint: { name: 'why_picked', words: ['why', 'reason', 'chose', 'choos', 'pick', 'play', 'repeat'], pages: ['dash', 'stats'] },
  label: 'Reading the pick notes',
  listenerWords: true,
  act: 'crate',
  description: "The DJ's own note for why each track was picked, newest first. Give a title or artist to find one track; leave it out for the latest picks. A track with no line here was not chosen by the DJ (a request, the operator, or the coast playlist), or is too old.",
  input: z.object({ track: z.string().max(200).optional().describe('words from the title or artist') }),
  async run({ track }) {
    const read = (path: string) => readFile(path, 'utf8').catch(() => '');
    let picks = parsePicks(await read(PICKS_LOG), track);
    if (!picks.length && track) picks = parsePicks(await read(`${PICKS_LOG}.old`), track);
    return {
      data: picks.length ? { picks } : { picks: [], note: track ? 'No pick note names that track. Say so; do not guess a reason.' : 'No picks recorded yet.' },
      ...(picks.length ? { card: { kind: 'picks' as const, picks: picks.slice(0, 4).map(({ at, track: name, reason }) => ({ at, track: name, reason })) } } : {}),
    };
  },
});

// ── Logs, models, requests ───────────────────────────────────────────────

const boothLog = look({
  hint: { name: 'booth_log', words: ['log', 'happen', 'said', 'say', 'talk', 'spoke', 'speak', 'why', 'error', 'quiet', 'skip'], pages: ['debug'] },
  label: 'Reading the booth log',
  listenerWords: true,
  act: 'extras',
  description: 'The last 50 lines of the booth log, newest first: picks, spoken lines, scheduler decisions and errors. Filter with `find`.',
  input: z.object({ find: z.string().max(100).optional().describe('only lines containing these words') }),
  async run({ find }, station) {
    const { djLog = [], timezone } = await station.get('/debug/dj-log');
    const lines = djLog
      .map((l: any) => ({ at: stationClock(l.t, timezone || 'UTC'), kind: String(l.kind), line: clip(l.message, 260) }))
      .filter((l: any) => !find || matches(`${l.kind} ${l.line}`, find));
    return { data: { lines, ...(lines.length ? {} : { note: 'No matching line among the last 50.' }) } };
  },
});

const djBrain = look({
  hint: { name: 'dj_brain', words: ['model', 'llm', 'ai', 'token', 'slow', 'brain', 'budget', 'cost', 'timeout', 'ollama', 'provider'], pages: ['settings', 'stats', 'debug'] },
  label: "Checking the DJ's brain",
  act: 'brain',
  description: 'The language model behind the DJ: its recent calls (kind, model, time taken, error), any provider the station is holding back from, and the daily token budget.',
  input: z.object({}),
  async run() {
    const calls = recentCalls.slice(0, 40);
    return {
      data: {
        calls: calls.map((c) => ({ at: c.t, kind: c.kind, model: c.model, ms: c.ms, ok: c.ok !== false, tokens: c.usage?.total, ...(c.error ? { error: clip(c.error, 240) } : {}) })),
        held: holdsSnapshot().map((h) => ({ target: h.target, why: h.kind, reason: clip(h.reason, 240), triedAgainAt: new Date(h.retryAt).toISOString() })),
        budget: budgetStatus(),
      },
    };
  },
});

const requests = look({
  hint: { name: 'listener_requests', words: ['request', 'listener', 'asked', 'ask'], pages: ['dash', 'stats'] },
  label: 'Reading the request line',
  listenerWords: true,
  act: 'voice',
  description: 'The latest listener requests: what was asked for, how it ended and which track it became.',
  input: z.object({}),
  async run(_args, station) {
    const { requests: rows = [] } = await station.get('/requests');
    return {
      data: {
        requests: rows.slice(0, 20).map((r: any) => ({
          at: r.t, from: clip(r.requester, 60) || undefined, text: clip(r.text, 240), status: r.status, outcome: r.outcome ?? undefined,
          became: r.title ? `${r.artist ?? '?'} — ${r.title}` : undefined, tookMs: r.ms ?? undefined,
        })),
      },
    };
  },
});

const trackFailures = look({
  hint: { name: 'track_failures', words: ['fail', 'fetch', 'skipp', 'missing', 'file', 'broken', 'navidrome'], pages: ['library', 'music'] },
  label: 'Looking for tracks that failed',
  act: 'mix',
  description: 'Tracks the mixer could not fetch from the music server lately, so they never aired.',
  input: z.object({}),
  async run(_args, station) {
    const { failures = [], retentionDays, warnings } = await station.get('/debug/playback-failures');
    return {
      data: {
        total: failures.length, daysKept: retentionDays, warnings,
        failures: failures.slice(0, 20).map((f: any) => ({ at: f.t, track: `${f.artist ?? '?'} — ${f.title ?? '?'}`, chosenBy: f.source })),
      },
    };
  },
});

// ── Library, shows, settings, knowledge ──────────────────────────────────

const searchLibrary = look({
  hint: { name: 'search_library', words: ['find', 'search', 'have', 'library', 'album', 'artist', 'song', 'queue', 'play', 'add'], pages: ['library', 'playlists'] },
  label: 'Digging through the crates',
  act: 'crate',
  description: 'Search the music library by title, artist or album. Returns real tracks with their ids. Never name a track as being in the library unless it came from here.',
  input: z.object({ query: z.string().min(1).max(200) }),
  async run({ query }, station) {
    const { results = [], hasMore } = await station.get(`/dj/search?q=${encodeURIComponent(query)}&limit=12`);
    const tracks = results.map((r: any) => ({
      ...trackOf(r), year: r.originalYear ?? r.year ?? undefined, genre: r.genre ?? undefined,
      moods: r.moods?.length ? r.moods : undefined, energy: r.energy ?? undefined, bpm: r.bpm ?? undefined,
      neverPlay: r.blockedBy ? true : undefined,
    }));
    return {
      data: tracks.length ? { tracks, more: !!hasMore } : { tracks: [], note: 'Nothing in the library matches those words.' },
      ...(tracks.length ? { card: { kind: 'tracks' as const, title: clip(query, 80), tracks: results.slice(0, 6).map((r: any) => trackOf(r)) } } : {}),
    };
  },
});

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A day's 24 slots as runs: `09:00–12:00 Morning Dub`. */
export function scheduleRuns(slots: Array<string | null> | undefined, nameOf: (id: string) => string | undefined): string[] {
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  const out: string[] = [];
  for (let h = 0; h < 24;) {
    const id = slots?.[h] || null;
    let end = h + 1;
    while (end < 24 && (slots?.[end] || null) === id) end += 1;
    const name = id ? nameOf(id) : undefined;
    if (name) out.push(`${hh(h)}–${hh(end)} ${name}`);
    h = end;
  }
  return out;
}

const showSchedule = look({
  hint: { name: 'shows', words: ['show', 'schedule', 'host', 'persona', 'dj', 'tonight', 'today', 'tomorrow', 'week'], pages: ['shows', 'personas'] },
  label: 'Checking the running order',
  act: 'extras',
  description: 'The shows with their brief, moods and host, the weekly schedule in station time, any takeover, and the personas with how much each talks and whether DJ mode is on.',
  input: z.object({}),
  async run(_args, station) {
    const s = await station.get('/schedule');
    const host = (id: string) => s.personas?.find((p: any) => p.id === id)?.name;
    const show = (id: string) => s.shows?.find((x: any) => x.id === id)?.name;
    return {
      data: {
        timezone: s.timezone,
        shows: (s.shows ?? []).map((x: any) => ({ name: x.name, host: host(x.personaId), brief: clip(x.topic, 240), moods: x.moods })),
        week: Object.fromEntries(DAYS.map((d, i) => [d, scheduleRuns(s.schedule?.[i], show)])),
        emptyHours: 'the default host runs the station with no show',
        takeover: s.override ? { show: show(s.override.showId) ?? 'default programming', until: stationClock(s.override.expiresAt, s.timezone) } : null,
        personas: presenterRows(),
      },
    };
  },
});

const stationSettings = look({
  hint: { name: 'station_settings', words: ['setting', 'set', 'chang', 'turn', 'config', 'option', 'enable', 'disable', 'switch', 'how', 'more', 'less', 'limit'], pages: ['settings', 'imaging'] },
  label: 'Reading the settings',
  act: 'mix',
  description: 'Current station settings with their admin page and label. `about` narrows it, e.g. "crossfade" or "requests". Keys and passwords are never included.',
  input: z.object({ about: z.string().max(80).optional() }),
  async run({ about }) {
    return {
      data: readSettings(settings.get(), about).map((r) => ({
        key: r.key, value: r.value, label: r.label, page: r.where,
        ...(r.note ? { note: r.note } : {}), ...(r.restart ? { needsMixerRestart: true } : {}),
      })),
    };
  },
});

const SECTIONS = DJ_DOC_KNOWLEDGE.split(/^## /m).slice(1).map((s) => {
  const end = s.indexOf('\n');
  return { title: s.slice(0, end).trim(), body: s.slice(end + 1).trim() };
});

/** The knowledge sections whose words fit, best first. */
export function knowledgeFor(topic: string, limit = 3): Array<{ title: string; body: string }> {
  const words = topic.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? [];
  return SECTIONS
    .map((s) => {
      const title = s.title.toLowerCase();
      const body = s.body.toLowerCase();
      return { s, score: words.reduce((n, w) => n + (title.includes(w) ? 5 : 0) + (body.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}

const manual = look({
  hint: { name: 'how_it_works', words: ['how', 'what', 'explain', 'mean', 'should', 'recommend', 'best', 'work', 'set', 'engine', 'voice', 'stem'], pages: ['settings', 'connect', 'music', 'moods', 'skills'] },
  label: 'Checking the manual',
  act: 'brain',
  description: 'The operator guide to how SUB/WAVE works and what to choose: models, track selection, voices, budget, backups, streams, tagging, analysis, stems, where to look when things break.',
  input: z.object({ topic: z.string().min(1).max(120) }),
  async run({ topic }) {
    const found = knowledgeFor(topic);
    return { data: found.length ? { sections: found } : { sections: [], topics: SECTIONS.map((s) => s.title), note: 'The guide does not cover that. Say you are not sure.' } };
  },
});

export const LOOK_TOOLS: readonly LookTool[] = [
  healthReport, onAir, whyPicked, boothLog, djBrain, requests, trackFailures, searchLibrary, showSchedule, stationSettings, manual,
];
