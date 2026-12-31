// The state file watch: is each database at its path still the file this
// controller has open? library.db and playlists.db, watched alike. Run hourly by
// the scheduler's cleanup, beside the WAL checkpoint, and read by the doctor.
// Never on a read path, never throws, and it only reports: it opens, moves,
// deletes and rewrites nothing. The rules are library-file-policy.ts.
//
// A reset or a restore of the library closes the handle and reopens it, and
// open() records the new file (library-db/handle.ts), so neither reads as a
// change; a restore of the playlists rewrites the open store in place. A store
// that is not open (the playlists before their first use) judges nothing. A
// station conversion renames every open file into stations/<id>/ and then exits:
// it holds the check (holdStateFileCheck), for every file, before it moves anything.

import * as db from './library-db.js';
import * as stationPlaylists from './station-playlists.js';
import { fileIdAt, heldOpenFileIds, type FileId } from '../util/file-id.js';
import {
  LIBRARY_FILE,
  PLAYLISTS_FILE,
  alarmClearedLine,
  alarmLine,
  fileFinding,
  fileVerdict,
  nextAlarm,
  type FileAlarm,
  type FileCheck,
  type FileWatchStatus,
  type WatchedFile,
} from './library-file-policy.js';

const holds = new Set<symbol>();
let heldBy: string | null = null;

/** Pause every file's check while a deliberate move is under way. Returns the
 *  release; a switch that ends in process.exit never needs to call it. */
export function holdStateFileCheck(reason: string): () => void {
  const token = Symbol(reason);
  holds.add(token);
  heldBy = reason;
  return () => {
    holds.delete(token);
    if (holds.size === 0) heldBy = null;
  };
}

export interface FileWatch {
  file: WatchedFile;
  /** One check. `announce` is the booth line to write, set only when an alarm is
   *  raised: once, and again only after the file was found back and lost again.
   *  `cleared` is the line for a check that finds it back. */
  check(now?: number): { check: FileCheck; announce: string | null; cleared: string | null };
  status(): FileWatchStatus;
  /** The doctor's finding, from the last check: read, never re-checked. */
  finding(now: number): ReturnType<typeof fileFinding>;
}

function fileWatch(file: WatchedFile, store: {
  path: string;
  isOpen: () => boolean;
  openedFileId: () => FileId | null;
}): FileWatch {
  let alarm: FileAlarm | null = null;
  let last: { check: FileCheck; at: number } | null = null;

  const currentCheck = (): FileCheck => {
    if (holds.size > 0) return 'held';
    if (!store.isOpen()) return 'not-open';
    return fileVerdict({
      opened: store.openedFileId(),
      atPath: fileIdAt(store.path),
      heldOpen: heldOpenFileIds(),
    });
  };

  const status = (): FileWatchStatus => ({ alarm, last, heldBy });

  return {
    file,
    check(now = Date.now()) {
      let check: FileCheck;
      try {
        check = currentCheck();
      } catch {
        check = 'unverifiable';
      }
      const next = nextAlarm(alarm, check, now);
      alarm = next.alarm;
      last = { check, at: now };
      return {
        check,
        announce: next.announce && next.alarm ? alarmLine(file, next.alarm.kind) : null,
        cleared: next.cleared ? alarmClearedLine(file) : null,
      };
    },
    status,
    finding: (now) => fileFinding(file, status(), now),
  };
}

export const libraryFileWatch = fileWatch(LIBRARY_FILE, {
  path: db.DB_PATH,
  isOpen: db.isOpen,
  openedFileId: db.getOpenedFileId,
});

export const playlistsFileWatch = fileWatch(PLAYLISTS_FILE, {
  path: stationPlaylists.FILE,
  isOpen: stationPlaylists.isOpen,
  openedFileId: stationPlaylists.getOpenedFileId,
});

/** Every watched file, in the order the booth log and the doctor give them. */
export const STATE_FILE_WATCHES: readonly FileWatch[] = [libraryFileWatch, playlistsFileWatch];
