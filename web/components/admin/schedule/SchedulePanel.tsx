'use client';


import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAdminAuth } from '../../../lib/adminAuth';
import { AdminResponseError, adminJson, useAdminMutation } from '../../../lib/admin-query';
import { BOARD_HOUR_PX, useBoardDensity } from '../../../lib/adminView';
import { isTyping } from '../../../lib/isTyping';
import { notify, errorMessage } from '../../../lib/notify';
import { fmtClock, normalizeStationLocale, zonedDayHour } from '../../../lib/format';
import type { StationLocale } from '../../../lib/types';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { useUnsavedGuard } from '../../../hooks/useUnsavedGuard';
import { cn } from '../../../lib/cn';
import { Button } from '../../ui/button';
import { Modal } from '../../ui/modal';
import { SkeletonRows } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/ui/error-state';
import { Card } from '../ui';
import Board from './Board';
import SaveBar from './SaveBar';
import EditorBand, { LineEditor } from './EditorBand';
import type { EditorLine, Suggestion } from './EditorBand';
import { ColorChip, Mu } from './bits';
import type { WeekHistory } from './history';
import { commitWeek, redoWeek, savedWeek, startHistory, undoWeek } from './history';
import type { Block, DragPlan, Schedule, ScheduleShow } from './lib';
import {
  DAYS, applyRunDrag, blockAhead, blockAt, bookedHours, cloneWeek, copyDay, dayBlocks,
  dayName, daysLabel, diffCells, diffRanges, emptyWeek, fillDayToggle, fillHourToggle,
  hhmm, occupants, resizeBlock, setRange, showColorAt, showHours, toggleDay, weekOrders,
} from './lib';
import { settingsKeys, useSettingsQuery } from '../settings/queries';
import { scheduleKeys, useScheduleOverrideQuery } from './queries';
import { isDefaultTakeover, takeoverShowId } from '@/lib/schemas.generated';

/** The airtime-bar tick — hours a show "should" get in a week. */
const WEEKLY_TARGET = 12;

function scheduleWriteError(error: unknown): string {
  if (error instanceof AdminResponseError) {
    return typeof error.body.error === 'string' && error.body.error
      ? error.body.error
      : `failed (${error.status})`;
  }
  return errorMessage(error);
}

interface Persona {
  id: string;
  name?: string;
}

interface SettingsResponse {
  values?: {
    shows?: Array<Record<string, unknown>>;
    schedule?: Schedule;
    personas?: Persona[];
    timezone?: string;
    locale?: StationLocale;
  };
  serverTimezone?: string;
}

// Legacy singular fields hydrate as one-element lists (same coercion as ShowsPanel).
function hydrateShow(raw: Record<string, unknown>): ScheduleShow | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  return {
    id,
    name: name || 'untitled',
    personaId: typeof raw.personaId === 'string' ? raw.personaId : '',
    moods: Array.isArray(raw.moods)
      ? (raw.moods as string[])
      : typeof raw.mood === 'string' && raw.mood ? [raw.mood] : [],
    energies: Array.isArray(raw.energies)
      ? (raw.energies as string[])
      : typeof raw.energy === 'string' && raw.energy ? [raw.energy] : [],
  };
}

