// Append-only sync for recipe-backed playlists. Re-resolves a saved recipe and
// appends library songs that are (a) new since the last sync and (b) still match
// the recipe — reusing the builder's own candidate-pool engine, no LLM call.

import * as subsonic from './subsonic.js';
import * as playlistStore from './playlists.js';
import * as library from './library.js';
import { buildCandidatePool, type GenerateInput } from './playlist-gen.js';
import { selectAppendable } from './playlist-gen-pure.js';
import * as recipes from './playlist-recipes.js';
import type { PlaylistRecipeEntry } from './playlist-recipes.js';

export interface SyncOutcome { added: number; missing?: boolean }

// Sync one recipe: append new-since-last-sync, still-matching tracks. Never
// removes anything, the recipe included. `missing` says the music source has no
// such playlist, which is not proof it was deleted: after a source switch every
// recipe points at the old server's playlists, and dropping them there would
// leave nothing to switch back to. A server that did not answer throws.
export async function syncRecipe(entry: PlaylistRecipeEntry): Promise<SyncOutcome> {
  // Current members — the exclude set + the "already there" guard.
  let members: string[];
  try {
    const entries = await playlistStore.getPlaylist(entry.playlistId);
    members = (entries || []).map((e: any) => e.id).filter(Boolean);
  } catch (err) {
    if (subsonic.isNotFound(err)) return { added: 0, missing: true };
    throw err;
  }

  // Re-resolve the recipe's pool (knobs as hard filters + vibe/mood/genre
  // sources), excluding what's already in the playlist.
  const input: GenerateInput = { ...entry.recipe, excludeTrackIds: members };
  const { pool } = await buildCandidatePool(input);

  // Annotate each candidate with its library add-date so "new since last sync"
  // can act; Subsonic-only rows read null and never qualify.
  await library.load();
  for (const t of pool) t.addedAt = library.taggedAtOf(t.id);

  // First sync uses the entry's createdAt as the cutoff, so an initial sync only
  // pulls music added AFTER the playlist was made.
  const sinceIso = entry.lastSyncedAt ?? entry.createdAt;
  const requireVibe = Boolean(entry.recipe.prompt && entry.recipe.prompt.trim());

  const additions = selectAppendable(pool, {
    sinceIso,
    requireVibe,
    cap: entry.perSyncCap,
    excludeIds: new Set(members),
  });

  let added = 0;
  if (additions.length) {
    const ids = additions.map((t) => t.id);
    await playlistStore.addToPlaylist(entry.playlistId, ids);
    added = ids.length - ((await playlistStore.missingFromPlaylist(entry.playlistId, ids))?.size ?? 0);
  }
  recipes.recordSync(entry.playlistId, added);
  return { added };
}

// Sync every recipe-backed playlist. Per-recipe try/catch (one bad recipe never
// sinks the batch); a recipe whose playlist is not on this source is skipped
// and kept.
async function syncAll(): Promise<{ synced: number; added: number; missing: number }> {
  let synced = 0;
  let added = 0;
  let missing = 0;
  for (const entry of recipes.list()) {
    try {
      const r = await syncRecipe(entry);
      if (r.missing) { missing += 1; continue; }
      synced += 1;
      added += r.added;
    } catch (err: any) {
      console.warn(`[playlist-sync] "${entry.name}" (${entry.playlistId}) failed: ${err?.message || err}`);
    }
  }
  return { synced, added, missing };
}

// Fire-and-forget entry point for the tagger's completion hook. No-op when no
// recipes exist so an ordinary tagging run pays nothing.
export async function syncAllAfterTag(): Promise<void> {
  if (recipes.count() === 0) return;
  try {
    const { synced, added, missing } = await syncAll();
    console.log(
      `[playlist-sync] post-tag sync: ${synced} playlist(s), ${added} track(s) added` +
        (missing ? `; ${missing} skipped, not on this music source (recipe kept)` : ''),
    );
  } catch (err: any) {
    console.warn(`[playlist-sync] post-tag sync failed: ${err?.message || err}`);
  }
}
