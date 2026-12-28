/* Library Observatory app shell: top bar plus filter rail, constellation and
   stats/dossier/selection, on the admin query bridge (lib/observatory.ts).
   The whole view (filters, colour, search, inspected track, camera) lives in
   the URL (url-state.ts), so a link opens the same view. */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { Lasso, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, RefreshCw } from 'lucide-react';
import { useAdminMutation, useAdminQuery, type AdminFetch } from '../../lib/admin-query';
import {
  BULK_READ_TIMEOUT_MS,
  BULK_REFRESH_MS,
  LIVE_POLL_MS,
  SOUND_SEARCH_TIMEOUT_MS,
  fetchLive,
  fetchObservatory,
  fetchProjection,
  fetchSoundSearch,
  fetchTrackDetail,
  actionError,
  observatoryKeys,
  type LiveState,
} from '../../lib/observatory';
import { StatsView, Dossier, SelectionPanel, type NeighbourMode, type NeighbourRow, type StatKind } from './panels';
import { DossierCover, DossierToolbar, SelectionActions } from './ObservatoryControls';
import { fetchTrackPeaks, libraryKeys } from '../admin/library/queries';
import Tooltip, { type TipState } from './Tooltip';
import type { LiveMarks, View } from './ConstellationGalaxy';
import { EMPTY_URL_STATE, parseObsUrl, writeObsUrl, type ObsUrlState } from './url-state';
import {
  buildMockLibrary,
  decadeOf,
  genreText,
  matchesObservatoryTrack,
  nearest,
  sourceStyle,
  tally,
  type ColorBy,
  type LibraryData,
  type MapProjectionStatus,
  type ObsFlag,
  type ObsTrack,
  type TrackDetail,
} from './data';

// three.js + the bloom pipeline are client-only and heavy, so the galaxy is
// split out and never server-rendered.
const loadGalaxy = () => import('./ConstellationGalaxy');
const ConstellationGalaxy = dynamic(loadGalaxy, {
  ssr: false,
  loading: () => (
    <div className="cmap cmap-galaxy" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span className="t-caption ad-muted">warming the telescope…</span>
    </div>
  ),
});

// Inline so it follows the theme via currentColor — an <img> SVG can't read
// the page's light/dark tokens.
function DiscMark() {
  const cx = 48;
  const cy = 48;
  const R = 47;
  const N = 20;
  const span = (360 / N) * 0.5; // half-gap wedges → classic sunburst
  const spokes: string[] = [];
  for (let i = 0; i < N; i++) {
    const a0 = ((-90 + i * (360 / N)) * Math.PI) / 180;
    const a1 = a0 + (span * Math.PI) / 180;
    const x0 = cx + R * Math.cos(a0);
    const y0 = cy + R * Math.sin(a0);
    const x1 = cx + R * Math.cos(a1);
    const y1 = cy + R * Math.sin(a1);
    spokes.push(`M${cx} ${cy} L${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`);
  }
  return (
    <svg viewBox="0 0 96 96" className="obs-disc" style={{ color: 'var(--ink)' }} aria-hidden="true">
      <circle cx={cx} cy={cy} r={R} fill="none" stroke="currentColor" strokeWidth="1" />
      {spokes.map((d, i) => (
        <path key={i} d={d} fill="currentColor" />
      ))}
      <circle cx={cx} cy={cy} r={16.32} fill="#d94b2a" stroke="var(--bg)" strokeWidth="1" />
    </svg>
  );
}

function Toggle({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button className={'flt-tog' + (on ? ' on' : '')} onClick={onClick} aria-pressed={on} title={title}>
      {children}
    </button>
  );
}

function Chip({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button className={'flt-chip' + (on ? ' on' : '')} onClick={onClick} aria-pressed={on} title={title}>
      {children}
    </button>
  );
}

// Node-cap ladder for MAP SIZE, clamped to the server's hardMax.
const MAX_LADDER = [2000, 4000, 8000, 10000, 16000, 25000, 50000, 100000, 200000, 500000];
// Display fallback only; the real default is the server's OBSERVATORY_MAX,
// adopted from the response when nothing is stored (we then omit ?max=).
const DEFAULT_MAX = 25000;
const MAX_STORAGE_KEY = 'subwave_obs_max';
// Folded side panels and the live layer, remembered per browser like MAP
// SIZE. Unreadable storage leaves them on.
const RAIL_STORAGE_KEY = 'subwave_obs_rail';
const SIDE_STORAGE_KEY = 'subwave_obs_side';
const LIVE_STORAGE_KEY = 'subwave_obs_live';
const NEIGHBOUR_STORAGE_KEY = 'subwave_obs_neighbours';

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

function saveFlag(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* ignore quota/availability */
  }
}

const COLOR_MODES: Array<[ColorBy, string, boolean]> = [
  // [mode, label, needs the station's history]
  ['energy', 'ENERGY', false],
  ['confidence', 'CONF', false],
  ['source', 'SOURCE', false],
  ['analysis', 'ANALYSIS', false],
  ['loudness', 'LOUDNESS', false],
  ['pace', 'PACE', false],
  ['vocal', 'VOICE', false],
  ['era', 'ERA', true],
  ['plays', 'PLAYS', true],
  ['aired', 'LAST AIRED', true],
];

const FLAG_LABEL: Record<ObsFlag, string> = {
  'never-aired': 'never aired',
  aired: 'aired',
  liked: 'liked',
  explicit: 'explicit',
  clean: 'clean',
  vocal: 'vocal',
  instrumental: 'instrumental',
};

