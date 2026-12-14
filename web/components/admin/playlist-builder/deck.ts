// The deck's own operations, kept pure so they are tested without a browser
// (deck.test.ts): the edit history behind undo, the sorts, and what the deck
// says about itself.
//
// Every operation returns the SAME array when it changes nothing, which is what
// lets the history skip a no-op: an undo step that restores an identical deck
// reads as a broken button.

import type { DraftTrack, Seam } from './types';
import { fmtDur } from './types';

export interface DeckState {
  tracks: DraftTrack[];
  past: DraftTrack[][];
  future: DraftTrack[][];
}

export const EMPTY_DECK: DeckState = { tracks: [], past: [], future: [] };
const HISTORY_MAX = 50;

/** An edit: the deck before it becomes an undo step. A no-op changes nothing. */
export function commit(state: DeckState, next: DraftTrack[]): DeckState {
  if (next === state.tracks) return state;
  return { tracks: next, past: [...state.past, state.tracks].slice(-HISTORY_MAX), future: [] };
}

export function undo(state: DeckState): DeckState {
  const prev = state.past[state.past.length - 1];
  if (!prev) return state;
  return { tracks: prev, past: state.past.slice(0, -1), future: [state.tracks, ...state.future] };
}

export function redo(state: DeckState): DeckState {
  const [next, ...rest] = state.future;
  if (!next) return state;
  return { tracks: next, past: [...state.past, state.tracks], future: rest };
}

export function moveTrack(tracks: DraftTrack[], from: number, to: number): DraftTrack[] {
  if (from === to || from < 0 || to < 0 || from >= tracks.length || to >= tracks.length) return tracks;
  const next = [...tracks];
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row!);
  return next;
}

export function removeAt(tracks: DraftTrack[], indexes: Iterable<number>): DraftTrack[] {
  const drop = new Set(indexes);
  const next = tracks.filter((_, i) => !drop.has(i));
  return next.length === tracks.length ? tracks : next;
}

/** Keeps the first of each track id. */
export function dedupe(tracks: DraftTrack[]): DraftTrack[] {
  const seen = new Set<string>();
  const next = tracks.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  return next.length === tracks.length ? tracks : next;
}

export function duplicateIds(tracks: DraftTrack[]): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const t of tracks) { if (seen.has(t.id)) dup.add(t.id); seen.add(t.id); }
  return dup;
}

/** The deck in the order a flow read answered: positions into `tracks`. */
export function applyOrder(tracks: DraftTrack[], order: number[]): DraftTrack[] {
  if (order.length !== tracks.length) return tracks;
  const seen = new Set<number>();
  for (const i of order) {
    if (!Number.isInteger(i) || i < 0 || i >= tracks.length || seen.has(i)) return tracks;
    seen.add(i);
  }
  if (order.every((i, at) => i === at)) return tracks;
  return order.map(i => tracks[i]!);
}

export type DeckSort = 'bpm' | 'energy' | 'year' | 'artist' | 'duration' | 'shuffle';

const energyRank = (e?: string | null) => (e === 'low' ? 0 : e === 'high' ? 2 : e === 'medium' ? 1 : null);

/**
 * Sorts ascending and stably. A track missing the sorted value keeps its
 * relative order at the end: an unmeasured tempo is not a slow one.
 */
export function sortDeck(tracks: DraftTrack[], by: DeckSort, random: () => number = Math.random): DraftTrack[] {
  if (tracks.length < 2) return tracks;
  if (by === 'shuffle') {
    const next = [...tracks];
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [next[i], next[j]] = [next[j]!, next[i]!];
    }
    return next;
  }
  const value = (t: DraftTrack): number | string | null => {
    if (by === 'bpm') return typeof t.bpm === 'number' && t.bpm > 0 ? t.bpm : null;
    if (by === 'energy') return energyRank(t.energy);
    if (by === 'year') return typeof t.year === 'number' && t.year > 0 ? t.year : null;
    if (by === 'duration') return t.durationSec > 0 ? t.durationSec : null;
    return (t.artist || '').trim().toLowerCase() || null;
  };
  const keyed = tracks.map((t, i) => ({ t, i, v: value(t) }));
  keyed.sort((a, b) => {
    if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
    if (a.v < b.v) return -1;
    if (a.v > b.v) return 1;
    return a.i - b.i;
  });
  return keyed.every((k, at) => k.i === at) ? tracks : keyed.map(k => k.t);
}

/** What makes a deck the same deck: its name and its tracks in order. */
export function deckSignature(name: string, tracks: DraftTrack[]): string {
  return `${name.trim()}\n${tracks.map(t => t.id).join(',')}`;
}

/** Where each track starts in the set, in seconds. */
export function startTimes(tracks: DraftTrack[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const t of tracks) { out.push(at); at += t.durationSec || 0; }
  return out;
}

export interface FlowStats {
  /** Seams the station could score. */
  scored: number;
  /** Their mean fit, 1–5, to one place; null when none was scored. */
  mean: number | null;
  /** Seams at fit 2 or below: a clash the operator would hear. */
  rough: number;
}

export function flowStats(seams: ReadonlyArray<Seam | null>): FlowStats {
  const known = seams.filter((s): s is Seam => !!s);
  if (!known.length) return { scored: 0, mean: null, rough: 0 };
  const sum = known.reduce((n, s) => n + s.fit, 0);
  return {
    scored: known.length,
    mean: Math.round((sum / known.length) * 10) / 10,
    rough: known.filter(s => s.fit <= 2).length,
  };
}

export function meanBpm(tracks: DraftTrack[]): number | null {
  const known = tracks.map(t => t.bpm).filter((b): b is number => typeof b === 'number' && b > 0);
  return known.length ? Math.round(known.reduce((n, b) => n + b, 0) / known.length) : null;
}

/** The set as text, for pasting into a post or a show note. */
export function tracklistText(name: string, tracks: DraftTrack[]): string {
  const starts = startTimes(tracks);
  const lines = tracks.map((t, i) =>
    `${String(i + 1).padStart(2, '0')}. ${t.artist ? `${t.artist} — ` : ''}${t.title}  [${fmtDur(starts[i]!)}]`);
  return [name.trim() || 'Untitled set', '', ...lines].join('\n');
}
