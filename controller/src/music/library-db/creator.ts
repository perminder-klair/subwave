// Which process may create library.db, and state/playlists.db with it (one claim
// for both, #2794). The rule is music/library-create-policy.ts, read by open() in
// lifecycle.ts and load() in station-playlists.ts; this module only remembers the
// claim, and imports nothing, so the test preload can claim before config.ts
// reads STATE_DIR (scripts/test-utils/state-dir.ts).
//
// Three kinds of process claim, each once at its entry: the controller (server.ts),
// a test process (the preload: it owns its own empty STATE_DIR) and a bench that
// seeds a scratch library in its own temp dir. A child the controller spawns, a
// CLI, a worker thread or a script never claims: it opens the library the
// controller made, and a missing file is refused rather than replaced by an empty
// one. Module state is per process and per worker thread and is never inherited,
// so a claim cannot leak into a child.

let claimedBy: string | null = null;

/** First claim wins; there is no unclaim. */
export function claimLibraryCreation(by: string): void {
  if (claimedBy === null) claimedBy = by;
}

/** Who claimed creation in this process, or null: this process only opens. */
export function libraryCreator(): string | null {
  return claimedBy;
}