// A real library can carry hundreds of genres, which would wall off the rail.
const GENRE_CHIP_CAP = 24;
const MOOD_CHIP_CAP = 12;

// Mirrors MIN_VECTORS in the controller's map-projection.ts.
const PROJECTION_MIN_VECTORS = 50;

// How many of the latest airings the trail draws.
const TRAIL_LEN = 12;

function toggled<T>(set: Set<T>, v: T): Set<T> {
  const n = new Set(set);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}

function liveMarks(live: LiveState | undefined, byId: Map<string, ObsTrack>): LiveMarks | null {
  if (!live) return null;
  const onAir = live.onAir ? (byId.get(live.onAir.id) ?? null) : null;
  const upcoming = live.upcoming.map((u) => byId.get(u.id)).filter((t): t is ObsTrack => !!t);
  // Newest first from the controller; the trail is drawn oldest to newest.
  const trail = live.recent
    .slice(0, TRAIL_LEN)
    .map((r) => byId.get(r.id))
    .filter((t): t is ObsTrack => !!t)
    .reverse();
  return { onAir, upcoming, trail };
}

function neighbourRows(detail: TrackDetail | undefined, mode: NeighbourMode, byId: Map<string, ObsTrack>): NeighbourRow[] {
  if (!detail) return [];
  const node = (id: string) => byId.get(id) ?? null;
  const ev = (id: string) => byId.get(id)?.energyVal ?? null;
  const bk = (bpm: number | null, key: string | null) => `${bpm != null ? Math.round(bpm) : '—'} · ${key ?? '—'}`;
  if (mode === 'mix') {
    return (detail.mixesInto ?? []).map((m) => ({
      id: m.id,
      title: m.title,
      artist: m.artist,
      meta: `${bk(m.bpm, m.musicalKey)} · ${'●'.repeat(m.fit)}${'○'.repeat(5 - m.fit)}`,
      energyVal: ev(m.id),
      node: node(m.id),
    }));
  }
  const list = mode === 'sound' ? (detail.soundsLike ?? []) : (detail.mixNext ?? []);
  return list.map((n) => ({
    id: n.id,
    title: n.title,
    artist: n.artist,
    meta: n.similarity != null ? `${bk(n.bpm, n.musicalKey)} · ${Math.round(n.similarity * 100)}%` : bk(n.bpm, n.musicalKey),
    energyVal: ev(n.id),
    node: node(n.id),
  }));
}