export default function SchedulePanel() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const router = useRouter();
  const [shows, setShows] = useState<ScheduleShow[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [history, setHistory] = useState<WeekHistory | null>(null);
  const schedule = history?.week ?? null;
  const [serverSchedule, setServerSchedule] = useState<Schedule | null>(null);
  const [tz, setTz] = useState<string | undefined>(undefined);
  const [locale, setLocale] = useState<StationLocale>(normalizeStationLocale(undefined));
  const [now, setNow] = useState(() => new Date());
  const queryEnabled = hydrated && !needsAuth;
  const settingsQuery = useSettingsQuery<SettingsResponse>({
    adminFetch,
    enabled: queryEnabled,
    refetchOnMount: 'always',
  });
  const overrideQuery = useScheduleOverrideQuery(adminFetch, queryEnabled);
  const err = settingsQuery.error && !schedule ? errorMessage(settingsQuery.error) : null;

  // Board columns collapsed to rails, keyed by storage day (0=Sun..6=Sat).
  const [folded, setFolded] = useState<Record<number, boolean>>({});
  // The line editor sits above the fold, so a pick has to scroll it into view.
  const bandRef = useRef<HTMLDivElement>(null);

  const [line, setLine] = useState<EditorLine>({ day: 6, start: 16, end: 18 });
  const [lineShowId, setLineShowId] = useState<string | null>(null);
  const [lineDays, setLineDays] = useState<number[]>([6]);

  // The armed show — the shelf chip acting as a brush (#1204). Deliberately not
  // `lineShowId`, which every card click sets: bulk fills must not ride on that.
  const [armedShowId, setArmedShowId] = useState<string | null>(null);
  const [density, setDensity] = useBoardDensity();

  const [dismissed, setDismissed] = useState<string[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  // The live takeover (#930), read-only here; pin/cancel live on the dash.
  const override = overrideQuery.data?.override ?? null;

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const applySettings = (j: SettingsResponse) => {
    if (!j.values) return;
      const week = emptyWeek();
      const sched = j.values?.schedule || {};
      for (let d = 0; d < 7; d++) {
        const day = (sched as Record<number, (string | null)[] | undefined>)[d];
        if (Array.isArray(day)) for (let h = 0; h < 24; h++) week[d]![h] = day[h] ?? null;
      }
      const loaded = (j.values?.shows || [])
        .map(hydrateShow)
        .filter((s): s is ScheduleShow => !!s);
      setShows(loaded);
      setPersonas(j.values?.personas || []);
      setTz(j.values?.timezone || j.serverTimezone);
      setLocale(normalizeStationLocale(j.values?.locale));
      setHistory(startHistory(week));
      setServerSchedule(cloneWeek(week));
      const { dow, hour } = zonedDayHour(new Date(), j.values?.timezone || j.serverTimezone);
      const b = blockAt(week, dow, hour);
      setLine({ day: b.day, start: b.start, end: b.start + b.span });
      setLineDays([b.day]);
      setLineShowId(b.showId ?? loaded[0]?.id ?? null);
  };

  const load = async () => {
    const result = await settingsQuery.refetch();
    if (result.data && !result.error && !schedule) applySettings(result.data);
  };

  // A query refresh may update roster metadata but never this mount's unsaved week.
  const settingsAppliedRef = useRef(false);
  useEffect(() => {
    if (
      !settingsQuery.data
      || settingsQuery.error
      || settingsQuery.isFetching
      || settingsAppliedRef.current
    ) return;
    settingsAppliedRef.current = true;
    applySettings(settingsQuery.data);
  }, [settingsQuery.data, settingsQuery.error, settingsQuery.isFetching]);

  const { dow: nowDay, hour: nowHour } = zonedDayHour(now, tz);
  const stationMinute = useMemo(() => {
    try {
      return Number(new Intl.DateTimeFormat('en-US', { minute: 'numeric', timeZone: tz || undefined }).format(now));
    } catch {
      return now.getMinutes();
    }
  }, [now, tz]);

  const colorOf = (id: string | null | undefined): string =>
    showColorAt(id ? shows.findIndex(s => s.id === id) : -1);
  const showById = (id: string | null) => shows.find(s => s.id === id) ?? null;
  const personaName = (id: string) => personas.find(p => p.id === id)?.name || '—';
  // Bare values only — "Saaya · night · low", no field labels.
  const metaOf = (id: string | null): string => {
    const s = showById(id);
    if (!s) return 'the station runs itself';
    const bits = [personaName(s.personaId), s.moods.join(', ')];
    if (s.energies.length) bits.push(s.energies.join(', '));
    return bits.filter(Boolean).join(' · ');
  };
  const hoursOf = (id: string) => (schedule ? showHours(schedule, id) : 0);

  const booked = schedule ? bookedHours(schedule) : 0;
  const orders = useMemo(() => (schedule ? weekOrders(schedule) : []), [schedule]);
  const dirty = schedule && serverSchedule ? diffCells(schedule, serverSchedule) : 0;

  const liveOverride = override && override.expiresAt > now.getTime() ? override : null;
  const pinnedShowId = takeoverShowId(liveOverride);
  const pinnedShow = pinnedShowId ? showById(pinnedShowId) : null;
  const defaultTakeover = isDefaultTakeover(liveOverride);
  // A takeover owns this header only when it resolves to a roster show or Default
  // programming; anything else voids it, matching getScheduleOverride (#1507).
  const airingTakeover = liveOverride && (pinnedShow || defaultTakeover) ? liveOverride : null;

  // Resolve through the roster: a show deleted in another tab leaves a dangling brush.
  const armedShow = armedShowId ? showById(armedShowId) : null;
  const armedId = armedShow?.id ?? null;

  /** The sentence editor follows the brush so the two editing paths agree. */
  const armShow = (id: string) => {
    setArmedShowId(cur => (cur === id ? null : id));
    setLineShowId(id);
  };

  useEffect(() => {
    if (!armedId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Radix consumes Escape in a capture listener; closing an overlay must
      // not also drop the brush.
      if (e.key === 'Escape' && !e.defaultPrevented) setArmedShowId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [armedId]);

  /** Every edit to the week goes through here, named, so undo can say what it takes
   *  back. The toast is the live region, so it confirms too. */
  const editWeek = (next: Schedule, label: string) => {
    setHistory(cur => (cur ? commitWeek(cur, next, label) : cur));
    const saved = serverSchedule !== null && diffCells(serverSchedule, next) === 0;
    notify.ok(saved ? `${label} — the week is as saved.` : `${label} — unsaved until you save the week.`);
  };

  /** Day header with a show armed: all 24 hours, or clear when the day already
   *  runs nothing else, so a second click undoes the first. */
  const fillDay = (day: number) => {
    if (!schedule || !armedShow) return;
    const next = fillDayToggle(schedule, day, armedShow.id);
    const cleared = (next[day] ?? []).every(c => c == null);
    editWeek(next, cleared ? `${dayName(day)} cleared` : `“${armedShow.name}” across ${dayName(day)}`);
  };

  /** Gutter hour with a show armed: that hour every day, same toggle-off rule. */
  const fillHour = (hour: number) => {
    if (!schedule || !armedShow) return;
    const next = fillHourToggle(schedule, hour, armedShow.id);
    const cleared = DAYS.every(d => next[d.key]?.[hour] == null);
    editWeek(next, cleared
      ? `${hhmm(hour)} cleared all week`
      : `“${armedShow.name}” at ${hhmm(hour)} every day`);
  };

  const pick = (b: Block) => {
    setLine({ day: b.day, start: b.start, end: b.start + b.span });
    setLineDays([b.day]);
    setLineShowId(b.showId ?? lineShowId ?? shows[0]?.id ?? null);
    // block: 'nearest' makes this a no-op when the order desk is already visible.
    bandRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const applyLine = (value: string | null) => {
    if (!schedule) return;
    const days = lineDays.includes(line.day) ? lineDays : [...lineDays, line.day];
    const when = `${daysLabel(days)} ${hhmm(line.start)} – ${hhmm(line.end)}`;
    editWeek(
      setRange(schedule, days, line.start, line.end, value),
      value ? `“${showById(value)?.name ?? 'show'}” now ${when}` : `${when} cleared`,
    );
  };

  // The order's own day must stay inside the set, or `applyLine` re-adds it.
  const chooseDays = (days: number[]) => {
    setLineDays(days);
    if (!days.includes(line.day)) setLine(cur => ({ ...cur, day: days[0] ?? cur.day }));
  };

  const dropShow = (b: Block, showId: string) => {
    if (!schedule || !showById(showId)) return;
    editWeek(
      setRange(schedule, [b.day], b.start, b.start + b.span, showId),
      `“${showById(showId)?.name ?? 'show'}” now ${dayName(b.day)} ${hhmm(b.start)} – ${hhmm(b.start + b.span)}`,
    );
    setLine({ day: b.day, start: b.start, end: b.start + b.span });
    setLineDays([b.day]);
    setLineShowId(showId);
  };

  // Vacated hours fall silent; gained ones overwrite, so a run grows into its neighbour.
  const resizeRun = (b: Block, start: number, end: number) => {
    if (!schedule || !b.showId) return;
    editWeek(
      resizeBlock(schedule, b, start, end),
      `“${showById(b.showId)?.name ?? 'show'}” now ${dayName(b.day)} ${hhmm(start)} – ${hhmm(end)}`,
    );
    setLine({ day: b.day, start, end });
    setLineDays([b.day]);
    setLineShowId(b.showId);
  };

  const dragRun = (b: Block, plan: DragPlan) => {
    if (!schedule || !b.showId) return null;
    const r = applyRunDrag(schedule, b, plan);
    if (r.week === schedule) return null;
    editWeek(
      r.week,
      `“${showById(b.showId)?.name ?? 'show'}” now ${dayName(b.day)} ${hhmm(r.start)} – ${hhmm(r.end)}`
      + (r.shifted ? ` (${r.shifted} other show${r.shifted === 1 ? '' : 's'} shifted)` : ''),
    );
    setLine({ day: b.day, start: r.start, end: r.end });
    setLineDays([b.day]);
    setLineShowId(b.showId);
    return r;
  };

  // The removed line lands in the order desk preselected, ready to book again.
  const removeRun = (b: Block) => {
    if (!schedule || !b.showId) return;
    editWeek(
      setRange(schedule, [b.day], b.start, b.start + b.span, null),
      `“${showById(b.showId)?.name ?? 'show'}” off ${dayName(b.day)} ${hhmm(b.start)} – ${hhmm(b.start + b.span)}`,
    );
    setLine({ day: b.day, start: b.start, end: b.start + b.span });
    setLineDays([b.day]);
    setLineShowId(b.showId);
  };

  // Where the edited line would sit in the week's order stack.
  const orderNo = useMemo(() => {
    const dayIdx = (d: number) => DAYS.findIndex(x => x.key === d);
    return orders.filter(o =>
      dayIdx(o.day) < dayIdx(line.day) ||
      (o.day === line.day && o.start < line.start),
    ).length + 1;
  }, [orders, line]);

  const saveScheduleMutation = useAdminMutation<{
    schedule: Schedule;
    dropped?: number;
  }, Schedule>({
    adminFetch,
    request: (week, fetcher) => adminJson(fetcher, '/schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule: week }),
    }),
    onDone: async (result, _week, client) => {
      client.setQueryData<SettingsResponse>(settingsKeys.detail(), previous => {
        if (!previous?.values) return previous;
        return {
          ...previous,
          values: { ...previous.values, schedule: result.schedule },
        };
      });
      await client.invalidateQueries({ queryKey: scheduleKeys.override(), exact: true });
    },
    toastOnError: false,
  });
  const busy = saveScheduleMutation.isPending;

  const saveWeek = async (): Promise<boolean> => {
    if (!schedule) return false;
    try {
      const j = await saveScheduleMutation.mutateAsync(cloneWeek(schedule));
      setHistory(cur => (cur ? savedWeek(cur, schedule, cloneWeek(j.schedule)) : cur));
      setServerSchedule(cloneWeek(j.schedule));
      notify.ok(j.dropped
        ? `Week saved — ${j.dropped} slot(s) skipped (unsaved shows). The current hour applies on the next pick.`
        : 'Week saved — the current hour applies on the next pick.');
      return true;
    } catch (e) {
      notify.err(scheduleWriteError(e));
      return false;
    }
  };

  const discardEdits = () => {
    if (serverSchedule) editWeek(cloneWeek(serverSchedule), 'Edits discarded');
  };

  const copyDays = (from: number, to: number[]) => {
    if (schedule) editWeek(copyDay(schedule, from, to), `${dayName(from)} copied onto ${daysLabel(to)}`);
  };

  const undoLabel = history?.past.at(-1)?.label ?? null;
  const redoLabel = history?.future[0]?.label ?? null;
  const gestureRef = useRef(false);
  const step = (back: boolean): boolean => {
    const label = back ? undoLabel : redoLabel;
    if (!label || gestureRef.current) return false;
    setHistory(cur => (cur ? (back ? undoWeek(cur) : redoWeek(cur)) : cur));
    notify.info(`${back ? 'Undone' : 'Redone'}: ${label}`);
    return true;
  };
  // Ref-held like the save chord. A dialog over the board keeps the keys to itself.
  const chordStepRef = useRef<(back: boolean) => boolean>(() => false);
  chordStepRef.current = back => !reviewOpen && pendingHref === null && step(back);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      const redo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
      if (key !== 'z' && !redo) return;
      if (chordStepRef.current(!redo)) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ⌘S / Ctrl+S saves. Ref-held so the listener registers once but sees the current week.
  const chordSaveRef = useRef<() => boolean>(() => false);
  chordSaveRef.current = () => {
    if (dirty === 0 || busy) return false;
    void saveWeek();
    return true;
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 's') return;
      // Swallow the browser's Save-page chord only when a week went out with it.
      if (chordSaveRef.current()) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useUnsavedGuard(dirty > 0, setPendingHref);

  const leaveTo = (href: string) => {
    setPendingHref(null);
    router.push(href);
  };

  const suggestions: Suggestion[] = useMemo(() => {
    if (!schedule) return [];
    const out: Suggestion[] = [];
    // Gap: a silent block some show already covers at the same hours on ≥4 other days.
    for (const d of DAYS) {
      for (const b of dayBlocks(schedule, d.key).filter(x => !x.showId)) {
        let best: { show: ScheduleShow; count: number } | null = null;
        for (const s of shows) {
          let count = 0;
          for (const od of DAYS) {
            if (od.key === b.day) continue;
            let all = true;
            for (let h = b.start; h < b.start + b.span; h++)
              if (schedule[od.key]?.[h] !== s.id) { all = false; break; }
            if (all) count++;
          }
          if (count >= 4 && (!best || count > best.count)) best = { show: s, count };
        }
        if (best) {
          const { show } = best;
          out.push({
            key: `gap-${b.day}-${b.start}`,
            kind: 'Gap',
            text: `${dayName(b.day)} ${hhmm(b.start)} → ${hhmm(b.start + b.span)} is silent. ${show.name} covers that slot most other days.`,
            actionLabel: `Extend ${show.name}`,
            onAction: () => editWeek(
              setRange(schedule, [b.day], b.start, b.start + b.span, show.id),
              `“${show.name}” now ${dayName(b.day)} ${hhmm(b.start)} – ${hhmm(b.start + b.span)}`,
            ),
            dismissLabel: 'Leave it quiet',
          });
        }
      }
    }
    // Balance: a defined show with no airtime at all.
    for (const s of shows) {
      if (showHours(schedule, s.id) > 0) continue;
      const firstSilent = DAYS.flatMap(d => dayBlocks(schedule, d.key)).find(b => !b.showId);
      if (!firstSilent) continue;
      out.push({
        key: `bal-${s.id}`,
        kind: 'Balance',
        text: `${s.name} isn't on the schedule at all. Give it some airtime?`,
        actionLabel: 'Pick a slot',
        onAction: () => {
          pick(firstSilent);
          setLineShowId(s.id);
        },
        dismissLabel: 'Dismiss',
      });
    }
    return out.filter(sug => !dismissed.includes(sug.key)).slice(0, 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedule, shows, dismissed]);

  const airtime = useMemo(() => {
    if (!schedule) return { rows: [], tickPct: 0 };
    const withHours = shows.map(s => ({ s, hours: showHours(schedule, s.id) }));
    const maxHours = Math.max(0, ...withHours.map(x => x.hours));
    const scale = Math.max(maxHours, WEEKLY_TARGET * 1.4) * 1.06;
    return {
      rows: withHours
        .sort((a, b) => b.hours - a.hours)
        .map(({ s, hours }) => ({
          id: s.id,
          name: s.name,
          color: colorOf(s.id),
          hours,
          pct: scale ? (hours / scale) * 100 : 0,
          under: hours < WEEKLY_TARGET,
        })),
      tickPct: scale ? (WEEKLY_TARGET / scale) * 100 : 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedule, shows]);

  if (err) {
    return (
      <div className="p-5">
        <Card title="Schedule" sub="the rundown">
          <ErrorState error={err} onRetry={load} />
        </Card>
      </div>
    );
  }
  if (!schedule) {
    return (
      <div className="p-5">
        <Card title="Schedule" sub="the rundown">
          <SkeletonRows rows={6} />
        </Card>
      </div>
    );
  }

  const curBlock = blockAt(schedule, nowDay, nowHour);
  const nextBlock = blockAhead(schedule, nowDay, nowHour, 1);
  const laterBlock = blockAhead(schedule, nowDay, nowHour, 2);
  const elapsedMin = (nowHour - curBlock.start) * 60 + stationMinute;
  const totalMin = curBlock.span * 60;
  const leftMin = Math.max(0, totalMin - elapsedMin);
  const leftLabel = leftMin > 59
    ? `${Math.floor(leftMin / 60)} h ${leftMin % 60} min left`
    : `${leftMin} min left`;

  const onAirShow = defaultTakeover ? null : pinnedShow ?? showById(curBlock.showId);
  const onAirColor = defaultTakeover
    ? null
    : pinnedShow ? colorOf(pinnedShow.id) : curBlock.showId ? colorOf(curBlock.showId) : null;

  const zoneLabel = tz || Intl.DateTimeFormat().resolvedOptions().timeZone;

  const editedRanges = serverSchedule ? diffRanges(schedule, serverSchedule) : [];
  const orderDays = lineDays.includes(line.day) ? lineDays : [...lineDays, line.day];
  const held = occupants(schedule, orderDays, line.start, line.end);
  const heldNames = held.map(id => showById(id)?.name).filter(Boolean);
  const heldLabel = heldNames.length === 0
    ? 'is silent now'
    : held.length === 1
      ? `is ${heldNames[0]} now`
      : `holds ${heldNames.slice(0, 2).join(', ')}${heldNames.length > 2 ? ` +${heldNames.length - 2}` : ''} now`;

  return (
    <div className="flex min-h-full min-w-0 flex-1 flex-col bg-[var(--card-bg)]">
      <div className="border-b border-ink px-5 py-3 sm:px-[30px]">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="eyebrow whitespace-nowrap text-vermilion">Show plan · The Rundown</span>
            <span aria-hidden="true" className="hidden h-px w-[18px] bg-[color-mix(in_oklab,var(--ink)_28%,transparent)] sm:block" />
            <Mu className="text-[9px]">Times in {zoneLabel}</Mu>
          </div>
          <div className="ml-auto flex flex-none flex-wrap items-center gap-3 sm:flex-nowrap">
            {dirty > 0 && (
              <span className="hidden flex-none items-center gap-2 sm:flex">
                <span aria-hidden="true" className="size-1.5 bg-[var(--accent)]" />
                <Mu className="text-[9px] whitespace-nowrap text-ink">
                  {`${dirty} unsaved edit${dirty === 1 ? '' : 's'}`}
                </Mu>
                <button
                  type="button"
                  onClick={() => setReviewOpen(true)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[9px] tracking-[0.16em] text-muted uppercase underline hover:text-ink"
                >
                  Review
                </button>
              </span>
            )}
            <Button asChild variant="default" size="sm" className="min-h-9 sm:min-h-0">
              <Link href="/admin/shows">New show →</Link>
            </Button>
            <Button
              variant="accent"
              size="sm"
              className="hidden sm:inline-flex"
              onClick={saveWeek}
              disabled={busy || dirty === 0}
            >
              {busy ? 'Saving…' : 'Save the week'}
            </Button>
          </div>
        </div>
        <h1 className="sr-only">The Rundown — programme the week, one hour at a time</h1>
      </div>

      <div className="border-b border-ink bg-[var(--page-bg)]">
        <div className="grid grid-cols-1 sm:grid-cols-3">
          <NowCell
            label={airingTakeover ? 'On air · takeover' : 'On air'}
            live
            time={airingTakeover
              ? `until ${fmtClock(airingTakeover.expiresAt, tz, locale)}`
              : `${hhmm(curBlock.start)} – ${hhmm(curBlock.start + curBlock.span)}`}
            left={airingTakeover ? undefined : leftLabel}
            name={defaultTakeover
              ? 'Default programming'
              : onAirShow ? onAirShow.name : 'Nobody in the chair'}
            color={onAirColor}
            meta={defaultTakeover
              ? 'autonomous music · default DJ'
              : metaOf(pinnedShow ? pinnedShow.id : curBlock.showId)}
            pct={airingTakeover ? undefined : Math.min(100, Math.round((elapsedMin / totalMin) * 100))}
          />
          <NowCell
            label="Up next"
            time={`${hhmm(nextBlock.start)} – ${hhmm(nextBlock.start + nextBlock.span)}`}
            name={showById(nextBlock.showId)?.name ?? 'Nobody in the chair'}
            color={nextBlock.showId ? colorOf(nextBlock.showId) : null}
            meta={metaOf(nextBlock.showId)}
            // Last cell on a phone when "After that" is hidden; its own rule would
            // double up against the band's bottom edge.
            className="max-sm:border-b-0"
          />
          <NowCell
            label="After that"
            time={`${hhmm(laterBlock.start)} – ${hhmm(laterBlock.start + laterBlock.span)}`}
            name={showById(laterBlock.showId)?.name ?? 'Nobody in the chair'}
            color={laterBlock.showId ? colorOf(laterBlock.showId) : null}
            meta={metaOf(laterBlock.showId)}
            last
            // Hidden on phones: three stacked cells cost ~190px before any of the week shows.
            className="hidden sm:block"
          />
        </div>

      </div>

      <div className="min-w-0 px-5 pt-4 sm:px-[30px]">
        <div ref={bandRef} className="mb-4 scroll-mt-4">
          <LineEditor
            shows={shows}
            line={line}
            lineShowId={lineShowId}
            lineDays={orderDays}
            currentLabel={heldLabel}
            colorOf={colorOf}
            onLineChange={patch => setLine(cur => ({ ...cur, ...patch }))}
            onLineShow={setLineShowId}
            onToggleLineDay={d => chooseDays(toggleDay(orderDays, d))}
            onSetLineDays={chooseDays}
            onAir={() => applyLine(lineShowId)}
            onQuiet={() => applyLine(null)}
            orderNo={orderNo}
          />
        </div>
      </div>
      <div className="min-w-0 pb-[30px]">
        <Board
          schedule={schedule}
          shows={shows}
          folded={folded}
          onToggleFold={d => setFolded(f => ({ ...f, [d]: !f[d] }))}
          todayKey={nowDay}
          nowMinute={nowHour * 60 + stationMinute}
          colorOf={colorOf}
          hoursOf={hoursOf}
          onPick={pick}
          onRemove={removeRun}
          onResize={resizeRun}
          onDropShow={dropShow}
          onDragRun={dragRun}
          armedShowId={armedId}
          onArmShow={armShow}
          onFillDay={fillDay}
          onFillHour={fillHour}
          density={density}
          hourPx={BOARD_HOUR_PX[density]}
          onDensity={setDensity}
          undoLabel={undoLabel}
          redoLabel={redoLabel}
          onUndo={() => step(true)}
          onRedo={() => step(false)}
          copyFrom={line.day}
          onCopyDay={copyDays}
          onGesture={active => { gestureRef.current = active; }}
        />
      </div>
      <div className="flex-1 pb-1">
        <EditorBand
          stats={{
            booked,
            showCount: new Set(orders.map(o => o.showId)).size,
            orderCount: orders.length,
          }}
          suggestions={suggestions}
          onDismissSuggestion={key => setDismissed(cur => [...cur, key])}
          airtime={airtime.rows}
          tickPct={airtime.tickPct}
          target={WEEKLY_TARGET}
        />
      </div>

      <SaveBar
        dirty={dirty}
        busy={busy}
        onReview={() => setReviewOpen(true)}
        onDiscard={discardEdits}
        onSave={saveWeek}
      />

      <Modal
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        title="Unsaved edits"
        sub={`${dirty} hour${dirty === 1 ? '' : 's'} changed`}
        width={560}
        footer={
          <div className="flex w-full items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                discardEdits();
                setReviewOpen(false);
              }}
            >
              Discard edits
            </Button>
            <span className="ml-auto">
              <Button
                variant="accent"
                size="sm"
                disabled={busy}
                onClick={async () => { if (await saveWeek()) setReviewOpen(false); }}
              >
                {busy ? 'Saving…' : 'Save the week'}
              </Button>
            </span>
          </div>
        }
      >
        <div className="grid gap-1">
          {editedRanges.length === 0 && (
            <Mu className="text-[9px]">Nothing pending — the week on air matches this screen.</Mu>
          )}
          {editedRanges.map(r => (
            <div
              key={`${r.day}-${r.start}`}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-separator-soft px-1 py-1.5"
            >
              <span className="w-[150px] flex-none font-mono text-[11px] font-bold tracking-[0.06em] text-muted">
                {dayName(r.day)} {hhmm(r.start)} – {hhmm(r.end)}
              </span>
              <span className="text-[12.5px] text-ink">
                {showById(r.fromId)?.name ?? 'silent'}
                {' → '}
                <b>{showById(r.toId)?.name ?? 'silent'}</b>
              </span>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={pendingHref !== null}
        onOpenChange={open => { if (!open) setPendingHref(null); }}
        title="Leave without saving?"
        sub={`${dirty} hour${dirty === 1 ? '' : 's'} changed`}
        width={520}
        footer={
          <div className="flex w-full flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingHref(null)}>
              Stay here
            </Button>
            <span className="ml-auto flex flex-wrap gap-2">
              <Button
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => { if (pendingHref) leaveTo(pendingHref); }}
              >
                Discard and leave
              </Button>
              <Button
                variant="accent"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  const href = pendingHref;
                  // A failed save keeps the operator here with the edits.
                  if (href && await saveWeek()) leaveTo(href);
                }}
              >
                {busy ? 'Saving…' : 'Save and leave'}
              </Button>
            </span>
          </div>
        }
      >
        <div className="grid gap-2">
          <span className="text-[13px] leading-[1.6] text-ink">
            These edits only exist on this screen. Leave now and the station keeps
            running the week it already has.
          </span>
          <Mu className="text-[9px]">
            {editedRanges.slice(0, 4).map(r => `${dayName(r.day)} ${hhmm(r.start)}–${hhmm(r.end)}`).join(' · ')}
            {editedRanges.length > 4 ? ` · +${editedRanges.length - 4} more` : ''}
          </Mu>
        </div>
      </Modal>
    </div>
  );
}

function NowCell({
  label, live, time, left, name, color, meta, pct, last, className,
}: {
  label: string;
  live?: boolean;
  time: string;
  left?: string;
  name: string;
  color: string | null;
  meta: string;
  pct?: number;
  last?: boolean;
  className?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  useDynamicStyle(barRef, { width: `${pct ?? 0}%` });
  return (
    <div
      className={cn(
        '@container min-w-0 px-5 py-2 sm:px-[22px]',
        // Stacked at grid-cols-1 the divider runs along the bottom; column rule returns at sm.
        !last && 'border-b border-separator-strong sm:border-r sm:border-b-0',
        className,
      )}
    >
      <div className="mb-1 flex flex-wrap items-center gap-x-2">
        {live && <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-[var(--accent)]" />}
        <span className={cn('eyebrow flex-none', live ? 'text-vermilion' : 'text-muted')}>{label}</span>
        {left && <Mu className="ml-auto flex-none text-[8.5px] whitespace-nowrap @max-[18rem]:hidden">{left}</Mu>}
        <span
          className={cn(
            'flex-none font-mono text-[11px] font-bold tracking-[0.06em] whitespace-nowrap text-ink',
            left ? '@max-[18rem]:ml-auto' : 'ml-auto',
          )}
        >
          {time}
        </span>
      </div>
      <div className="flex items-baseline gap-2">
        <ColorChip color={color} className="size-[11px] self-center" />
        <span title={name} className="-mb-[0.16em] max-w-[calc(100%-19px)] min-w-0 flex-none overflow-hidden pb-[0.16em] font-display text-[17px] leading-none font-semibold text-ellipsis whitespace-nowrap text-ink">
          {name}
        </span>
        <Mu className="min-w-0 truncate text-[8.5px]">{meta}</Mu>
      </div>
      {pct != null ? (
        <div className="mt-1.5 flex h-[3px] gap-0.5">
          <div ref={barRef} className="bg-ink" />
          <div className="flex-1 bg-[color-mix(in_oklab,var(--ink)_16%,transparent)]" />
        </div>
      ) : (
        <div className="mt-1.5 h-[3px] bg-[var(--ink-soft)]" />
      )}
    </div>
  );
}
