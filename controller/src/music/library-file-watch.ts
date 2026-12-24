// The library file watch: is library.db at its path still the file this controller
// has open? Run hourly by the scheduler's cleanup, beside the WAL checkpoint, and
// read by the doctor. Never on a read path, never throws, and it only reports: it
// opens, moves, deletes and rewrites nothing. The rules are library-file-policy.ts.
//
// A reset or a restore closes the handle and reopens it, and open() records the
// new file (library-db/handle.ts), so neither reads as a change. A station
// conversion renames the open file into stations/<id>/ and then exits: it holds
// the check (holdLibraryFileCheck) before it moves anything.

import * as db from './library-db.js';
import { fileIdAt, heldOpenFileIds } from '../util/file-id.js';
import {
  alarmLine,
  fileVerdict,
  nextAlarm,
  type FileAlarm,
  type FileCheck,
  type LibraryFileStatus,
} from './library-file-policy.js';

let alarm: FileAlarm | null = null;
let last: { check: FileCheck; at: number } | null = null;
const holds = new Set<symbol>();
let heldBy: string | null = null;

/** Pause the check while a deliberate move is under way. Returns the release; a
 *  switch that ends in process.exit never needs to call it. */
export function holdLibraryFileCheck(reason: string): () => void {
  const token = Symbol(reason);
  holds.add(token);
  heldBy = reason;
  return () => {
    holds.delete(token);
    if (holds.size === 0) heldBy = null;
  };
}

function currentCheck(): FileCheck {
  if (holds.size > 0) return 'held';
  if (!db.isOpen()) return 'not-open';
  return fileVerdict({
    opened: db.getOpenedFileId(),
    atPath: fileIdAt(db.DB_PATH),
    heldOpen: heldOpenFileIds(),
  });
}

/** One check. `announce` is the booth line to write, set only when an alarm is
 *  raised: once, and again only after the file was found back and lost again. */
export function checkLibraryFile(now = Date.now()): { check: FileCheck; announce: string | null; cleared: boolean } {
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
    announce: next.announce && next.alarm ? alarmLine(next.alarm.kind) : null,
    cleared: next.cleared,
  };
}

export function libraryFileStatus(): LibraryFileStatus {
  return { alarm, last, heldBy };
}