export default function ObservatoryApp({ adminFetch }: { adminFetch: AdminFetch }) {
  const qc = useQueryClient();
  // The view a link opened on, read once: the URL-sync effect rewrites it.
  const initial = useRef<ObsUrlState>(
    typeof window === 'undefined' ? EMPTY_URL_STATE : parseObsUrl(window.location.search),
  );
  const init = initial.current;

  // Read once from localStorage; null means "follow the server default", and
  // the read then omits ?max=.
  const [maxNodes, setMaxNodes] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    const stored = Number(window.localStorage.getItem(MAX_STORAGE_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : null;
  });

  const libQ = useAdminQuery<LibraryData>({
    key: observatoryKeys.library(maxNodes),
    adminFetch,
    request: (f, signal) =>
      fetchObservatory(f, maxNodes, signal, qc.getQueryData<LibraryData>(observatoryKeys.library(maxNodes))),
    structuralSharing: false,
    timeoutMs: BULK_READ_TIMEOUT_MS,
    staleTime: 60_000,
    refetchInterval: BULK_REFRESH_MS,
    // A new MAP SIZE keeps the old sky up until the new one lands.
    placeholderData: keepPreviousData,
  });
  // On a failed first load, the sample sky; on a failed refresh, the last good map.
  const mockLib = useMemo(() => buildMockLibrary(), []);
  const lib: LibraryData | null = libQ.data ?? (libQ.isError ? mockLib : null);
  const loading = libQ.isFetching;
  const error = libQ.error ? actionError(libQ.error) : null;
  const reload = useCallback(() => void libQ.refetch(), [libQ]);

  // Fetched beside the map, not once it lands: the galaxy only mounts with a
  // library to draw. A failure is the mount's to report.
  useEffect(() => void loadGalaxy().catch(() => {}), []);

  const [q, setQ] = useState(init.q);
  // `matched` scans every node, so debounce a burst of keys into one scan.
  const [qDebounced, setQDebounced] = useState(init.q);
  useEffect(() => {
    if (q === '') {
      setQDebounced(''); // clearing (incl. RESET DIAL) applies instantly
      return;
    }
    const id = setTimeout(() => setQDebounced(q), 150);
    return () => clearTimeout(id);
  }, [q]);
  const [searchMode, setSearchMode] = useState<'title' | 'sound'>(init.sound ? 'sound' : 'title');
  const [sound, setSound] = useState(init.sound);
  const [soundDraft, setSoundDraft] = useState(init.sound);

  const [colorBy, setColorBy] = useState<ColorBy>(init.color);
  const [energy, setEnergy] = useState<Set<string>>(() => new Set(init.energy));
  const [moods, setMoods] = useState<Set<string>>(() => new Set(init.moods));
  const [genres, setGenres] = useState<Set<string>>(() => new Set(init.genres));
  const [sources, setSources] = useState<Set<string>>(() => new Set(init.sources));
  const [keys, setKeys] = useState<Set<string>>(() => new Set(init.keys));
  const [decades, setDecades] = useState<Set<number>>(() => new Set(init.decades));
  const [flags, setFlags] = useState<Set<ObsFlag>>(() => new Set(init.flags));
  const [analysedOnly, setAnalysedOnly] = useState(init.analysed);
  const [genresExpanded, setGenresExpanded] = useState(false);
  const [moodsExpanded, setMoodsExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(init.track);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [lassoMode, setLassoMode] = useState(false);
  const [tip, setTip] = useState<TipState | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [view, setView] = useState<View | null>(init.view);
  const [railOpen, setRailOpen] = useState(() => typeof window === 'undefined' || readFlag(RAIL_STORAGE_KEY));
  const [sideOpen, setSideOpen] = useState(() => typeof window === 'undefined' || readFlag(SIDE_STORAGE_KEY));
  const [showLive, setShowLive] = useState(() => typeof window === 'undefined' || readFlag(LIVE_STORAGE_KEY));
  const [nbMode, setNbMode] = useState<NeighbourMode>(() => {
    if (typeof window === 'undefined') return 'sound';
    try {
      const v = window.localStorage.getItem(NEIGHBOUR_STORAGE_KEY);
      return v === 'text' || v === 'mix' ? v : 'sound';
    } catch {
      return 'sound';
    }
  });
  useEffect(() => saveFlag(RAIL_STORAGE_KEY, railOpen), [railOpen]);
  useEffect(() => saveFlag(SIDE_STORAGE_KEY, sideOpen), [sideOpen]);
  useEffect(() => saveFlag(LIVE_STORAGE_KEY, showLive), [showLive]);
  useEffect(() => {
    try {
      window.localStorage.setItem(NEIGHBOUR_STORAGE_KEY, nbMode);
    } catch {
      /* ignore */
    }
  }, [nbMode]);
  const toggleRail = useCallback(() => setRailOpen((o) => !o), []);
  const toggleSide = useCallback(() => setSideOpen((o) => !o), []);

  const real = !!lib && !lib.mock;
  const byId = useMemo(() => new Map((lib?.tracks || []).map((t) => [t.id, t])), [lib]);
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;

  // Bumped by search picks, neighbour picks and deep links, never by plain map
  // clicks — the node is already under the cursor there.
  const focusNonce = useRef(0);
  const [focusOn, setFocusOn] = useState<{ t: ObsTrack; n: number } | null>(null);
  const jumpTo = useCallback((t: ObsTrack) => {
    setSelectedId(t.id);
    focusNonce.current += 1;
    setFocusOn({ t, n: focusNonce.current });
  }, []);

  const setMax = (n: number) => {
    setMaxNodes(n);
    try {
      window.localStorage.setItem(MAX_STORAGE_KEY, String(n));
    } catch {
      /* ignore quota/availability */
    }
  };

  const detailQ = useAdminQuery<TrackDetail>({
    key: observatoryKeys.track(selectedId ?? ''),
    adminFetch,
    enabled: real && !!selectedId,
    staleTime: 60_000,
    request: (f, signal) => fetchTrackDetail(f, selectedId!, signal),
  });
  const detail = selectedId && detailQ.data?.track.id === selectedId ? detailQ.data : undefined;
  // The score's waveform: the stored loudness curve, under the key the
  // Library's preview bar caches it by, so both read one copy.
  const peaksQ = useAdminQuery<number[] | null>({
    key: libraryKeys.peaks(selectedId ?? ''),
    adminFetch,
    enabled: real && !!selectedId,
    staleTime: Infinity,
    request: (f, signal) => fetchTrackPeaks(f, selectedId!, signal),
  });

  const liveQ = useAdminQuery<LiveState>({
    key: observatoryKeys.live(),
    adminFetch,
    enabled: real && showLive,
    staleTime: 0,
    refetchInterval: LIVE_POLL_MS,
    request: (f, signal) => fetchLive(f, signal),
  });
  const live = useMemo(() => (showLive && real ? liveMarks(liveQ.data, byId) : null), [showLive, real, liveQ.data, byId]);

  const soundQ = useAdminQuery({
    key: observatoryKeys.soundSearch(sound),
    adminFetch,
    enabled: real && !!sound,
    staleTime: 5 * 60_000,
    timeoutMs: SOUND_SEARCH_TIMEOUT_MS,
    request: (f, signal) => fetchSoundSearch(f, sound, signal),
  });
  const soundHits = useMemo(() => (sound && soundQ.data ? new Set(soundQ.data.map((h) => h.id)) : null), [sound, soundQ.data]);
  const soundOnMap = useMemo(() => (soundHits ? [...soundHits].filter((id) => byId.has(id)).length : 0), [soundHits, byId]);

  const moodOptions = useMemo(() => (lib ? tally(lib.tracks, (t) => t.moods).map((m) => m[0]) : []), [lib]);
  const visibleMoods = useMemo(() => {
    if (moodsExpanded || moodOptions.length <= MOOD_CHIP_CAP) return moodOptions;
    const top = moodOptions.slice(0, MOOD_CHIP_CAP);
    for (const m of moods) if (!top.includes(m) && moodOptions.includes(m)) top.push(m);
    return top;
  }, [moodOptions, moodsExpanded, moods]);
  const genreOptions = useMemo(() => (lib ? lib.genres.filter((g) => g !== '—') : []), [lib]);
  const sourceOptions = useMemo(() => (lib ? Object.keys(lib.stats.bySource || {}) : []), [lib]);
  const decadeOptions = useMemo(() => {
    if (!lib) return [];
    const s = new Set<number>();
    for (const t of lib.tracks) {
      const d = decadeOf(t);
      if (d != null) s.add(d);
    }
    return [...s].sort((a, b) => a - b);
  }, [lib]);
  const hasExplicitTags = useMemo(() => !!lib?.tracks.some((t) => t.explicit != null), [lib]);

  // Top-N by population (lib.genres is pre-sorted), plus any selected genre
  // that would otherwise be hidden.
  const visibleGenres = useMemo(() => {
    if (genresExpanded || genreOptions.length <= GENRE_CHIP_CAP) return genreOptions;
    const top = genreOptions.slice(0, GENRE_CHIP_CAP);
    const topSet = new Set(top);
    for (const g of genres) if (!topSet.has(g) && genreOptions.includes(g)) top.push(g);
    return top;
  }, [genreOptions, genresExpanded, genres]);

  const matched = useMemo(() => {
    if (!lib) return [];
    return lib.tracks.filter((track) =>
      matchesObservatoryTrack(track, {
        query: qDebounced,
        energy,
        moods,
        genres,
        sources,
        analysedOnly,
        keys,
        decades,
        flags,
        hits: soundHits,
      }),
    );
  }, [lib, qDebounced, energy, moods, genres, sources, analysedOnly, keys, decades, flags, soundHits]);

  const matchSet = useMemo(() => new Set(matched.map((t) => t.idx)), [matched]);
  const markedTracks = useMemo(
    () => [...marked].map((id) => byId.get(id)).filter((t): t is ObsTrack => !!t),
    [marked, byId],
  );
  const markedIdx = useMemo(() => new Set(markedTracks.map((t) => t.idx)), [markedTracks]);

  // Title matches first, then any other field; one O(n) pass with an early exit.
  const searchHits = useMemo(() => {
    const qq = qDebounced.trim().toLowerCase();
    if (!qq || searchMode !== 'title') return [];
    const primary: ObsTrack[] = [];
    const secondary: ObsTrack[] = [];
    for (const t of matched) {
      if ((t.title || '').toLowerCase().includes(qq)) {
        primary.push(t);
        if (primary.length >= 8) break;
      } else if (secondary.length < 8) {
        secondary.push(t);
      }
    }
    return primary.concat(secondary).slice(0, 8);
  }, [matched, qDebounced, searchMode]);

  // The neighbour list the operator chose, and the stars it wires to. Until the
  // dossier lands (or with no vector), the nearest stars on the map stand in.
  const rows = useMemo(() => neighbourRows(detail, nbMode, byId), [detail, nbMode, byId]);
  const mixNodes = useMemo(() => {
    if (!selected || !lib) return [];
    const onMap = rows.map((r) => r.node).filter((t): t is ObsTrack => !!t);
    if (onMap.length || detail) return onMap;
    const pool = matched.filter((t) => t.idx !== selected.idx);
    return nearest(selected, pool.length >= 6 ? pool : lib.tracks, 6);
  }, [selected, lib, rows, detail, matched]);

  const onReset = () => {
    setQ('');
    setSound('');
    setSoundDraft('');
    setEnergy(new Set());
    setMoods(new Set());
    setGenres(new Set());
    setSources(new Set());
    setKeys(new Set());
    setDecades(new Set());
    setFlags(new Set());
    setAnalysedOnly(false);
    setMarked(new Set());
  };
  const filterCount =
    energy.size + moods.size + genres.size + sources.size + keys.size + decades.size + flags.size + (analysedOnly ? 1 : 0) + (qDebounced ? 1 : 0) + (sound ? 1 : 0);

  const onStatToggle = useCallback((kind: StatKind, value: string) => {
    if (kind === 'energy') setEnergy((s) => toggled(s, value));
    else if (kind === 'mood') setMoods((s) => toggled(s, value));
    else if (kind === 'genre') setGenres((s) => toggled(s, value));
    else if (kind === 'key') setKeys((s) => toggled(s, value));
    else if (kind === 'decade') setDecades((s) => toggled(s, Number(value)));
    else if (kind === 'flag') setFlags((s) => toggled(s, value as ObsFlag));
  }, []);

  // A shared link's track: fly to it once the map lands, unless the link also
  // names a camera, which it opens on instead.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (!real || deepLinked.current) return;
    deepLinked.current = true;
    const id = init.track;
    if (!id || init.view) return;
    const t = byId.get(id);
    if (t) jumpTo(t);
  }, [real, byId, jumpTo, init]);

  // replaceState, so no navigation and no history spam.
  useEffect(() => {
    if (typeof window === 'undefined' || !lib || lib.mock) return;
    const qs = writeObsUrl(
      {
        q: qDebounced,
        sound,
        color: colorBy,
        energy: [...energy],
        moods: [...moods],
        genres: [...genres],
        sources: [...sources],
        keys: [...keys],
        decades: [...decades],
        flags: [...flags],
        analysed: analysedOnly,
        track: selected?.id ?? null,
        view,
      },
      window.location.search,
    );
    const next = window.location.pathname + (qs ? `?${qs}` : '');
    if (next !== window.location.pathname + window.location.search) {
      window.history.replaceState(null, '', next);
    }
  }, [lib, qDebounced, sound, colorBy, energy, moods, genres, sources, keys, decades, flags, analysedOnly, selected, view]);

  // Escape backs out one layer: dossier, then the lassoed set, then the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (selectedId) setSelectedId(null);
      else if (marked.size) setMarked(new Set());
      else if (lassoMode) setLassoMode(false);
      else if (q) setQ('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, marked, lassoMode, q]);

  // [ and ] fold the rail and the side panel, L arms the lasso, except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === '[') toggleRail();
      else if (e.key === ']') toggleSide();
      else if (e.key === 'l' || e.key === 'L') setLassoMode((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleRail, toggleSide]);

  // The sound-map job: the status rides in with the bulk load, and the light
  // endpoint is polled only while a run is live. A finished run reloads the
  // map for the new coordinates.
  const bulkRunning = !!lib?.mapProjection?.running;
  const projPoll = useAdminQuery<MapProjectionStatus>({
    key: observatoryKeys.projection(),
    adminFetch,
    enabled: real,
    staleTime: 0,
    refetchInterval: (query) => ((query.state.data ? query.state.data.running : bulkRunning) ? 5000 : false),
    request: (f, signal) => fetchProjection(f, signal),
  });
  const proj: MapProjectionStatus | null =
    projPoll.data && projPoll.dataUpdatedAt > libQ.dataUpdatedAt ? projPoll.data : (lib?.mapProjection ?? null);
  const wasRunning = useRef(false);
  useEffect(() => {
    const running = !!proj?.running;
    if (wasRunning.current && !running) void qc.invalidateQueries({ queryKey: ['observatory', 'library'] });
    wasRunning.current = running;
  }, [proj?.running, qc]);
  const startProjection = useAdminMutation<{ status?: MapProjectionStatus }, void>({
    adminFetch,
    request: async (_v, f) => {
      const res = await f('/library/observatory/project', { method: 'POST' });
      return (await res.json().catch(() => ({}))) as { status?: MapProjectionStatus };
    },
    onDone: (body, _v, client) => {
      if (body?.status) client.setQueryData(observatoryKeys.projection(), body.status);
    },
  });

  // Stable identities, or the galaxy's attribute-refresh effects re-run on hover.
  const onHover = useCallback((t: ObsTrack | null, e?: React.MouseEvent) => {
    if (!t || !e) {
      setTip(null);
      return;
    }
    setTip({ track: t, x: e.clientX, y: e.clientY });
  }, []);
  const onSelect = useCallback((t: ObsTrack | null) => setSelectedId(t?.id ?? null), []);
  const onLasso = useCallback(
    (idx: number[], additive: boolean) => {
      if (!lib) return;
      const ids = idx.map((i) => lib.tracks[i]?.id).filter((x): x is string => !!x);
      setMarked((cur) => (additive ? new Set([...cur, ...ids]) : new Set(ids)));
      if (ids.length) {
        setSelectedId(null);
        setSideOpen(true);
      }
    },
    [lib],
  );
  const onViewChange = useCallback((v: View) => setView(v), []);

  const total = lib?.tracks.length ?? 0;

  // The ladder up to the server's hardMax, plus the current value.
  const hardMax = lib?.hardMax ?? 50000;
  const effectiveMax = maxNodes ?? lib?.max ?? DEFAULT_MAX;
  const maxOptions = Array.from(new Set([...MAX_LADDER.filter((n) => n <= hardMax), effectiveMax])).sort(
    (a, b) => a - b,
  );

  const projLastLine = proj?.lastLog?.length ? proj.lastLog[proj.lastLog.length - 1] : null;
  const onAir = liveQ.data?.onAir ?? null;
  const onAirNode = onAir ? (byId.get(onAir.id) ?? null) : null;
  const hasHistory = !!lib?.hasHistory;
  const placedBy = lib?.soundMap ? 'placed by how it sounds' : 'placed by genre, until the sound map is projected';
  const sideLabel = selected
    ? `DOSSIER · ${selected.title || 'Untitled'}`
    : markedTracks.length
      ? `SELECTION · ${markedTracks.length}`
      : 'LIBRARY STATS';

  return (
    <div className="observatory-root admin-booth">
      <header className="obs-top admin-booth-bar">
        <div className="obs-top-l">
          <button
            className="obs-fold"
            onClick={toggleRail}
            aria-expanded={railOpen}
            aria-controls="obs-rail"
            aria-label={railOpen ? 'hide filters' : 'show filters'}
            title={(railOpen ? 'Hide filters' : 'Show filters') + ' ([)'}
          >
            {railOpen ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
          </button>
          <Link href="/admin/library" className="obs-back">
            ← ADMIN
          </Link>
          <DiscMark />
          <span className="obs-wordmark">
            SUB<span className="acc">/</span>WAVE
          </span>
          <span className="obs-vsep" />
          <span className="obs-crumb">LIBRARY OBSERVATORY</span>
        </div>
        <div className="obs-top-r">
          {real && (
            <button
              className={'obs-live' + (showLive ? ' on' : '')}
              onClick={() => setShowLive((v) => !v)}
              aria-pressed={showLive}
              title={showLive ? 'Hide the station on the map' : 'Show what is on air, queued and just played'}
            >
              <span className={showLive && !liveQ.isError ? 'obs-live-dot' : 'obs-live-dot off'} />
              LIVE
            </button>
          )}
          <span className="obs-vsep" />
          {lib?.mock ? (
            <span className="obs-stat t-nums">{total} TRACKS</span>
          ) : (
            <label className="obs-top-max">
              <span className="obs-stat">MAP SIZE</span>
              <select
                className="obs-maxsel"
                value={effectiveMax}
                onChange={(e) => setMax(Number(e.target.value))}
                aria-label="maximum nodes on the map"
              >
                {maxOptions.map((n) => (
                  <option key={n} value={n}>
                    {n.toLocaleString()} nodes
                  </option>
                ))}
              </select>
            </label>
          )}
          {real && (
            <button
              className="obs-fold obs-refresh"
              onClick={reload}
              disabled={loading}
              aria-label="reload the map"
              title={
                libQ.dataUpdatedAt
                  ? `Loaded ${new Date(libQ.dataUpdatedAt).toLocaleTimeString()}; refreshes itself every few minutes`
                  : 'Reload the map'
              }
            >
              <RefreshCw aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            </button>
          )}
          {lib?.mock && (
            <>
              <span className="obs-vsep" />
              <span className="obs-stat" style={{ color: 'var(--accent)' }}>
                SAMPLE DATA
              </span>
            </>
          )}
          {lib?.truncated && (
            <>
              <span className="obs-vsep" />
              <span className="obs-stat">
                {lib.sampled ? 'SAMPLED' : 'CAPPED'} · {total.toLocaleString()} / {lib.stats.total.toLocaleString()}
              </span>
            </>
          )}
          <span className="obs-vsep" />
          <button className="obs-top-reset" onClick={onReset} disabled={!filterCount && !marked.size}>
            RESET DIAL{filterCount ? ` · ${filterCount}` : ''}
          </button>
          <button
            className="obs-fold"
            onClick={toggleSide}
            aria-expanded={sideOpen}
            aria-controls="obs-side"
            aria-label={sideOpen ? 'hide the side panel' : 'show the side panel'}
            title={(sideOpen ? 'Hide' : 'Show') + ' the side panel (])'}
          >
            {sideOpen ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
          </button>
        </div>
      </header>

      {error && (
        <div className="obs-error" role="alert">
          <span>
            COULDN&apos;T LOAD THE LIBRARY ({error})
            {libQ.data ? ' — SHOWING THE LAST GOOD MAP' : ' — SHOWING SAMPLE DATA'}
          </span>
          <button onClick={reload} disabled={loading}>
            {loading ? 'RETRYING…' : 'RETRY'}
          </button>
        </div>
      )}

      <div className={'obs-main' + (railOpen ? '' : ' rail-shut') + (sideOpen ? '' : ' side-shut')}>
        <aside id="obs-rail" className="obs-rail">
          {/* Folded, the panel is this spine; open, it is hidden (globals.css). */}
          <button className="obs-spine" onClick={toggleRail} aria-label="show filters">
            <PanelLeftOpen aria-hidden="true" />
            <span className="obs-spine-label">
              FILTERS{matched.length !== total ? ` · ${matched.length.toLocaleString()} / ${total.toLocaleString()}` : ''}
            </span>
          </button>
          <div className="rail-search-wrap">
            {real && (
              <div className="flt-grid2 rail-search-mode" role="radiogroup" aria-label="search by">
                <Toggle on={searchMode === 'title'} onClick={() => setSearchMode('title')} title="Match titles, artists, albums, scenes and moods">
                  BY NAME
                </Toggle>
                <Toggle on={searchMode === 'sound'} onClick={() => setSearchMode('sound')} title="Describe a sound; the analyzer finds what matches it">
                  BY SOUND
                </Toggle>
              </div>
            )}
            {searchMode === 'title' ? (
              <div className="rail-search">
                <span className="rail-search-ico">♪</span>
                <input
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    setSearchOpen(true); // typing reopens after a pick closed it
                  }}
                  onFocus={() => setSearchOpen(true)}
                  onBlur={() => setSearchOpen(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchHits.length) {
                      jumpTo(searchHits[0]!);
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  placeholder="scanning the dial…"
                  aria-label="search the library by name"
                />
              </div>
            ) : (
              <form
                className="rail-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSound(soundDraft.trim());
                }}
              >
                <span className="rail-search-ico">≈</span>
                <input
                  value={soundDraft}
                  onChange={(e) => setSoundDraft(e.target.value)}
                  placeholder="rainy piano, warm tape hiss…"
                  aria-label="search the library by sound"
                />
              </form>
            )}
            {searchMode === 'title' && searchOpen && searchHits.length > 0 && (
              <div className="rail-search-results" role="listbox">
                {searchHits.map((t) => (
                  <button
                    key={t.idx}
                    className="rail-search-hit"
                    role="option"
                    aria-selected={selected?.idx === t.idx}
                    // mousedown, not click — it must beat the input's blur
                    onMouseDown={(e) => {
                      e.preventDefault();
                      jumpTo(t);
                      setSearchOpen(false);
                    }}
                  >
                    <span className="hit-title">{t.title || 'Untitled'}</span>
                    <span className="hit-artist">
                      {t.artist || 'Unknown'}
                      {genreText(t) ? ` · ${genreText(t)}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {sound && (
              <div className="rail-sound t-caption" role="status">
                {soundQ.isFetching ? (
                  <span className="ad-muted">LISTENING FOR “{sound}”…</span>
                ) : soundQ.isError ? (
                  <span className="rail-proj-error">{actionError(soundQ.error)}</span>
                ) : (
                  <span>
                    <span className="acc t-nums">{soundOnMap}</span>
                    <span className="ad-muted">
                      {' '}
                      MATCHES ON THE MAP{soundHits && soundOnMap < soundHits.size ? ` (${soundHits.size - soundOnMap} off it)` : ''}
                    </span>
                  </span>
                )}
                <button
                  className="rail-x"
                  onClick={() => {
                    setSound('');
                    setSoundDraft('');
                  }}
                  aria-label="clear the sound search"
                >
                  ×
                </button>
              </div>
            )}
          </div>

          <div className="rail-sec">
            <div className="rail-label">COLOUR BY</div>
            <div className="flt-grid2">
              {COLOR_MODES.filter(([, , needs]) => !needs || hasHistory).map(([k, l]) => (
                <Toggle key={k} on={colorBy === k} onClick={() => setColorBy(k)}>
                  {l}
                </Toggle>
              ))}
            </div>
          </div>

          <div className="rail-sec">
            <div className="rail-label">ENERGY</div>
            <div className="flt-grid3">
              {['low', 'medium', 'high'].map((e) => (
                <Toggle key={e} on={energy.has(e)} onClick={() => setEnergy((s) => toggled(s, e))}>
                  {e === 'medium' ? 'MED' : e.toUpperCase()}
                </Toggle>
              ))}
            </div>
          </div>

          {hasHistory && (
            <div className="rail-sec">
              <div className="rail-label">AIRPLAY</div>
              <div className="flt-chips">
                {(['never-aired', 'aired', 'liked'] as ObsFlag[]).map((f) => (
                  <Chip key={f} on={flags.has(f)} onClick={() => setFlags((s) => toggled(s, f))}>
                    {FLAG_LABEL[f]}
                  </Chip>
                ))}
              </div>
            </div>
          )}

          <div className="rail-sec">
            <div className="rail-label">CATALOGUE</div>
            <div className="flt-chips">
              {((hasExplicitTags ? ['vocal', 'instrumental', 'explicit', 'clean'] : ['vocal', 'instrumental']) as ObsFlag[]).map((f) => (
                <Chip key={f} on={flags.has(f)} onClick={() => setFlags((s) => toggled(s, f))}>
                  {FLAG_LABEL[f]}
                </Chip>
              ))}
            </div>
          </div>

          {decadeOptions.length > 1 && (
            <div className="rail-sec">
              <div className="rail-label">ERA</div>
              <div className="flt-chips">
                {decadeOptions.map((d) => (
                  <Chip key={d} on={decades.has(d)} onClick={() => setDecades((s) => toggled(s, d))}>
                    {d}s
                  </Chip>
                ))}
              </div>
            </div>
          )}

          {keys.size > 0 && (
            <div className="rail-sec">
              <div className="rail-label">KEY</div>
              <div className="flt-chips">
                {[...keys].map((k) => (
                  <Chip key={k} on onClick={() => setKeys((s) => toggled(s, k))} title="Stop filtering by this key">
                    {k} ×
                  </Chip>
                ))}
              </div>
            </div>
          )}

          {genreOptions.length > 0 && (
            <div className="rail-sec">
              <div className="rail-label">SCENE</div>
              <div className="flt-chips">
                {visibleGenres.map((g) => (
                  <Chip key={g} on={genres.has(g)} onClick={() => setGenres((s) => toggled(s, g))}>
                    {g}
                  </Chip>
                ))}
                {genreOptions.length > GENRE_CHIP_CAP && (
                  <button className="flt-chip flt-chip-more" onClick={() => setGenresExpanded((v) => !v)}>
                    {genresExpanded ? '− less' : `+ ${genreOptions.length - GENRE_CHIP_CAP} more`}
                  </button>
                )}
              </div>
            </div>
          )}

          {moodOptions.length > 0 && (
            <div className="rail-sec">
              <div className="rail-label">MOOD</div>
              <div className="flt-chips">
                {visibleMoods.map((m) => (
                  <Chip key={m} on={moods.has(m)} onClick={() => setMoods((s) => toggled(s, m))}>
                    {m}
                  </Chip>
                ))}
                {moodOptions.length > MOOD_CHIP_CAP && (
                  <button className="flt-chip flt-chip-more" onClick={() => setMoodsExpanded((v) => !v)}>
                    {moodsExpanded ? '− less' : `+ ${moodOptions.length - MOOD_CHIP_CAP} more`}
                  </button>
                )}
              </div>
            </div>
          )}

          {sourceOptions.length > 0 && (
            <div className="rail-sec">
              <div className="rail-label">TAG SOURCE</div>
              <div className="flt-chips">
                {sourceOptions.map((s) => (
                  <Chip key={s} on={sources.has(s)} onClick={() => setSources((cur) => toggled(cur, s))}>
                    {sourceStyle(s).label.toLowerCase()}
                  </Chip>
                ))}
              </div>
              <button
                className={'flt-tog wide' + (analysedOnly ? ' on' : '')}
                onClick={() => setAnalysedOnly(!analysedOnly)}
                aria-pressed={analysedOnly}
                style={{ marginTop: 8 }}
              >
                ANALYSED ONLY
              </button>
            </div>
          )}

          <div className="rail-foot">
            <div className="rail-count">
              <span className="t-nums acc">{matched.length.toLocaleString()}</span>{' '}
              <span className="ad-muted">/ {total.toLocaleString()} IN VIEW</span>
            </div>
            {real &&
              proj &&
              (proj.running ? (
                <div className="rail-proj">
                  <span className="rail-proj-live t-caption">
                    <span className="obs-live-dot busy" /> PROJECTING SOUND MAP…
                  </span>
                  {projLastLine && <span className="ad-muted t-caption rail-proj-log">{projLastLine}</span>}
                </div>
              ) : proj.audioVectors >= PROJECTION_MIN_VECTORS ? (
                <div className="rail-proj">
                  {proj.stale && (
                    <span className="t-caption" style={{ color: 'var(--accent)' }}>
                      SOUND MAP OUT OF DATE
                    </span>
                  )}
                  {proj.lastError && (
                    <span className="t-caption rail-proj-error" role="status">
                      LAST RUN FAILED: {proj.lastError}
                      {proj.bootRetryHeld && (
                        <span className="ad-muted">
                          {' '}
                          · not retried on boot until the library or SUBWAVE_MAP_HEAP_MB changes
                        </span>
                      )}
                    </span>
                  )}
                  <button
                    className="flt-tog wide"
                    onClick={() => startProjection.mutate()}
                    disabled={startProjection.isPending}
                  >
                    {startProjection.isPending ? 'STARTING…' : proj.meta ? 'RE-PROJECT SOUND MAP' : 'PROJECT SOUND MAP'}
                  </button>
                </div>
              ) : null)}
          </div>
        </aside>

        <section className="obs-stage">
          <div className="stage-head">
            <div className="stage-head-l">
              <div className="t-eyebrow accent">THE SHAPE OF THE LIBRARY</div>
              <div className="stage-title">
                <span className="t-nums">{matched.length.toLocaleString()}</span>
                {matched.length !== total && <span className="ad-muted"> of {total.toLocaleString()}</span>} tracks, {placedBy}
              </div>
            </div>
            {real && showLive && onAir && (
              <button
                className="stage-onair"
                onClick={onAirNode ? () => jumpTo(onAirNode) : undefined}
                disabled={!onAirNode}
                title={onAirNode ? 'Fly to the track on air' : 'The track on air is not on this map'}
              >
                <span className="obs-live-dot" key={onAir.id} />
                <span className="stage-onair-t">
                  <span className="t-caption ad-muted">ON AIR</span>
                  <span className="stage-onair-title">
                    {onAir.title || 'Untitled'}
                    <span className="ad-muted"> — {onAir.artist || 'Unknown'}</span>
                  </span>
                </span>
                {liveQ.data && liveQ.data.upcoming.length > 0 && (
                  <span className="t-caption ad-muted stage-onair-next">+{liveQ.data.upcoming.length} QUEUED</span>
                )}
              </button>
            )}
            {real && (
              <button
                className={'stage-tool' + (lassoMode ? ' on' : '')}
                onClick={() => setLassoMode((v) => !v)}
                aria-pressed={lassoMode}
                title="Lasso a set of stars (L, or shift-drag; hold Alt to add to the set)"
              >
                <Lasso aria-hidden="true" /> LASSO
              </button>
            )}
          </div>
          {lib ? (
            <ConstellationGalaxy
              lib={lib}
              matchSet={matchSet}
              colorBy={colorBy}
              selected={selected}
              neighbours={mixNodes}
              hovered={tip ? tip.track : null}
              focus={focusOn}
              onHover={onHover}
              onSelect={onSelect}
              marked={markedIdx}
              live={live}
              lasso={lassoMode}
              onLasso={real ? onLasso : undefined}
              initialView={init.view}
              onViewChange={onViewChange}
            />
          ) : (
            <div className="cmap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span className="t-caption ad-muted">{loading ? 'mapping the library…' : error || 'no data'}</span>
            </div>
          )}
        </section>

        <aside id="obs-side" className="obs-side">
          <button className="obs-spine" onClick={toggleSide} aria-label="show the side panel">
            <PanelRightOpen aria-hidden="true" />
            <span className="obs-spine-label">{sideLabel}</span>
          </button>
          {lib &&
            (selected ? (
              <Dossier
                track={selected}
                detail={detail ?? null}
                loading={detailQ.isFetching && !detail}
                onClose={() => setSelectedId(null)}
                cover={real ? <DossierCover track={selected} /> : undefined}
                toolbar={real ? <DossierToolbar track={selected} detail={detail ?? null} adminFetch={adminFetch} /> : undefined}
                neighbours={rows}
                neighbourMode={nbMode}
                onNeighbourMode={setNbMode}
                onSelect={jumpTo}
                peaks={peaksQ.data ?? null}
                now={lib.toneScale.now}
              />
            ) : markedTracks.length ? (
              <SelectionPanel
                tracks={markedTracks}
                onClear={() => setMarked(new Set())}
                onSelect={jumpTo}
                actions={real ? <SelectionActions tracks={markedTracks} adminFetch={adminFetch} /> : undefined}
              />
            ) : (
              <StatsView
                stats={lib.stats}
                list={matched}
                filtered={matched.length !== lib.tracks.length}
                filters={{ energy, moods, genres, keys, decades, flags }}
                onToggle={onStatToggle}
                hasHistory={hasHistory}
                onSelect={jumpTo}
                now={lib.toneScale.now}
              />
            ))}
        </aside>
      </div>

      <Tooltip data={tip} />
    </div>
  );
}
