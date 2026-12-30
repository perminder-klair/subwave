// The unsaved deck, kept in this browser so a refresh, a closed tab or a trip
// back to the crate does not lose it.
//
// It is the operator's work in progress and nothing else: the tracks, the name
// and the rail that made them. Nothing here is sent anywhere, and the read is
// lenient throughout, because a draft written by an older build (or hand-edited
// storage) must never stop the page from opening: anything unreadable is no
// draft.

import type { DraftTrack } from './types';
import type { RecipeFormValues } from './recipe';
import { RECIPE_DEFAULTS } from './recipe';

export interface StoredDraft {
  name: string;
  description: string | null;
  tracks: DraftTrack[];
  // The music server's playlist this deck was opened from or saved to.
  existingId?: string;
  isPublic: boolean;
  keepInSync: boolean;
  perSyncCap: number;
  recipe: RecipeFormValues;
  seedArtist: string;
  // deckSignature at the last save or load: what "unsaved" is measured against.
  savedSig: string | null;
  at: string;
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const DRAFT_KEY = 'subwave_playlist_draft_v1';
// A deck far past any real set is not worth a quota error on every edit.
const MAX_TRACKS = 2000;

const browserStorage = (): DraftStorage | null => {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
};

function trackOf(raw: unknown): DraftTrack | null {
  const t = raw as Partial<DraftTrack> | null;
  if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id) return null;
  return {
    id: t.id,
    title: typeof t.title === 'string' ? t.title : '',
    artist: typeof t.artist === 'string' ? t.artist : '',
    album: typeof t.album === 'string' ? t.album : undefined,
    durationSec: typeof t.durationSec === 'number' && t.durationSec > 0 ? t.durationSec : 0,
    year: typeof t.year === 'number' ? t.year : null,
    genre: typeof t.genre === 'string' ? t.genre : null,
    energy: typeof t.energy === 'string' ? t.energy : null,
    moods: Array.isArray(t.moods) ? t.moods.filter((m): m is string => typeof m === 'string') : [],
    instrumental: typeof t.instrumental === 'boolean' ? t.instrumental : null,
    bpm: typeof t.bpm === 'number' && t.bpm > 0 ? t.bpm : null,
    key: typeof t.key === 'string' ? t.key : null,
    blocked: typeof t.blocked === 'string' ? t.blocked : null,
  };
}

export function parseDraft(raw: string | null): StoredDraft | null {
  if (!raw) return null;
  let j: Partial<StoredDraft>;
  try { j = JSON.parse(raw) as Partial<StoredDraft>; } catch { return null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.tracks)) return null;
  const tracks = j.tracks.map(trackOf).filter((t): t is DraftTrack => !!t);
  if (!tracks.length) return null;
  const recipe = j.recipe && typeof j.recipe === 'object' ? j.recipe : {};
  return {
    name: typeof j.name === 'string' ? j.name : '',
    description: typeof j.description === 'string' ? j.description : null,
    tracks,
    existingId: typeof j.existingId === 'string' && j.existingId ? j.existingId : undefined,
    isPublic: j.isPublic !== false,
    keepInSync: j.keepInSync === true,
    perSyncCap: typeof j.perSyncCap === 'number' && j.perSyncCap > 0 ? j.perSyncCap : 25,
    // Defaults underneath, so a field a newer rail added reads as its default.
    recipe: { ...RECIPE_DEFAULTS, ...recipe },
    seedArtist: typeof j.seedArtist === 'string' ? j.seedArtist : '',
    savedSig: typeof j.savedSig === 'string' ? j.savedSig : null,
    at: typeof j.at === 'string' ? j.at : new Date().toISOString(),
  };
}

export function loadDraft(storage: DraftStorage | null = browserStorage()): StoredDraft | null {
  try { return parseDraft(storage?.getItem(DRAFT_KEY) ?? null); } catch { return null; }
}

/** Writes the draft. False when the browser refused (private mode, a full quota). */
export function saveDraft(draft: StoredDraft, storage: DraftStorage | null = browserStorage()): boolean {
  if (!storage || draft.tracks.length > MAX_TRACKS) return false;
  try { storage.setItem(DRAFT_KEY, JSON.stringify(draft)); return true; } catch { return false; }
}

export function clearDraft(storage: DraftStorage | null = browserStorage()): void {
  try { storage?.removeItem(DRAFT_KEY); } catch { /* storage blocked: nothing was kept */ }
}
