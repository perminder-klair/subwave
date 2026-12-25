// A file's identity as the OS reports it (device + inode number), for the library
// file watch (music/library-file-watch.ts). Read-only: nothing here opens, moves
// or writes a file. Never throws.

import { readdirSync, statSync } from 'node:fs';

export interface FileId {
  dev: bigint;
  ino: bigint;
}

/** The identity of the file at `path`: 'missing' when nothing is there, 'unreadable'
 *  for any other failure (permissions, a network blip), which judges nothing. */
export function fileIdAt(path: string): FileId | 'missing' | 'unreadable' {
  try {
    const st = statSync(path, { bigint: true });
    return { dev: st.dev, ino: st.ino };
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

/** Every file this process holds open, by identity, from Linux's /proc/self/fd
 *  (stat through the link reaches the open file, a deleted one included). Null where
 *  the OS does not offer it, or it cannot be read: the caller then trusts the inode
 *  numbers it recorded. */
export function heldOpenFileIds(fdDir = '/proc/self/fd'): FileId[] | null {
  let fds: string[];
  try {
    fds = readdirSync(fdDir);
  } catch {
    return null;
  }
  const out: FileId[] = [];
  for (const fd of fds) {
    try {
      const st = statSync(`${fdDir}/${fd}`, { bigint: true });
      out.push({ dev: st.dev, ino: st.ino });
    } catch {
      // closed between the listing and the stat (the listing's own fd among them)
    }
  }
  return out;
}

export function sameFile(a: FileId, b: FileId): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
