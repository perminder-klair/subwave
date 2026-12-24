'use client';


import { SHOW_ENERGY, type PlaylistStore } from '@/lib/schemas.generated';

export const API = (process.env.NEXT_PUBLIC_API_URL as string | undefined) || '/api';

// No mood list here: moods are operator-editable (/admin/moods), so the panel
// reads the live names off /settings (tts.moods). Energy IS fixed, and its one
// home is the show schema — read out of the mirror, never re-declared.
export const ENERGIES: readonly string[] = SHOW_ENERGY;
export type ArcShape = 'flat' | 'build' | 'peak-then-cool' | 'wind-down';
export const ARCS: { id: ArcShape; label: string; hint: string }[] = [
  { id: 'flat', label: 'Steady', hint: 'even energy throughout' },
  { id: 'build', label: 'Build', hint: 'calm → energetic' },
  { id: 'peak-then-cool', label: 'Peak', hint: 'rise, then cool down' },
  { id: 'wind-down', label: 'Wind down', hint: 'high → mellow' },
];
// Band domains. Anchors parked at the extremes mean "unbounded" on that end.
export const LEN_MAX = 600;                              // track length: 0 → 10:00, 15s notches
export const LEN_STEP = 15;
export const BPM_MIN = 60;                               // tempo: 60 → 200 bpm, 5 bpm notches
export const BPM_MAX = 200;
export const BPM_STEP = 5;
export const YEAR_MIN = 1950;                            // release year: 1950 → current year
export const YEAR_MAX = new Date().getFullYear();

// Theme-aware mixes, so dark mode keeps the same low/med/high contrast. Raw values
// feed SVG `fill` attributes; the class twins style HTML swatches.
export const EN_LOW = 'color-mix(in oklab, var(--ink) 22%, var(--bg))';
export const EN_MED = 'color-mix(in oklab, var(--ink) 80%, var(--bg))';
export const EN_HIGH = 'var(--accent)';
export const EN_LOW_BG = 'bg-[color-mix(in_oklab,var(--ink)_22%,var(--bg))]';
export const EN_MED_BG = 'bg-[color-mix(in_oklab,var(--ink)_80%,var(--bg))]';
export const EN_HIGH_BG = 'bg-[var(--accent)]';

export type View = 'result' | 'empty' | 'generating' | 'nomatch' | 'error';
export type Screen = 'crate' | 'editor';
export type GenMode = 'fresh' | 'regenerate' | 'more';

export interface DraftTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  year?: number | null;
  genre?: string | null;
  energy?: string | null;
  moods?: string[];
  instrumental?: boolean | null;
  bpm?: number | null;
  key?: string | null;
  // Set when the never-play list holds this track: it stays in the deck (the
  // saved playlist holds it too) but the station will not air it.
  blocked?: string | null;
  // A station playlist's track the music source does not serve now. It stays in
  // the deck so a save keeps its place.
  missing?: boolean;
}

// How one deck track mixes into the next: the station's own five-step fit
// (controller music/mix-fit.ts) and its words for the pair.
export interface Seam { fit: number; why: string }

export interface SyncRun { added: number; at: string }
export interface ShowRef { id: string; name: string }

export interface SeedChip { id: string; title: string; artist: string }
export interface PlaylistSummary {
  id: string;
  name: string;
  // Absent from an older controller, whose playlists are all the server's.
  source?: PlaylistStore;
  songCount: number;
  durationSec?: number;
  public?: boolean;
  comment?: string;
  changedAt?: string | null;
  synced?: boolean;
  lastSyncedAt?: string | null;
  lastAdded?: number | null;
  usedBy?: ShowRef[];
}

// Loose: the controller returns Subsonic-derived fields with varying key names
// across endpoints.
export interface RawTrackRow {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  durationSec?: number;
  year?: number | null;
  genre?: string | null;
  energy?: string | null;
  moods?: string[];
  instrumental?: boolean | null;
  bpm?: number | null;
  key?: string | null;
  blockedBy?: { kind?: string; name?: string | null; label?: string } | null;
  missing?: boolean;
}

export function rowToDraft(s: RawTrackRow): DraftTrack {
  return {
    id: s.id,
    title: s.title || '',
    artist: s.artist || '',
    album: s.album,
    durationSec: s.durationSec ?? s.duration ?? 0,
    year: s.year,
    genre: s.genre ?? null,
    energy: s.energy ?? null,
    moods: s.moods || [],
    instrumental: s.instrumental ?? null,
    bpm: typeof s.bpm === 'number' && s.bpm > 0 ? s.bpm : null,
    key: s.key ?? null,
    blocked: s.blockedBy ? (s.blockedBy.label || s.blockedBy.name || 'never-play list') : null,
    missing: s.missing === true,
  };
}

export function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return `${m}:${String(ss).padStart(2, '0')}`;
}
export function fmtRun(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
export function relTime(iso: string): string {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Seconds as a clock position in the set: 0:00, 12:40, 1:02:15. */
export function fmtAt(sec: number): string {
  return fmtDur(sec);
}
