// Whether a process may create library.db, or only open the one that is there.
// The one decision, and the same one for state/playlists.db: its callers are
// open() in library-db/lifecycle.ts and load() in station-playlists.ts, and the
// claim they read is library-db/creator.ts (docs/internals/infrastructure.md, The
// library file). What 'refuse' means is the caller's: the library stops with
// LibraryMissingError, and the playlist store reads as no station playlists.
//
// better-sqlite3 creates a missing file by default, so every process that opened
// the library could make one. When the controller's library.db was deleted while
// the controller still had it open, the daily original-year child found no file,
// created and migrated an empty library at the path and wrote into it, and the
// next controller boot would have come up on that with no error. Only the
// controller now creates: at its first boot, after a library reset (the same
// process, reopening), on a station it boots into. Everything else opens an
// existing file or stops with a message that says why and what to do first.

import { BACKUP_BEFORE_RESTART } from './library-file-policy.js';

export type LibraryOpenMode =
  /** The creator: open the file, or make it when there is none (the old behaviour). */
  | 'open-or-create'
  /** Open the file that is there; one that vanishes before the open is refused too. */
  | 'open-existing'
  /** No file, and this process does not create one. */
  | 'refuse';

export function libraryOpenMode(i: { exists: boolean; creator: string | null }): LibraryOpenMode {
  if (i.creator !== null) return 'open-or-create';
  return i.exists ? 'open-existing' : 'refuse';
}

export class LibraryMissingError extends Error {
  readonly code = 'LIBRARY_MISSING';
  constructor(path: string) {
    super(missingLibraryMessage(path));
    this.name = 'LibraryMissingError';
  }
}

export function missingLibraryMessage(path: string): string {
  return (
    `library.db is missing (${path}). Only the controller creates the library, when it ` +
    'starts; this process opens an existing one, so it stops here instead of making an ' +
    'empty library. If the controller is running, the file it has open was deleted or ' +
    `moved. ${BACKUP_BEFORE_RESTART} On a new station, start the controller once first.`
  );
}
