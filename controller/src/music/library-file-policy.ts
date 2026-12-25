// Is a state database at its path still the file the controller has open, and
// when is that said? Pure: the reads are music/library-file-watch.ts, the hourly
// call is the scheduler's cleanup, the reasoning is docs/internals/infrastructure.md
// (The library file). Two files are watched alike, library.db and playlists.db
// (music/station-playlists.ts), and only their words differ (WatchedFile).
//
// The controller opens each once and keeps it. Delete the file and the process
// goes on serving the deleted inode, which is now the only copy; a restart opens
// whatever is at the path, an empty file or none. So the verdict only ever
// reports, and its message says to download a backup BEFORE a restart: the
// backup is taken through the open handle, which still reads the real data.
//
// Two rules keep it from crying wolf:
//   - A filesystem without inode numbers (0) cannot tell, and says so.
//   - Inode numbers that changed are believed only against what this process
//     holds open (Linux /proc/self/fd): a filesystem whose numbers drift still
//     reports the open file's numbers for the file at the path. Where the OS
//     does not say, the recorded numbers are trusted.

import { sameFile, type FileId } from '../util/file-id.js';

export type FileVerdict =
  /** The path holds the file the controller opened. */
  | 'same'
  /** Nothing is at the path. */
  | 'missing'
  /** Another file is at the path. */
  | 'replaced'
  /** This filesystem, or this moment, cannot tell. Judges nothing. */
  | 'unverifiable';

export function fileVerdict(i: {
  /** Recorded at open; null when the path could not be read then. */
  opened: FileId | null;
  atPath: FileId | 'missing' | 'unreadable';
  /** Every file this process holds open, or null where the OS does not say. */
  heldOpen: FileId[] | null;
}): FileVerdict {
  if (i.atPath === 'missing') return 'missing';
  if (i.atPath === 'unreadable' || i.opened === null) return 'unverifiable';
  if (i.opened.ino === 0n || i.atPath.ino === 0n) return 'unverifiable';
  if (sameFile(i.opened, i.atPath)) return 'same';
  if (i.heldOpen === null) return 'replaced';
  const at = i.atPath;
  // Our file is still open under the numbers it was opened with: the path is another.
  if (i.heldOpen.some(h => sameFile(h, i.opened!))) return 'replaced';
  // The numbers drifted, and the file at the path is one this process holds.
  if (i.heldOpen.some(h => sameFile(h, at))) return 'same';
  return 'unverifiable';
}

/** What one check found. Beside the verdict: the handle is closed (a reset or a
 *  restore between its close and reopen), or a deliberate move is under way. */
export type FileCheck = FileVerdict | 'not-open' | 'held';

export interface FileAlarm {
  kind: 'missing' | 'replaced';
  /** Epoch ms of the check that raised it. */
  since: number;
}

/** The alarm after one check, and whether to say so. Said once when it is raised;
 *  again only after a check finds the file back and a later one loses it again.
 *  A verdict that judges nothing leaves the alarm as it was. */
export function nextAlarm(prev: FileAlarm | null, check: FileCheck, now: number): {
  alarm: FileAlarm | null;
  announce: boolean;
  cleared: boolean;
} {
  if (check === 'missing' || check === 'replaced') {
    if (prev === null) return { alarm: { kind: check, since: now }, announce: true, cleared: false };
    return { alarm: { ...prev, kind: check }, announce: false, cleared: false };
  }
  if (check === 'same') return { alarm: null, announce: false, cleared: prev !== null };
  return { alarm: prev, announce: false, cleared: false };
}

/** A watched file, and the words the booth line and the doctor use for it. */
export interface WatchedFile {
  /** Its name in the state dir. */
  name: string;
  /** The doctor's label. */
  label: string;
  /** What a backup taken now holds the only copy of. */
  copyOf: string;
  /** The doctor's detail when its store was not open at the last check. */
  notOpen: string;
}

export const LIBRARY_FILE: WatchedFile = {
  name: 'library.db',
  label: 'database file',
  copyOf: 'the library',
  notOpen: 'the library was not open at the last check',
};

/** Opened on first use, so a station that never used it has none open: that judges nothing. */
export const PLAYLISTS_FILE: WatchedFile = {
  name: 'playlists.db',
  label: 'playlists file',
  copyOf: "the station's playlists",
  notOpen: 'the station playlists were not open at the last check',
};

/** The advice, worded once: the booth line, the doctor, a refused write and a
 *  child's refusal (library-create-policy.ts) all give it. */
export function backupBeforeRestart(copyOf: string): string {
  return 'Download a backup (Settings → Backup → Export) BEFORE restarting the controller: it holds ' +
    `the only copy of ${copyOf}, and a restart opens whatever is at the path.`;
}

export const BACKUP_BEFORE_RESTART = backupBeforeRestart(LIBRARY_FILE.copyOf);

/** The booth line when a check finds the file back. */
export function alarmClearedLine(file: WatchedFile): string {
  return `${file.name} on disk is the file the controller has open again: the earlier warning about it no longer applies.`;
}

const WHAT_HAPPENED: Record<FileAlarm['kind'], string> = {
  missing: 'it was deleted or moved',
  replaced: 'another file is at its path',
};

/** The booth line, said once per alarm. */
export function alarmLine(file: WatchedFile, kind: FileAlarm['kind']): string {
  return `${file.name} on disk is no longer the file the controller has open (${WHAT_HAPPENED[kind]}). ${backupBeforeRestart(file.copyOf)}`;
}

/** What a write that SQLite refused because its file left the path
 *  (SQLITE_READONLY_DBMOVED) answers, in place of "attempt to write a readonly
 *  database". Nothing was saved; the open copy still reads as it did. */
export function movedFileWriteMessage(file: WatchedFile): string {
  return `${file.name} on disk is no longer the file the controller has open (it was deleted, moved or replaced), ` +
    `so this change was not saved. ${backupBeforeRestart(file.copyOf)}`;
}

export interface FileWatchStatus {
  alarm: FileAlarm | null;
  last: { check: FileCheck; at: number } | null;
  heldBy: string | null;
}

/** The doctor's finding (Music library section). */
export function fileFinding(file: WatchedFile, s: FileWatchStatus, now: number): {
  label: string;
  status: 'ok' | 'fail' | 'skip';
  detail: string;
  hint?: string;
} {
  const label = file.label;
  if (s.alarm) {
    const mins = Math.max(0, Math.round((now - s.alarm.since) / 60_000));
    return {
      label,
      status: 'fail',
      detail: `${file.name} on disk is not the file the controller has open: ${WHAT_HAPPENED[s.alarm.kind]} (found ${mins} min ago)`,
      hint: backupBeforeRestart(file.copyOf),
    };
  }
  if (s.heldBy) return { label, status: 'skip', detail: `not checked while a ${s.heldBy} moves the file` };
  const last = s.last;
  if (!last) return { label, status: 'skip', detail: 'checked hourly; not checked yet since the controller started' };
  if (last.check === 'same') return { label, status: 'ok', detail: 'the file on disk is the one the controller has open' };
  if (last.check === 'not-open') return { label, status: 'skip', detail: file.notOpen };
  return { label, status: 'skip', detail: 'this filesystem cannot tell whether the file on disk is the one the controller has open' };
}
